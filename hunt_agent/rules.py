"""Provisional, explainable rules. No model calls or applicant fact inference."""
import hashlib
import html
import re
from html.parser import HTMLParser

RULE_VERSION = "draft-1"
TOPIC = re.compile(r"\bthreat[\s-]+model(?:l?ing|s)?\b", re.I)
ACTION = re.compile(r"\b(?:perform|conduct|lead|own|facilitate|develop|create|deliver|execute|drive|build|maintain|implement|undertake|carry out)(?:s|ing)?\b", re.I)
PREFERRED = re.compile(r"\b(?:preferred|nice[- ]to[- ]have|bonus|a plus|desirable|advantageous|ideally)\b", re.I)
EXPERIENCE = re.compile(r"\b(?:experience|familiarity|knowledge|understanding|exposure|proficiency)\b", re.I)
NEGATED = re.compile(r"\b(?:no|not|never|without|isn't|is not|does not|do not|won't|will not)\b", re.I)


class Text(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.ignored = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.ignored += 1
        if tag in {"p", "div", "li", "br", "h1", "h2", "h3", "h4"}:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in {"script", "style"}:
            self.ignored = max(0, self.ignored - 1)
        if tag in {"p", "div", "li", "h1", "h2", "h3", "h4"}:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.ignored:
            self.parts.append(data)


def plain(text):
    parser = Text()
    parser.feed(html.unescape(html.unescape(str(text))))
    return "\n".join(line for raw in "".join(parser.parts).splitlines()
                     if (line := re.sub(r"[ \t]+", " ", raw).strip()))


def qualify(description):
    """Separate duties from credentials and preferred mentions; retain exact excerpts."""
    evidence = {key: [] for key in ("required", "preferred", "ambiguous", "adjacent")}
    section = ""
    for line in description.splitlines():
        heading = line.strip(" :•-*").casefold()
        if heading in {"preferred", "preferred qualifications", "nice to have", "bonus points"}:
            section = "preferred"
        elif heading in {"responsibilities", "your responsibilities", "what you'll do", "what you will do", "the role", "duties", "requirements", "required qualifications", "qualifications", "about us", "benefits"}:
            section = ""
        if not TOPIC.search(line):
            continue
        # Use the whole sentence to avoid promoting a preferred/negated clause.
        for sentence in re.split(r"(?<=[.!?;])\s+", line):
            if not TOPIC.search(sentence):
                continue
            category = ("adjacent" if NEGATED.search(sentence) else
                        "preferred" if section == "preferred" or PREFERRED.search(sentence) else
                        "ambiguous" if EXPERIENCE.search(sentence) else
                        "required" if ACTION.search(sentence) else "ambiguous")
            evidence[category].append(sentence)
    category = next((key for key in ("required", "preferred", "ambiguous", "adjacent") if evidence[key]), "unrelated")
    return {"category": category, "evidence": evidence.get(category, []), "rule_version": RULE_VERSION,
            "reason": {"required": "Explicit threat-modeling duty; provisional rule match.",
                       "preferred": "Threat modeling appears as a preference.",
                       "ambiguous": "Mention does not establish a required duty; review needed.",
                       "adjacent": "Negated mention; no confirmed duty.",
                       "unrelated": "No explicit threat-modeling evidence."}[category]}


def fingerprint(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def cv_fit(cv_text, requirements):
    """Adapt the existing jobFit exact-skill heuristic; never an ATS pass prediction."""
    normalize = lambda text: re.sub(r"[^a-z0-9+#.]+", " ", text.casefold()).strip()
    cv = " " + normalize(cv_text) + " "
    matched = [skill for skill in requirements if " " + normalize(skill) + " " in cv]
    return {"score": round(100 * len(matched) / len(requirements)) if cv_text.strip() and requirements else None,
            "matched": matched, "unconfirmed": [s for s in requirements if s not in matched],
            "method": "Exact stated-skill coverage, not employer ATS success probability."}


def answer_drafts(questions, library):
    """Exact saved user answers only; changed options and private checks remain unresolved."""
    def key(text):
        return re.sub(r"\s+", " ", str(text)).strip().rstrip(" *").casefold()
    if not isinstance(questions, list) or not isinstance(library, list) or len(questions) > 100 or len(library) > 5000:
        raise ValueError("Questions/library must be bounded JSON arrays.")
    drafts = []
    for question in questions:
        if not isinstance(question, dict):
            raise ValueError("Each question must be an object.")
        label = str(question.get("question", "")).strip()
        choices = question.get("options", [])
        if not label or len(label) > 4000 or not isinstance(choices, list) or len(choices) > 500:
            raise ValueError("Invalid question or options.")
        checks = " ".join([label, *map(str, choices)])
        protected = bool(re.search(r"\b(?:human|captcha|robot|bot|ai agent|verification|password|security code|consent|agree|privacy|terms|certify|attest)\b", checks, re.I))
        matches = [row for row in library if isinstance(row, dict) and key(row.get("question", "")) == key(label)
                   and row.get("source") == "user" and row.get("reusePolicy") != "manual_only"
                   and str(row.get("answer", "")).strip()]
        # Conflicting saved values require review, rather than arbitrary selection.
        answers = {str(row["answer"]).strip() for row in matches}
        answer = next(iter(answers)) if len(answers) == 1 and not protected else None
        if choices and answer is not None:
            exact = [str(choice) for choice in choices if key(choice) == key(answer)]
            answer = exact[0] if len(exact) == 1 else None
        drafts.append({"question": label, "options": choices, "answer": answer,
                       "status": "manual_verification_or_consent" if protected else "draft_for_review" if answer is not None else "needs_input",
                       "source": "Answers library" if answer is not None else None})
    return drafts
