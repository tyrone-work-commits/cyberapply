# Hunt Claude Code pilot

Hunt is a small Claude Code skill and Python CLI for discovering opportunities that require performing threat modeling. This pilot searches public employer boards and prepares unsent answer-review packets. The current CyberApply app, sign-in, CVs and saved records are unchanged.

## Use in Claude Code

Open this repository in Claude Code and start a new session. The project skill is at `.claude/skills/hunt/SKILL.md`; invoke `/hunt` or ask Claude to run Hunt. The skill requires working Claude Code access; the currently observed Claude browser account was Free and its Code entry showed Upgrade. No subscription, organization invitation or billing change is performed by this repository.

Python 3.11 or newer is sufficient; no package installation, API key or extra dependency is needed for this CLI. From the repository root:

```powershell
python -m hunt_agent discover --owner tyrone
```

Read the printed report path in a browser. Files are saved under `.hunt/<owner>/<run-id>/`. That directory is ignored by Git. The report has exact evidence, original links, verification dates, explicit unknowns, source failures, coverage limits and external model cost. A confirmed shortlist stays empty until Osioke approves qualification examples and the approver is recorded in configuration. Draft matches remain visible for review.

Resume an interrupted or completed discovery run with unchanged configuration:

```powershell
python -m hunt_agent discover --owner tyrone --resume RUN_ID
```

Completed feed scans are retained; individual posting freshness is rechecked. A changed rule/configuration needs a new run. After a crash, a leftover `running.lock` intentionally prevents overlap: check that its process stopped before manually removing that one lock file. No application submission is implemented, so a discovery rerun cannot duplicate an employer application.

## Sources and qualification

`hunt_agent/config.toml` starts with GuidePoint Security, Chainguard and Wiz Greenhouse boards from the existing source catalog. Greenhouse and Lever adapters are available; add board IDs only after verifying them. No country, arrangement or engagement filter is imposed. Coverage is limited to configured boards, not all worldwide vacancies. Source, candidate, response-size and verification bounds limit each run; omissions/failures are shown, never silently called exhaustive.

The adapters reuse the public GET patterns from `internal-workspace/lib/job-discovery.ts`. See [Greenhouse Job Board API](https://docs.greenhouse.io/job-board.html) and [Lever postings API](https://github.com/lever/postings-api). Verification re-reads the exact published posting through its ATS API and checks identity and canonical URL; it does not claim submission, employer acceptance or a manually inspected page. Unverified, closed, preferred, adjacent and ambiguous matches stay outside the confirmed shortlist. Work authorization and pay are Unknown unless the source states them; “remote” is not “anywhere.”

Draft rules require a threat-modeling duty with an action verb. Credentials/experience alone are ambiguous; preferred and negated statements are separate. These conservative English-language rules are a provisional baseline, not Osioke's approved rubric or validated multilingual coverage. Do not turn on `rubric_approved` until his decision is recorded. Labelled evaluation and agreed precision/recall thresholds remain needed before production qualification.

## Prepare one private review packet

Use an original CV text/Markdown export and explicit private JSON exports. PDFs, DOCX generation, source-data migration and O3hunt integration are not implemented. Do not copy another candidate's evidence into your CV.

```powershell
python -m hunt_agent prepare --owner tyrone --run RUN_ID --job JOB_ID --cv PRIVATE_CV_TEXT_PATH --library PRIVATE_LIBRARY_PATH --questions PRIVATE_QUESTIONS_PATH
```

Questions are a JSON array of `{ "question": "actual employer wording", "options": ["exact option"] }`. The library is an array of `{ "question": "actual employer wording", "answer": "user's saved answer", "source": "user" }`. Omit `options` for a text question. Conflicting entries, missing facts and changed choices remain unanswered. `reusePolicy: "manual_only"` prevents reuse. Actual verification and consent are separate manual boundaries. Every reused answer is a draft to review, not a submission. Each prepare call saves a new versioned packet and a hash of its original CV; it never edits the original inputs.

Preparation includes the existing exact-skill CV-fit heuristic, separately from required-duty qualification. It compares the selected CV against a small vocabulary of skills explicitly mentioned in the posting, showing matched and unconfirmed skills. It measures stated skill coverage, not an ATS passing probability. The pilot does not yet extract a complete requirements list or produce a tailored résumé.

## Team access and privacy

The same skill/code may be used by approved team members through existing repository/Claude access. This CLI has no authentication service: `--owner` is a path namespace, not a security boundary against another user on the same machine. Use separate trusted OS accounts and private checkouts/storage with appropriate filesystem permissions. Never commit CVs, profiles, library exports, private packets or secrets. Never upload `.hunt/` as a shared GitHub Actions artifact. Shared discovery reports must exclude private candidate data; sharing personal files requires the owner's explicit choice. Team access has not been provisioned or tested by this change.

## Cost and remaining integrations

No model API is called. The CLI rejects enabling a provider, reports zero external model calls/cost and ignores API keys in the environment. Claude Code conversation usage and any infrastructure charges remain separate. Future APIs require reviewed pricing, hard pre-call worst-case reservations, resume-safe accounting and approved per-run/daily caps; those APIs are not scaffolded as working integrations here.

O3hunt is documented in [COV-103](https://linear.app/covenda/issue/COV-103/automate-o3hunt-evidence-to-resume-workflow-per-job), but the owner-shared project/instructions and reviewed evidence corpus are still pending. There is no browser form filling, final submission, Gmail, scheduled discovery or automatic messaging in this pilot. Do not retire the existing app until an accepted replacement and data handoff are verified.

Run offline checks with `python -m unittest discover -s hunt_agent/tests -v`. Tests use fictional samples and temporary folders only. A public discovery smoke test can verify source reads separately; it is not proof of Claude execution, team access, O3hunt tailoring or employer submission.
