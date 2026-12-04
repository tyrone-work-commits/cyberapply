"""Per-job evidence mapping and source-preserving drafts, based on COV-103/107.

Lexical candidates are review aids, never verified claims of requirement fulfilment.
No model calls, personal-profile database, or employer submissions.
"""
import re
import uuid
from pathlib import Path

from .pipeline import bounded_text, now, private_path, read_json, write_json
from .rules import fingerprint

VERSION = "evidence-1"
STOP = set("a an the and or for to of in on with as is are be you your our we will can have has that this by from at experience years year work working security required requirements must ability skills strong demonstrated including knowledge understanding".split())


def words(text):
    return set(re.findall(r"[a-z0-9][a-z0-9+#./-]*", text.casefold())) - STOP


def requirements_from_job(description, selected=None):
    """Exact source lines, or user-selected exact excerpts; never invented requirements."""
    if selected is not None:
        if not isinstance(selected, list) or not 1 <= len(selected) <= 100:
            raise ValueError("Select 1 to 100 exact requirement excerpts.")
        for quote in selected:
            if not isinstance(quote, str) or not quote.strip() or len(quote) > 4000 or quote not in description:
                raise ValueError("Every selected requirement must be an exact posting excerpt.")
        return [{"id": f"r{i+1}", "quote": quote, "source_line": description[:description.index(quote)].count("\n") + 1,
                 "category": "user_selected_for_review"} for i, quote in enumerate(dict.fromkeys(selected))], False
    sections = {
        "responsibilities": "duties", "your responsibilities": "duties", "duties": "duties",
        "what you'll do": "duties", "what you will do": "duties", "the role": "duties",
        "requirements": "qualifications", "qualifications": "qualifications", "required qualifications": "qualifications",
        "minimum qualifications": "qualifications", "what you bring": "qualifications",
        "preferred qualifications": "preferred", "nice to have": "preferred", "bonus points": "preferred",
        "benefits": "ignore", "about us": "ignore", "compensation": "ignore", "what we offer": "ignore",
    }
    result, seen, section = [], set(), "context"
    for index, raw in enumerate(description.splitlines(), 1):
        line = raw.strip()
        heading = line.strip(" #•*-:").casefold()
        if heading in sections:
            section = sections[heading]
            continue
        # Without recognized headings, retain obligation/action lines as draft requirements.
        relevant = section in {"duties", "qualifications", "preferred"} or re.search(
            r"\b(?:must|required|responsible|perform|conduct|lead|develop|design|implement|assess)\b", line, re.I)
        if section == "ignore" or not relevant or len(line) < 15 or line in seen:
            continue
        if len(result) == 100:
            return result, True
        seen.add(line)
        result.append({"id": f"r{len(result)+1}", "quote": line, "source_line": index, "category": section})
    return result, False


def cv_evidence(cv):
    """Preserve line numbers plus heading/role context; do not join different employers."""
    context, result, previous_bullet = [], [], False
    for number, raw in enumerate(cv.splitlines(), 1):
        line = raw.strip()
        if not line:
            continue
        if not re.match(r"^[-*•]\s+", line):
            if previous_bullet or line.startswith("#"):
                context = []
            context = (context + [line])[-3:]
            previous_bullet = False
            continue
        result.append({"id": f"cv-line-{number}", "quote": line, "source_line": number,
                       "context": list(context), "origin": "selected_cv", "status": "source_text_only"})
        previous_bullet = True
    return result


