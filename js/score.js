#!/usr/bin/env node
// Score a results.jsonl against the expected answers in the input file.
//
//   node score.js samples/resumes.json results.jsonl
//
// Each input item may carry "expected" (or "gold"): {name, email, years_experience, skills, current_title}.
// Prints % valid, accuracy per field (null counts as an answer: expected null + got null = right),
// and the total rupees from the run. Free: it reads files only.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { loadResumes } from "./extract.js";
import { FIELDS } from "./schema.js";

const norm = (s) => String(s).toLowerCase().split(/\s+/).filter(Boolean).join(" ");

export function fieldRight(field, got, want) {
  if (want === null || want === undefined || got === null || got === undefined)
    return (got === null || got === undefined) && (want === null || want === undefined);
  if (field === "years_experience") return typeof got === "number" && Math.abs(got - Number(want)) <= 0.5;
  if (field === "skills") {
    const a = new Set(got.map(norm));
    const b = new Set(want.map(norm));
    return a.size === b.size && [...a].every((x) => b.has(x));
  }
  return norm(got) === norm(want);
}

export function score(items, records) {
  const gold = new Map();
  for (const it of items) {
    const want = it.expected ?? it.gold;
    if (want !== null && want !== undefined) gold.set(String(it.id), want);
  }
  const recs = new Map(records.map((r) => [r.id, r]));
  const right = Object.fromEntries(FIELDS.map((f) => [f, 0]));
  let nGold = 0;
  for (const [rid, want] of gold) {
    const r = recs.get(rid);
    if (!r) continue;
    nGold += 1;
    const got = r.data ?? {};
    for (const f of FIELDS) right[f] += r.ok && fieldRight(f, got[f], want[f]) ? 1 : 0;
  }
  return {
    resumes: records.length,
    valid_pct: records.length ? (100 * records.filter((r) => r.ok).length) / records.length : 0,
    scored: nGold,
    field_accuracy_pct: Object.fromEntries(FIELDS.map((f) => [f, nGold ? (100 * right[f]) / nGold : 0])),
    total_inr: records.reduce((n, r) => n + r.cost_inr, 0),
  };
}

export function main(argv = process.argv.slice(2)) {
  const items = loadResumes(argv[0]); // same loader as extract.js: list, {"resumes": [...]}, or folder
  const records = fs.readFileSync(argv[1], "utf-8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  const s = score(items, records);
  console.log(`Valid: ${s.valid_pct.toFixed(1)}% of ${s.resumes}   scored against expected: ${s.scored}`);
  for (const [f, pct] of Object.entries(s.field_accuracy_pct)) console.log(`  ${f.padEnd(17)} ${pct.toFixed(1).padStart(5)}%`);
  console.log(`Total cost: Rs ${s.total_inr.toFixed(4)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
