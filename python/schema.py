"""The JSON schema we send to the model, and a local validator that checks what comes back.

The model is asked for strict JSON, but we still check it ourselves: a reply can be cut off,
refused, or valid JSON with a made-up value. The validator returns a list of problems; empty = ok.
"""
import json
import re

FIELDS = ["name", "email", "years_experience", "skills", "current_title"]

# Strict mode rules: every property listed in "required", additionalProperties false.
# "Not stated in the resume" is expressed as null, so each type allows null.
SCHEMA = {
    "type": "object",
    "properties": {
        "name": {"type": ["string", "null"], "description": "Full name of the candidate"},
        "email": {"type": ["string", "null"], "description": "Email address exactly as written"},
        "years_experience": {"type": ["number", "null"], "description": "Total years of work experience"},
        "skills": {"type": ["array", "null"], "items": {"type": "string"}, "description": "Skills listed in the resume"},
        "current_title": {"type": ["string", "null"], "description": "Job title of the current or latest role"},
    },
    "required": FIELDS,
    "additionalProperties": False,
}

RESPONSE_FORMAT = {
    "type": "json_schema",
    "json_schema": {"name": "resume", "strict": True, "schema": SCHEMA},
}

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def unspell(text):
    """Lowercase, with spelled-out emails joined: 'priya at gmail dot com' -> 'priya@gmail.com'."""
    t = re.sub(r"\s+at\s+", "@", text.lower())
    return re.sub(r"\s+dot\s+", ".", t)


def parse_json(text):
    """Return (data, problem). problem is None when the text is one JSON object."""
    try:
        data = json.loads(text)
    except (json.JSONDecodeError, TypeError) as e:
        return None, f"not valid JSON ({e.__class__.__name__}: {e})"
    if not isinstance(data, dict):
        return None, "JSON is not an object"
    return data, None


def validate(data, resume_text=""):
    """Check one extracted record against the schema plus two grounding rules.

    Grounding: an email must appear in the resume text, and years must be a sane number.
    A value the resume doesn't contain is a made-up field, the failure the null rule exists to stop.
    """
    problems = []
    if not isinstance(data, dict):
        return ["record is not an object"]
    missing = [f for f in FIELDS if f not in data]
    extra = [k for k in data if k not in FIELDS]
    if missing:
        problems.append("missing fields: " + ", ".join(missing))
    if extra:
        problems.append("unexpected fields: " + ", ".join(extra))

    for f in ("name", "email", "current_title"):
        v = data.get(f)
        if v is not None and (not isinstance(v, str) or not v.strip()):
            problems.append(f"{f} must be a non-empty string or null")

    email = data.get("email")
    if isinstance(email, str) and email.strip():
        if not EMAIL_RE.match(email):
            problems.append(f"email looks wrong: {email!r}")
        elif resume_text and email.lower() not in resume_text.lower() and email.lower() not in unspell(resume_text):
            problems.append(f"email {email!r} is not in the resume (made up?)")

    years = data.get("years_experience")
    if years is not None:
        if isinstance(years, bool) or not isinstance(years, (int, float)):
            problems.append("years_experience must be a number or null")
        elif not 0 <= years <= 60:
            problems.append(f"years_experience out of range: {years}")

    skills = data.get("skills")
    if skills is not None:
        if not isinstance(skills, list) or not all(isinstance(s, str) and s.strip() for s in skills):
            problems.append("skills must be a list of non-empty strings or null")
    return problems
