"""Read-only public Greenhouse/Lever boards, adapted from job-discovery.ts."""
import json
import re
import urllib.error
import urllib.parse
import urllib.request

from .rules import plain

MAX_BYTES = 8_000_000
API_HOSTS = {"boards-api.greenhouse.io", "api.lever.co", "api.eu.lever.co"}
SKILLS = ("Threat modeling", "Threat modelling", "STRIDE", "PASTA", "Python", "Linux", "AWS", "Azure", "GCP", "Kubernetes", "Docker", "Terraform", "NIST", "MITRE ATT&CK", "AppSec", "CI/CD", "SAST", "DAST")


class SourceError(ValueError):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def get_json(url):
    target = urllib.parse.urlsplit(url)
    if target.scheme != "https" or target.hostname not in API_HOSTS or target.username or target.password or target.port or target.fragment:
        raise SourceError("Only fixed HTTPS employer-feed API hosts are allowed.")
    request = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "Hunt-read-only-pilot/0.1"})
    try:
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=15) as response:
            if "json" not in response.headers.get("Content-Type", "").lower():
                raise SourceError("Employer feed did not return JSON.")
            raw = response.read(MAX_BYTES + 1)
            if len(raw) > MAX_BYTES:
                raise SourceError("Employer response exceeded its size bound.")
            return json.loads(raw)
    except urllib.error.HTTPError as exc:
        raise SourceError(f"Employer feed returned HTTP {exc.code}.") from None
    except (OSError, ValueError) as exc:
        if isinstance(exc, SourceError):
            raise
        raise SourceError("Employer feed could not be read; no automatic retry.") from None


def validate_board(board):
    if not isinstance(board, dict) or board.get("provider") not in {"greenhouse", "lever"}:
        raise ValueError("Supported pilot sources are Greenhouse and Lever.")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}", str(board.get("board", ""))):
        raise ValueError("Invalid employer board identifier.")
    if board.get("region", "global") not in {"global", "eu"} or board.get("region") == "eu" and board["provider"] != "lever":
        raise ValueError("Only Lever supports the EU API region.")
    if not isinstance(board.get("company"), str) or not 1 <= len(board["company"]) <= 200:
        raise ValueError("A stated company name is required.")


def base_url(board):
    validate_board(board)
    name = board["board"]
    return (f"https://boards-api.greenhouse.io/v1/boards/{name}/jobs" if board["provider"] == "greenhouse"
            else f"https://api.{'eu.' if board.get('region') == 'eu' else ''}lever.co/v0/postings/{name}")


def canonical(url):
    parsed = urllib.parse.urlsplit(str(url))
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.port:
        raise SourceError("Posting has no valid canonical HTTPS URL.")
    # Never fetch canonical URLs here; only fixed provider APIs are requested.
    # Preserve requisition query identifiers; fragments/tracking are not identity.
    query = [(k, v) for k, v in urllib.parse.parse_qsl(parsed.query) if not k.lower().startswith("utm_") and k.lower() not in {"source", "gh_src"}]
    return urllib.parse.urlunsplit(("https", parsed.netloc.lower(), parsed.path.rstrip("/"), urllib.parse.urlencode(query), ""))


def normalize(row, board):
    greenhouse = board["provider"] == "greenhouse"
    external_id = str(row.get("id", ""))
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", external_id):
        raise SourceError("Invalid posting identifier.")
    categories = row.get("categories") or {}
    raw = row.get("content", "") if greenhouse else "\n".join([
        row.get("descriptionPlain") or row.get("description", ""),
        *[str(item.get("text", "")) + "\n" + str(item.get("content", "")) for item in row.get("lists", [])],
        row.get("additionalPlain") or row.get("additional", "")])
    description = plain(raw)
    if not description or len(description) > 200_000:
        raise SourceError("Missing or oversized description; not qualified from truncated text.")
    title = plain(row.get("title" if greenhouse else "text", ""))
    if not title or len(title) > 500:
        raise SourceError("Invalid posting title.")
    location = str((row.get("location") or {}).get("name", "")) if greenhouse else str(categories.get("location", ""))
    mode = next((m for m in ("hybrid", "remote", "on-site") if m in (str(row.get("workplaceType", "")) + " " + location).lower()), "Unknown")
    return {"id": f"{board['provider']}:{board.get('region', 'global')}:{board['board']}:{external_id}",
            "external_id": external_id, "title": title, "company": board["company"],
            "url": canonical(row.get("absolute_url" if greenhouse else "hostedUrl", "")),
            "description": description, "location": location or "Unknown", "work_mode": mode,
            "skills": [skill for skill in SKILLS if re.search(r"(?<!\w)" + re.escape(skill) + r"(?!\w)", description, re.I)],
            "engagement_type": str(categories.get("commitment") or row.get("employmentType") or "Unknown"),
            "eligibility": "Unknown", "pay": row.get("salaryRange") or "Unknown", "source": dict(board)}


def read_board(board, fetch=get_json):
    url = base_url(board)
    if board["provider"] == "greenhouse":
        data = fetch(url + "?content=true")
        if not isinstance(data, dict) or not isinstance(data.get("jobs"), list):
            raise SourceError("Unexpected Greenhouse response.")
        rows, complete = data["jobs"], True
    else:
        rows, complete = [], False
        for skip in range(0, 1000, 250):
            page = fetch(f"{url}?mode=json&skip={skip}&limit=250")
            if not isinstance(page, list):
                raise SourceError("Unexpected Lever response.")
            rows.extend(page)
            if len(page) < 250:
                complete = True
                break
    if len(rows) > 3000:
        rows, complete = rows[:3000], False
    jobs, rejected = [], 0
    for row in rows:
        try:
            jobs.append(normalize(row, board))
        except (ValueError, TypeError, AttributeError):
            rejected += 1
    return jobs, {"source": dict(board), "complete": complete and rejected == 0,
                  "fetched": len(rows), "rejected": rejected, "status": "ok"}


def verify(job, fetch=get_json):
    """Re-read the exact provider posting; HTTP success alone is not verification."""
    board = job["source"]
    url = base_url(board) + "/" + job["external_id"]
    try:
        data = fetch(url + ("?mode=json" if board["provider"] == "lever" else ""))
        fresh = normalize(data, board)
        if fresh["id"] != job["id"] or fresh["url"] != job["url"]:
            return "UNVERIFIED", None
        return "VERIFIED", fresh
    except SourceError as exc:
        status = "CLOSED" if "HTTP 404" in str(exc) or "HTTP 410" in str(exc) else "CHECK BY HAND"
        return status, None
    except (ValueError, TypeError, AttributeError):
        return "UNVERIFIED", None
