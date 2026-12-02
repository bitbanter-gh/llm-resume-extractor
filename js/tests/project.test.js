// Run from the js folder:  node --test
import { test } from "node:test";
import assert from "node:assert/strict";

import { CostMeter, callCostUsd, toInr } from "../cost.js";
import { checkReply } from "../extract.js";
import { SCHEMA, FIELDS, validate } from "../schema.js";
import { score } from "../score.js";

const RESUME = "Priya Nair\npriya.nair@example.com\n6 years of experience";
const GOOD = { name: "Priya Nair", email: "priya.nair@example.com", years_experience: 6, skills: ["Python"], current_title: null };
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

// schema
test("strict shape", () => {
  assert.deepEqual(SCHEMA.required, FIELDS);
  assert.equal(SCHEMA.additionalProperties, false);
  for (const f of FIELDS) assert.ok(SCHEMA.properties[f].type.includes("null"));
});

// validate
test("good record", () => assert.deepEqual(validate(GOOD, RESUME), []));

test("all null is valid", () => {
  assert.deepEqual(validate(Object.fromEntries(FIELDS.map((f) => [f, null])), RESUME), []);
});

test("missing and extra fields", () => {
  const bad = { ...GOOD, phone: "123" };
  delete bad.email;
  const p = validate(bad, RESUME).join(" ");
  assert.match(p, /missing fields: email/);
  assert.match(p, /unexpected fields: phone/);
});

test("made-up email", () => {
  assert.ok(validate({ ...GOOD, email: "priya@gmail.com" }, RESUME).some((x) => x.includes("not in the resume")));
});

test("spelled-out email is grounded", () => {
  const text = "vikram mehta, 6+ yrs. mail me vikram_mehta52 at gmail dot com . open to relocate";
  assert.deepEqual(validate({ ...GOOD, name: "Vikram Mehta", email: "vikram_mehta52@gmail.com" }, text), []);
});

test("bad types", () => {
  assert.ok(validate({ ...GOOD, years_experience: "6" }, RESUME).length);
  assert.ok(validate({ ...GOOD, years_experience: true }, RESUME).length);
  assert.ok(validate({ ...GOOD, years_experience: 99 }, RESUME).length);
  assert.ok(validate({ ...GOOD, skills: "Python, Go" }, RESUME).length);
  assert.ok(validate({ ...GOOD, name: "" }, RESUME).length);
});

// checkReply
const reply = (content, finish = "stop", refusal = null) => ({ content, finish_reason: finish, refusal });

test("reply ok", () => {
  const [data, problem] = checkReply(reply(JSON.stringify(GOOD)), RESUME);
  assert.equal(problem, null);
  assert.equal(data.name, "Priya Nair");
});

test("cut-off reply is not parsed", () => {
  // Valid-looking JSON, but the model stopped on max_tokens: reject before parsing.
  const [, problem] = checkReply(reply(JSON.stringify(GOOD), "length"), RESUME);
  assert.match(problem, /cut off/);
});

test("refusal", () => {
  const [, problem] = checkReply(reply("", "stop", "I can't help with that."), RESUME);
  assert.match(problem, /refused/);
});

test("broken JSON", () => {
  const [, problem] = checkReply(reply('{"name": "Priya'), RESUME);
  assert.match(problem, /not valid JSON/);
});

// score
test("field accuracy", () => {
  const items = [{ id: "a", gold: GOOD }, { id: "b", expected: { ...GOOD, email: null } }];
  const recs = [
    { id: "a", ok: true, data: { ...GOOD, name: "priya  NAIR", skills: ["python"] }, cost_inr: 0.01 },
    { id: "b", ok: true, data: GOOD, cost_inr: 0.02 },
  ];
  const s = score(items, recs);
  assert.equal(s.valid_pct, 100);
  assert.equal(s.field_accuracy_pct.name, 100);
  assert.equal(s.field_accuracy_pct.email, 50); // b expected null, got an email
  close(s.total_inr, 0.03);
});

// cost
test("price table", () => {
  // 1M in at $0.15 + 1M out at $0.60
  close(callCostUsd("openai/gpt-4o-mini", 1_000_000, 1_000_000), 0.75);
  close(callCostUsd("openai/gpt-4o-mini", 400, 70), 0.000102);
});

test("reported cost wins", () => assert.equal(callCostUsd("openai/gpt-4o-mini", 400, 70, 0.0002), 0.0002));

test("unknown model", () => assert.throws(() => callCostUsd("some/model", 10, 10)));

test("rupees", () => close(toInr(1.0, 92.75), 92.75));

test("meter running total", () => {
  const m = new CostMeter("openai/gpt-4o-mini", 100);
  const first = m.add(400, 70);
  m.add(500, 80); // a retry is billed too
  close(first, 0.0102);
  assert.deepEqual([m.calls, m.tokensIn, m.tokensOut], [2, 900, 150]);
  close(m.usd, 0.000102 + 0.000123);
  close(m.per(2), m.inr / 2);
});
