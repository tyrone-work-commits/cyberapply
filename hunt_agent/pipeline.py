"""Resumable discovery and private review packets. Nothing is sent to employers."""
import html
import json
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

from .rules import RULE_VERSION, answer_drafts, cv_fit, fingerprint, qualify
from .sources import SourceError, read_board, validate_board, verify


def now():
    return datetime.now(timezone.utc).isoformat()


def bounded_text(path):
    with Path(path).open("rb") as file:
        raw = file.read(2_000_001)
    if len(raw) > 2_000_000:
        raise ValueError("Input exceeds 2 MB; provide a smaller text export.")
    return raw.decode("utf-8-sig")


def read_json(path):
    return json.loads(bounded_text(path))


def write_json(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def private_path(root, owner, run_id=None):
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", owner):
        raise ValueError("Owner must be a local identifier: lowercase letters, digits, hyphen or underscore.")
    target = Path(root).resolve() / owner
    if run_id:
        if not re.fullmatch(r"[a-f0-9]{32}", run_id):
            raise ValueError("Invalid run identifier.")
        target /= run_id
    if not target.resolve().is_relative_to(Path(root).resolve()):
        raise ValueError("Run must remain inside its private owner directory.")
    return target


def validate_config(config):
    if config.get("ai_provider", "disabled") != "disabled":
        raise ValueError("Paid/model API providers are disabled in this pilot.")
    boards = config.get("boards", [])
    if not isinstance(boards, list) or not 1 <= len(boards) <= 10:
        raise ValueError("Configure 1 to 10 public employer boards.")
    for board in boards:
        validate_board(board)
    for key, default, upper in (("max_candidates", 300, 3000), ("max_verify", 20, 100)):
        value = config.get(key, default)
        if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= upper:
            raise ValueError(f"Invalid bounded {key}.")
    if config.get("rubric_approved", False) and not config.get("rubric_approved_by", "").strip():
        raise ValueError("Record the rubric approver before enabling the confirmed shortlist.")
    identities = [(b["provider"], b.get("region", "global"), b["board"]) for b in boards]
    if len(set(identities)) != len(identities):
        raise ValueError("Duplicate employer boards are not allowed.")
    return config


def run_discovery(root, owner, config, *, run_id=None, fetch=None):
    validate_config(config)
    config_hash = fingerprint(json.dumps(config, sort_keys=True))
    path = private_path(root, owner, run_id or uuid.uuid4().hex)
    path.mkdir(parents=True, exist_ok=True)
    lock = path / "running.lock"
    try:
        handle = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise ValueError("This run is already active, or was interrupted. Confirm its process stopped before removing running.lock.") from None
    os.close(handle)
    try:
        state_path = path / "run.json"
        if state_path.exists():
            state = read_json(state_path)
            if state["owner"] != owner or state["config_hash"] != config_hash or state["rule_version"] != RULE_VERSION:
                raise ValueError("Owner, config or rule version changed. Create a new discovery run; old evidence is retained.")
        else:
            state = {"id": path.name, "owner": owner, "created_at": now(), "config_hash": config_hash,
                     "rule_version": RULE_VERSION, "boards": [], "jobs": [], "omitted": 0,
                     "cost": {"external_model_calls": 0, "external_model_cost_usd": "0.00",
                              "claude_code_session_usage": "Not measured by this CLI; existing plan limits apply."},
                     "rubric_approved": bool(config.get("rubric_approved", False)),
                     "rubric_approved_by": config.get("rubric_approved_by", ""), "status": "in_progress"}
        kwargs = {"fetch": fetch} if fetch is not None else {}
        state.update(status="in_progress", shortlist=[])
        write_json(state_path, state)
        render_report(path, state)
        completed = {json.dumps(b["source"], sort_keys=True) for b in state["boards"] if b["status"] == "ok"}
        seen_ids = {job["id"] for job in state["jobs"]}
        seen_urls = {job["url"] for job in state["jobs"]}
        for board in config["boards"]:
            if json.dumps(board, sort_keys=True) in completed:
                continue
            state["boards"] = [b for b in state["boards"] if b["source"] != board]
            try:
                jobs, report = read_board(board, **kwargs)
                for job in jobs:
                    if job["id"] in seen_ids or job["url"] in seen_urls:
                        continue
                    # Count unrelated postings toward neither storage nor model use.
                    decision = qualify(job["description"])
                    if decision["category"] == "unrelated":
                        continue
                    if (len(state["jobs"]) >= config.get("max_candidates", 300)
                            or len(json.dumps(state["jobs"] + [job], ensure_ascii=False).encode("utf-8")) > 1_500_000):
                        state["omitted"] += 1
                        continue
                    job.update(qualification=decision, verification="UNVERIFIED", checked_at=None)
                    state["jobs"].append(job)
                    seen_ids.add(job["id"])
                    seen_urls.add(job["url"])
                state["boards"].append(report)
            except (SourceError, ValueError) as exc:
                state["boards"].append({"source": dict(board), "status": "error", "complete": False, "message": str(exc)})
            write_json(state_path, state)
        # Verification freshness is independent of cached qualification. Resume rechecks it.
        candidates = sorted(state["jobs"], key=lambda j: j["qualification"]["category"] != "required")
        for job in state["jobs"]:
            job.update(verification="UNVERIFIED", checked_at=None)
        for job in candidates[:config.get("max_verify", 20)]:
            status, fresh = verify(job, **kwargs)
            if fresh:
                job.update(fresh)
                job["qualification"] = qualify(fresh["description"])
            job.update(verification=status, checked_at=now())
            write_json(state_path, state)
        state["shortlist"] = [j["id"] for j in state["jobs"] if state["rubric_approved"]
                              and j["verification"] == "VERIFIED" and j["qualification"]["category"] == "required"]
        state["status"] = "complete" if all(b.get("complete") for b in state["boards"]) and not state["omitted"] and len(candidates) <= config.get("max_verify", 20) else "partial"
        state["updated_at"] = now()
        write_json(state_path, state)
        render_report(path, state)
        return path, state
    finally:
        lock.unlink(missing_ok=True)


def render_report(path, state):
    escape = lambda value: html.escape(str(value), quote=True)
    cards = []
    for job in sorted(state["jobs"], key=lambda j: j["qualification"]["category"] != "required"):
        excerpts = "".join("<blockquote>" + escape(e) + "</blockquote>" for e in job["qualification"]["evidence"])
        cards.append(f"<article><h2>{escape(job['title'])}</h2><p>{escape(job['company'])}</p>"
                     f"<p>{escape(job['verification'])} · {escape(job['qualification']['category'])}</p>"
                     f"<p>Location: {escape(job['location'])} · Arrangement: {escape(job['work_mode'])}<br>"
                     f"Engagement: {escape(job['engagement_type'])} · Eligibility: {escape(job['eligibility'])}<br>"
                     f"Pay: {escape(job['pay'])} · Checked: {escape(job['checked_at'] or 'Not checked')}</p>"
                     f"<a href='{escape(job['url'])}' rel='noreferrer noopener'>Original posting</a>"
                     f"{excerpts}<p>{escape(job['qualification']['reason'])}</p></article>")
    failures = "".join(f"<li>{escape(b['source']['company'])}: {escape(b.get('message') or ('Complete' if b.get('complete') else 'Partial coverage'))}</li>" for b in state["boards"])
    notice = "Approved rubric" if state["rubric_approved"] else "Draft rubric — no confirmed shortlist until Osioke approves qualification examples."
    document = ("<!doctype html><html lang='en'><meta charset='utf-8'><meta name='viewport' content='width=device-width'>"
                "<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">"
                "<title>Hunt discovery report</title><style>body{font:16px system-ui;max-width:960px;margin:32px auto;padding:0 20px;line-height:1.5;background:#fafafa;color:#17212b}article{background:white;border:1px solid #ddd;padding:20px;margin:20px 0;border-radius:12px}blockquote{border-left:3px solid #38765a;margin:12px 0;padding-left:16px}h2{font-size:21px}a{color:#176347}</style>"
                f"<h1>Hunt discovery report</h1><p>{escape(notice)}</p><p>Run: {escape(state['id'])} · {escape(state['status'])} · {escape(state.get('updated_at', state['created_at']))}</p>"
                f"<p>{len(state['jobs'])} candidates; {len(state.get('shortlist', []))} confirmed matches; {state['omitted']} omitted by the configured bound.</p>"
                "<p>External model calls: 0 · External model cost: $0.00. Claude Code session usage and infrastructure costs are separate.</p>"
                "<p>Worldwide discovery does not establish work authorization. Verification means the exact posting was re-read from its public employer ATS API, not a successful application. Nothing has been submitted.</p>"
                f"<h2>Source coverage</h2><ul>{failures}</ul>" + "".join(cards) + "</html>")
    (path / "report.html").write_text(document, encoding="utf-8")


def prepare_packet(root, owner, run_id, job_id, cv_path, library_path, questions_path):
    path = private_path(root, owner, run_id)
    state = read_json(path / "run.json")
    if state["owner"] != owner:
        raise ValueError("This run belongs to another owner.")
    job = next((j for j in state["jobs"] if j["id"] == job_id), None)
    if not job:
        raise ValueError("Choose a job from this exact run.")
    if job["verification"] != "VERIFIED" or job["qualification"]["category"] != "required":
        raise ValueError("Preparation requires a verified posting and required-duty evidence.")
    # CV input is a private text/Markdown export. No PDF conversion or external upload.
    cv = bounded_text(cv_path)
    if not cv.strip():
        raise ValueError("The source CV text is empty.")
    questions, library = read_json(questions_path), read_json(library_path)
    packet = {"job_id": job_id, "posting_url": job["url"], "owner": owner, "created_at": now(),
              "source_cv": {"name": Path(cv_path).name, "sha256": fingerprint(cv)},
              "cv_fit": cv_fit(cv, job.get("skills", [])),
              "answers": answer_drafts(questions, library), "status": "draft_for_user_review",
              "qualification_rubric_approved": state["rubric_approved"],
              "resume_tailoring": "Not performed in this packet. Use the separate tailor command for an evidence-mapped draft; retain and review the selected original CV.",
              "submission": "Not implemented; no employer data is sent."}
    output = path / ("packet-" + uuid.uuid4().hex + ".json")
    write_json(output, packet)
    return output