def ledger_evidence(ledger_path, owner, job_id):
    """External evidence needs explicit per-job policy and source/hash/quote corroboration."""
    if ledger_path is None:
        return [], [{"reason": "O3hunt corpus/verified claims ledger not supplied; selected CV only."}]
    ledger = read_json(ledger_path)
    if not isinstance(ledger, dict) or ledger.get("owner") != owner or ledger.get("job_id") != job_id:
        raise ValueError("Evidence ledger must belong to this exact owner and job.")
    claims = ledger.get("claims", [])
    if not isinstance(claims, list) or len(claims) > 200:
        raise ValueError("Evidence ledger must contain at most 200 claims.")
    if ledger.get("admissibility_confirmed") is not True or not str(ledger.get("policy_note", "")).strip():
        return [], [{"reason": "Evidence admissibility/cutoff policy has not been confirmed for this job."}]
    counts = {}
    for claim in claims:
        if isinstance(claim, dict) and isinstance(claim.get("id"), str):
            counts[claim.get("id")] = counts.get(claim.get("id"), 0) + 1
    accepted, excluded = [], []
    for claim in claims:
        reason = None
        if not isinstance(claim, dict) or not isinstance(claim.get("id"), str) or counts.get(claim.get("id")) != 1:
            excluded.append({"reason": "Invalid or duplicate claim identifier; resolve conflicting records."})
            continue
        claim_id = claim["id"]
        if claim.get("verified") is not True or claim.get("approved_for_job") is not True:
            reason = "Claim is not explicitly verified and approved for this job."
        elif claim.get("confidentiality") != "approved_for_this_job":
            reason = "Confidentiality permission for this job is missing."
        else:
            source = claim.get("source", {})
            try:
                source_path = Path(source["path"])
                if not source_path.is_absolute():
                    source_path = Path(ledger_path).resolve().parent / source_path
                text = bounded_text(source_path)
                quote = claim["quote"]
                if (not isinstance(quote, str) or not 1 <= len(quote) <= 4000
                        or fingerprint(text) != source["sha256"] or quote not in text):
                    reason = "Source hash/quote does not match; do not reuse this claim."
                else:
                    accepted.append({"id": "ledger:" + claim_id, "quote": quote, "origin": "owner_verified_ledger",
                                     "source_name": source_path.name, "source_sha256": source["sha256"],
                                     "source_line": text[:text.index(quote)].count("\n") + 1,
                                     "context": [str(claim.get("employer_role_dates", "Not stated"))],
                                     "status": "owner_verified_and_source_matched"})
            except (OSError, ValueError, TypeError, KeyError, UnicodeError):
                reason = "Evidence source could not be verified locally."
        if reason:
            excluded.append({"claim_id": claim_id, "reason": reason})
    return accepted, excluded


def evidence_map(requirements, evidence):
    mapped = []
    for requirement in requirements:
        target = words(requirement["quote"])
        candidates = []
        for item in evidence:
            overlap = sorted(target & words(item["quote"]))
            # Two informative terms, or an exact distinctive tool, make a review candidate.
            if len(overlap) >= 2 or any(term in overlap for term in {"python", "aws", "azure", "kubernetes", "docker", "stride", "pasta", "terraform", "sast", "dast"}):
                candidates.append({"evidence_id": item["id"], "overlap_terms": overlap, "quote": item["quote"],
                                   "source_line": item["source_line"], "context": item["context"], "origin": item["origin"]})
        candidates.sort(key=lambda item: -len(item["overlap_terms"]))
        numeric = bool(re.search(r"\b\d+\s*\+?\s*(?:years?|months?)\b", requirement["quote"], re.I))
        mapped.append({**requirement, "candidates": candidates[:3],
                       "status": "needs_experience_confirmation" if numeric else "candidate_evidence_needs_review" if candidates else "gap",
                       "fulfilled": None})
    return mapped


def reorder_bullets(cv, mapped):
    """Only reorder contiguous bullet groups. No edits, deletions, or new applicant claims."""
    terms = set().union(*(words(row["quote"]) for row in mapped)) if mapped else set()
    lines = cv.splitlines(keepends=True)
    result, start = [], 0
    while start < len(lines):
        if not re.match(r"^\s*[-*•]\s+", lines[start]):
            result.append(lines[start])
            start += 1
            continue
        end = start
        while end < len(lines) and re.match(r"^\s*[-*•]\s+", lines[end]):
            end += 1
        # Wrapped/list continuations could depend on the final bullet; keep this group intact.
        safe = end == len(lines) or not lines[end].strip() or lines[end].lstrip().startswith("#")
        group = lines[start:end]
        # A missing final newline must not concatenate reordered bullets.
        if safe and all(line.endswith(("\n", "\r")) for line in group):
            group = sorted(group, key=lambda line: -len(words(line) & terms))
        result.extend(group)
        start = end
    return "".join(result)


