// The JSON schema we send to the model, and a local validator that checks what comes back.
//
// The model is asked for strict JSON, but we still check it ourselves: a reply can be cut off,
// refused, or valid JSON with a made-up value. The validator returns a list of problems; empty = ok.

export const FIELDS = ["name", "email", "years_experience", "skills", "current_title"];

// Strict mode rules: every property listed in "required", additionalProperties false.
// "Not stated in the resume" is expressed as null, so each type allows null.
export const SCHEMA = {
  type: "object",
  properties: {
    name: { type: ["string", "null"], description: "Full name of the candidate" },
    email: { type: ["string", "null"], description: "Email address exactly as written" },
    years_experience: { type: ["number", "null"], description: "Total years of work experience" },
    skills: { type: ["array", "null"], items: { type: "string" }, description: "Skills listed in the resume" },
    current_title: { type: ["string", "null"], description: "Job title of the current or latest role" },
  },
  required: FIELDS,
  additionalProperties: false,
};

export const RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: { name: "resume", strict: true, schema: SCHEMA },
};

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Lowercase, with spelled-out emails joined: 'priya at gmail dot com' -> 'priya@gmail.com'. */
export function unspell(text) {
  return text.toLowerCase().replace(/\s+at\s+/g, "@").replace(/\s+dot\s+/g, ".");
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonEmptyString = (v) => typeof v === "string" && v.trim() !== "";

/** Returns [data, problem]. problem is null when the text is one JSON object. */
export function parseJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return [null, `not valid JSON (${e.name}: ${e.message})`];
  }
  if (!isObject(data)) return [null, "JSON is not an object"];
  return [data, null];
}

/**
 * Check one extracted record against the schema plus two grounding rules.
 * Grounding: an email must appear in the resume text, and years must be a sane number.
 * A value the resume doesn't contain is a made-up field, the failure the null rule exists to stop.
 */
export function validate(data, resumeText = "") {
  const problems = [];
  if (!isObject(data)) return ["record is not an object"];
  const missing = FIELDS.filter((f) => !(f in data));
  const extra = Object.keys(data).filter((k) => !FIELDS.includes(k));
  if (missing.length) problems.push("missing fields: " + missing.join(", "));
  if (extra.length) problems.push("unexpected fields: " + extra.join(", "));

  for (const f of ["name", "email", "current_title"]) {
    const v = data[f];
    if (v !== null && v !== undefined && !nonEmptyString(v)) problems.push(`${f} must be a non-empty string or null`);
  }

  const email = data.email;
  if (nonEmptyString(email)) {
    const e = email.toLowerCase();
    if (!EMAIL_RE.test(email)) problems.push(`email looks wrong: '${email}'`);
    else if (resumeText && !resumeText.toLowerCase().includes(e) && !unspell(resumeText).includes(e))
      problems.push(`email '${email}' is not in the resume (made up?)`);
  }

  const years = data.years_experience;
  if (years !== null && years !== undefined) {
    if (typeof years !== "number" || !Number.isFinite(years)) problems.push("years_experience must be a number or null");
    else if (years < 0 || years > 60) problems.push(`years_experience out of range: ${years}`);
  }

  const skills = data.skills;
  if (skills !== null && skills !== undefined) {
    if (!Array.isArray(skills) || !skills.every(nonEmptyString))
      problems.push("skills must be a list of non-empty strings or null");
  }
  return problems;
}
