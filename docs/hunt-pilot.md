# Hunt Claude Code pilot

Hunt is a small Claude Code skill and Python CLI for discovering opportunities that require performing threat modeling. It searches public employer boards, prepares unsent answer-review packets, and maps per-job CV evidence into source-preserving résumé drafts. The current CyberApply app, sign-in, CVs and saved records are unchanged.

## Use in Claude Code

Open this repository in Claude Code and start a new session. The project skill is at `.claude/skills/hunt/SKILL.md`; invoke `/hunt` or ask Claude to run Hunt. The owner has since authenticated Claude Code through the Covenda Labs Console, but its reported credit balance blocks Claude requests. The deterministic Python commands work independently. No subscription, funding, organization invitation or billing change is performed by this repository.

Python 3.11 or newer is sufficient for discovery, answer packets and evidence mapping; no API key or extra dependency is needed for those commands. Optional document export has separate local dependencies. From the repository root:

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

Use an original CV text/Markdown export and explicit private JSON exports. Direct PDF/DOCX CV input and automatic source-data migration are not implemented. Do not copy another candidate's evidence into your CV.

```powershell
python -m hunt_agent prepare --owner tyrone --run RUN_ID --job JOB_ID --cv PRIVATE_CV_TEXT_PATH --library PRIVATE_LIBRARY_PATH --questions PRIVATE_QUESTIONS_PATH
```

Questions are a JSON array of `{ "question": "actual employer wording", "options": ["exact option"] }`. The library is an array of `{ "question": "actual employer wording", "answer": "user's saved answer", "source": "user" }`. Omit `options` for a text question. Conflicting entries, missing facts and changed choices remain unanswered. `reusePolicy: "manual_only"` prevents reuse. Actual verification and consent are separate manual boundaries. Every reused answer is a draft to review, not a submission. Each prepare call saves a new versioned packet and a hash of its original CV; it never edits the original inputs.

Preparation includes the adapted exact-skill CV-fit heuristic, separately from required-duty qualification. It compares the selected CV against a small vocabulary of skills explicitly mentioned in the posting, showing matched and unconfirmed skills. It measures stated skill coverage, not an ATS passing probability. Answer packets keep the selected original CV; tailoring is a separate explicit command.

## Per-job evidence and résumé draft