def tailor(root, owner, run_id, job_id, cv_path, *, ledger_path=None, requirements_path=None):
    run_path = private_path(root, owner, run_id)
    state = read_json(run_path / "run.json")
    if state["owner"] != owner:
        raise ValueError("This run belongs to another owner.")
    job = next((row for row in state["jobs"] if row["id"] == job_id), None)
    if not job or job["verification"] != "VERIFIED" or job["qualification"]["category"] != "required":
        raise ValueError("Choose a verified posting with required-duty evidence from this run.")
    cv = bounded_text(cv_path)
    if not cv.strip():
        raise ValueError("The selected original CV is empty.")
    selected = read_json(requirements_path) if requirements_path else None
    requirements, truncated = requirements_from_job(job["description"], selected)
    if not requirements:
        raise ValueError("No requirement lines identified. Supply exact posting excerpts with --requirements.")
    ledger_text = bounded_text(ledger_path) if ledger_path else None
    extra, excluded = ledger_evidence(ledger_path, owner, job_id)
    if ledger_path and bounded_text(ledger_path) != ledger_text:
        raise ValueError("Evidence ledger changed during preparation. Review it before trying again.")
    evidence = cv_evidence(cv) + extra
    mapped = evidence_map(requirements, evidence)
    draft = reorder_bullets(cv, mapped)
    output = run_path / ("tailoring-" + uuid.uuid4().hex)
    output.mkdir()
    (output / "original-cv.md").write_text(cv, encoding="utf-8", newline="")
    (output / "posting.txt").write_text(job["description"], encoding="utf-8")
    (output / "resume-draft.md").write_text(draft, encoding="utf-8", newline="")
    if ledger_text is not None:
        (output / "evidence-ledger.json").write_text(ledger_text, encoding="utf-8", newline="")
    write_json(output / "evidence-map.json", {"requirements": mapped, "evidence": evidence, "excluded": excluded})
    write_json(output / "review.json", {"owner": owner, "run_id": run_id, "job_id": job_id, "created_at": now(),
               "version": VERSION, "status": "draft_requires_user_review", "posting_url": job["url"],
               "posting_sha256": fingerprint(job["description"]), "posting_checked_at": job["checked_at"],
               "cv_source_name": Path(cv_path).name, "cv_sha256": fingerprint(cv), "draft_sha256": fingerprint(draft),
               "ledger_sha256": fingerprint(ledger_text) if ledger_text is not None else None,
               "rubric_approved": state["rubric_approved"], "requirements_truncated": truncated,
               "requirement_extraction": "Selected exact excerpts" if selected else "Heuristic line extraction; user must check coverage.",
               "hiring_problem_evidence": [row["quote"] for row in requirements if row["category"] == "duties"][:5],
               "method": "Exact source excerpts and lexical review candidates; only contiguous CV bullet order changes.",
               "new_claims_added_to_resume": 0, "ledger_claims_added_to_resume": 0,
               "gap_count": sum(row["status"] == "gap" for row in mapped),
               "experience_questions": [row["quote"] for row in mapped if row["status"] == "needs_experience_confirmation"],
               "external_model_calls": 0, "external_model_cost_usd": "0.00",
               "o3hunt_private_corpus": "Not connected; no employer-specific cutoff rules assumed.",
               "google_docs_page_count": None, "visual_review": "pending", "employer_submission": "not implemented"})
    notes = ["# Per job résumé review", "", "Draft for review. Nothing has been submitted.",
             "", f"Job: {job['title']} at {job['company']}", f"Original posting: {job['url']}", "",
             "Matching terms suggest evidence to inspect; they do not establish that a requirement is fulfilled.",
             "Only bullet order may change, within its existing contiguous group. Employer headings, dates, metrics and wording are preserved.",
             "External ledger evidence is shown for review and never inserted into the CV automatically."]
    stated_work = [row["quote"] for row in requirements if row["category"] == "duties"][:5]
    if stated_work:
        notes.extend(["", "## Employer's stated work", "Exact posting excerpts, not inferred company problems.", *stated_work])
    for row in mapped:
        notes.extend(["", "## " + row["id"], row["quote"], "Status: " + row["status"]])
        for candidate in row["candidates"]:
            notes.extend(["", "Evidence: " + candidate["evidence_id"],
                          "Context: " + " / ".join(candidate["context"]), candidate["quote"]])
        if not row["candidates"]:
            notes.append("No source-backed match identified. Confirm actual evidence; do not invent an answer.")
    if excluded:
        notes.extend(["", "## Evidence exclusions"] + [row["reason"] for row in excluded])
    notes.extend(["", "## Checks still needed", "Review requirements, evidence, gaps and original CV facts. Check the rendered documents and actual Google Docs page count before acceptance."])
    (output / "review.md").write_text("\n".join(notes) + "\n", encoding="utf-8")
    return output