The workflow documented in [COV-103](https://linear.app/covenda/issue/COV-103/automate-o3hunt-evidence-to-resume-workflow-per-job) and [COV-107](https://linear.app/covenda/issue/COV-107/kimi-recover-evidence-backed-accomplishments-for-resume-gaps) is implemented as a conservative first increment, without claiming access to O3hunt's private Claude project or evidence corpus.

```powershell
python -m hunt_agent tailor --owner tyrone --run RUN_ID --job JOB_ID --cv PRIVATE_CV_TEXT_PATH
```

Choose a verified posting categorized as a required threat-modeling duty. The command creates a new `tailoring-...` directory within that private run, with:

- `original-cv.md` and `posting.txt`: preserved source text, with hashes and posting verification time in `review.json`.
- `evidence-map.json` and `review.md`: exact requirement excerpts, original CV bullet line numbers and nearby role context, lexical candidate matches, gaps, and experience questions requiring confirmation. Matching terms do not establish that a requirement is met.
- `resume-draft.md`: the original wording with relevant bullets moved earlier only within their existing contiguous group. No new accomplishments, employers, dates, metrics or credentials are added. Wrapped groups are left intact.

Requirement extraction is heuristic, not a claim of complete coverage. Review the original posting and use `--requirements PRIVATE_JSON_PATH` for a JSON array of exact posting excerpts when needed. Source text that is not represented as CV bullets may remain an explicit gap. The employer's stated work is quoted rather than inferring private company problems. Numeric experience requirements are never answered from guessed date arithmetic. Earlier draft versions and source files remain unchanged.

An optional `--ledger PRIVATE_LEDGER_JSON_PATH` accepts owner-reviewed per-job evidence using this format (illustrative placeholders, not applicant facts):

```json
{
  "owner": "YOUR_LOCAL_OWNER_ID",
  "job_id": "EXACT_JOB_ID",
  "admissibility_confirmed": true,
  "policy_note": "Owner-reviewed source and cutoff rules for this job",
  "claims": [{
    "id": "UNIQUE_CLAIM_ID",
    "quote": "Exact source excerpt",
    "verified": true,
    "approved_for_job": true,
    "confidentiality": "approved_for_this_job",
    "employer_role_dates": "Exact source context",
    "source": {"path": "PRIVATE_TEXT_SOURCE_PATH", "sha256": "SHA256_OF_UTF8_TEXT"}
  }]
}
```

Hashes use SHA-256 of text read as UTF-8 with normalized line endings, matching `hunt_agent.rules.fingerprint`. Relative source paths resolve beside the ledger. Unknown admissibility/cutoff rules, unsourced/confidential claims, duplicate IDs and source/hash mismatches exclude claims. Accepted evidence is shown for review, never inserted into the CV automatically. A private ledger snapshot and hash preserve the policy/evidence trail. Recalled achievements without sources remain unverified. This is not a replacement for the missing O3hunt claims corpus or its Commvault-specific rules; no persistent normalized candidate profile is created.

Optional local document export:

```powershell
python -m hunt_agent export-documents --owner tyrone --run RUN_ID --version tailoring_VERSION_ID
```

Use the exact `tailoring-...` directory name printed by `tailor`. This command requires `python-docx`, `reportlab` and `pypdf` in the selected Python environment; it is not an extra requirement for core discovery. It preserves the mapped draft's hash, creates versioned DOCX and PDF drafts and records local PDF page count in `export.json`. The two documents are separate local renders; Google Docs pagination may differ. Visually inspect all pages and verify the actual Google Docs page count before accepting a real résumé. Google Docs upload/count verification is not implemented, and exporting does not mark a document accepted. Only fictional local exports have been checked so far; no real applicant résumé has been tailored in this increment.

## What CyberApply contributes

| Existing component | Use in Hunt |
| --- | --- |
| `internal-workspace/lib/job-discovery.ts` | Public Greenhouse/Lever GET patterns adapted into Python source readers. |
| `internal-workspace/lib/job-catalog.ts` | Initial real employer board identifiers. |
| `internal-workspace/lib/job-browse.ts` and `cyber-domain.ts` | Adapted exact-skill coverage idea; Hunt shows its limited vocabulary and unconfirmed skills. |
| `application_agent/answer_memory.py` and profile-answer policy | Saved user-answer matching and current-choice validation principles adapted into review packets. |
| Existing CVs and Answers library content | Reusable through owner-chosen private text/JSON exports; not connected or copied automatically. |
| Existing sign-in, UI, browser runner, videos and notifications | Not used by Hunt. The deployed app and existing applications remain separate. |

Hunt shares this repository and its existing Linear project/history. It does not call the CyberApply hosted app as a backend or migrate its live data. Moving useful logic avoids rebuilding everything, while leaving an eventual data handoff and app retirement as explicit separate decisions.

## Team access and privacy

The same skill/code may be used by approved team members through existing repository/Claude access. This CLI has no authentication service: `--owner` is a path namespace, not a security boundary against another user on the same machine. Use separate trusted OS accounts and private checkouts/storage with appropriate filesystem permissions. Never commit CVs, profiles, library exports, private packets or secrets. Never upload `.hunt/` as a shared GitHub Actions artifact. Shared discovery reports must exclude private candidate data; sharing personal files requires the owner's explicit choice. Team access has not been provisioned or tested by this change.

## Cost and remaining integrations

No model API is called. The CLI rejects enabling a provider, reports zero external model calls/cost and ignores API keys in the environment. Claude Code conversation usage and any infrastructure charges remain separate. Future APIs require reviewed pricing, hard pre-call worst-case reservations, resume-safe accounting and approved per-run/daily caps; those APIs are not scaffolded as working integrations here.

O3hunt workflow instructions are available in Linear and inform the per-job increment above. Its private Claude project link, reviewed evidence corpus, specific source/cutoff policy and end-to-end Cotiviti acceptance run remain pending. There is no browser form filling, final submission, Gmail, scheduled discovery or automatic messaging in this pilot. Do not retire the existing app until an accepted replacement and data handoff are verified.

Run offline checks with `python -m unittest discover -s hunt_agent/tests -v`. Tests use fictional samples and temporary folders only; document export checks skip when the optional packages are absent. A public discovery smoke test can verify source reads separately; it is not proof of Claude execution, team access, access to the O3hunt private corpus or employer submission.
