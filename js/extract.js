#!/usr/bin/env node
// Resume to JSON extractor with a cost meter.
//
//   node extract.js samples/resumes.json --dry-run          # no network, fake model, proves the pipeline
//   node extract.js samples/resumes.json                    # prints the plan and a cost estimate, calls nothing
//   node extract.js samples/resumes.json --yes              # real calls (needs AI_GATEWAY_API_KEY)
//   node extract.js samples/test13.json --yes --prompt v2   # the fixed prompt from the video
//
// Input: a JSON file with a list of {"id": ..., "text": ...}, or a folder of .txt files (id = file name).
// Output: one JSON line per resume in --out (default results.jsonl).
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

import * as llm from "./llm.js";
import { CostMeter, callCostUsd, toInr, USD_INR } from "./cost.js";
import { parseJson, validate } from "./schema.js";

const EST_OUT_TOKENS = 80; // a filled record is about 60-90 tokens

export function loadResumes(source) {
  if (fs.statSync(source).isDirectory()) {
    return fs.readdirSync(source).filter((f) => f.endsWith(".txt")).sort()
      .map((f) => ({ id: path.basename(f, ".txt"), text: fs.readFileSync(path.join(source, f), "utf-8") }));
  }
  let items = JSON.parse(fs.readFileSync(source, "utf-8"));
  if (!Array.isArray(items)) items = items.resumes ?? items.items ?? []; // allow {"resumes": [...]}
  const out = [];
  items.forEach((it, i) => {
    const text = it.text || it.resume || "";
    if (text.trim()) {
      const { id, text: _t, ...rest } = it;
      out.push({ id: String(id ?? i), text, ...rest });
    }
  });
  return out;
}

/** Returns [data, problem]. Order matters: a cut-off or refused reply is never parsed. */
export function checkReply(reply, resumeText) {
  if (reply.refusal) return [null, "model refused: " + reply.refusal];
  if (reply.finish_reason !== "stop") return [null, `finish_reason is '${reply.finish_reason}', reply was cut off`];
  const [data, problem] = parseJson(reply.content);
  if (problem) return [null, problem];
  const problems = validate(data, resumeText);
  return problems.length ? [null, problems.join("; ")] : [data, null];
}

/** At most two calls: the first, and one retry that tells the model what was wrong. */
export async function extractOne(item, call, meter, show, system = null) {
  let messages = llm.buildMessages(item.text, system);
  const rec = { id: item.id, ok: false, data: null, attempts: 0, tokens_in: 0, tokens_out: 0, cost_inr: 0, error: null };
  for (const attempt of [1, 2]) {
    const reply = await call(messages, attempt);
    const rupees = meter.add(reply.tokens_in, reply.tokens_out, reply.cost_usd);
    rec.attempts = attempt;
    rec.tokens_in += reply.tokens_in;
    rec.tokens_out += reply.tokens_out;
    rec.cost_inr += rupees;
    const [data, problem] = checkReply(reply, item.text);
    show(item.id, attempt, reply, rupees, problem);
    if (!problem) {
      Object.assign(rec, { ok: true, data, error: null });
      break;
    }
    rec.error = problem;
    messages = [
      ...messages,
      { role: "assistant", content: reply.content },
      { role: "user", content: `That reply was invalid: ${problem}. Reply again with the complete JSON object only.` },
    ];
  }
  rec.cost_inr = Math.round(rec.cost_inr * 1e6) / 1e6;
  return rec;
}

const num = (n) => n.toLocaleString("en-US");

function makePrinter(meter) {
  const tty = process.stderr.isTTY;
  const progress = (nChars) => {
    if (tty) process.stderr.write(`\r    streaming... ${nChars} chars`);
  };
  const show = (rid, attempt, reply, rupees, problem) => {
    if (tty) process.stderr.write("\r" + " ".repeat(40) + "\r");
    const tag = problem ? "INVALID" : "ok";
    const retry = attempt === 2 ? " (retry)" : "";
    console.log(`  ${String(rid).padEnd(8)}${retry.padEnd(8)} in ${String(reply.tokens_in).padStart(4)}  out ${String(reply.tokens_out).padStart(3)}  `
      + `Rs ${rupees.toFixed(4)}   running Rs ${meter.inr.toFixed(4)}   ${tag}`);
    if (problem) console.log(`            -> ${problem}`);
  };
  return [progress, show];
}

const HELP = `usage: node extract.js <source> [--out FILE] [--limit N] [--model NAME] [--prompt v1|v2] [--dry-run] [--yes]

  source      JSON list of {id, text} or a folder of .txt resumes
  --out       output JSONL (default results.jsonl)
  --limit     only the first N resumes
  --model     provider/model name (default ${llm.MODEL})
  --prompt    v1 or v2 (v2 adds the four fix rules)
  --dry-run   fake model, no network calls
  --yes       really call the API (costs money)`;

export async function main(argv = process.argv.slice(2)) {
  const { values: args, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string", default: "results.jsonl" },
      limit: { type: "string", default: "0" },
      model: { type: "string", default: llm.MODEL },
      prompt: { type: "string", default: "v1" },
      "dry-run": { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (args.help || positionals.length !== 1) {
    console.log(HELP);
    return args.help ? 0 : 2;
  }
  if (!["v1", "v2"].includes(args.prompt)) {
    console.error("--prompt must be v1 or v2");
    return 2;
  }
  const source = positionals[0];
  const dryRun = args["dry-run"];
  const system = args.prompt === "v2" ? llm.SYSTEM_V2 : llm.SYSTEM;
  let resumes = loadResumes(source);
  const limit = parseInt(args.limit, 10);
  if (limit) resumes = resumes.slice(0, limit);
  if (!resumes.length) {
    console.error(`no resumes found in ${source}`);
    return 1;
  }

  if (!dryRun && !args.yes) { // plan + estimate only
    const tin = resumes.reduce((n, r) => n + llm.buildMessages(r.text, system).reduce((k, m) => k + llm.countTokens(m.content) + 4, 0) + 3, 0);
    const usd = callCostUsd(args.model, tin, EST_OUT_TOKENS * resumes.length);
    console.log(`Plan: ${resumes.length} resumes -> ${args.model} at ${llm.BASE_URL}`);
    console.log(`Estimate: ~${num(tin)} input + ~${num(EST_OUT_TOKENS * resumes.length)} output tokens = `
      + `$${usd.toFixed(5)} = Rs ${toInr(usd).toFixed(4)} (at Rs ${USD_INR}/USD), more if retries happen.`);
    console.log("Nothing was sent. Add --yes to run it, or --dry-run to test offline.");
    return 0;
  }
  if (args.yes && !dryRun && !process.env.AI_GATEWAY_API_KEY) {
    console.error("AI_GATEWAY_API_KEY is not set.");
    return 1;
  }

  const meter = new CostMeter(args.model);
  const [progress, show] = makePrinter(meter);
  let callFor;
  if (dryRun) {
    // The second resume gets a cut-off first reply, so a dry run also shows the retry path.
    const bad = new Set(resumes.length > 1 ? [resumes[1].id] : []);
    callFor = (item) => (msgs, attempt) => llm.fakeStreamChat(msgs, args.model, progress, attempt === 1 && bad.has(item.id));
  } else {
    callFor = () => (msgs) => llm.streamChat(msgs, args.model, progress);
  }

  const mode = dryRun ? "DRY RUN (fake model, no network)" : `LIVE ${args.model}`;
  console.log(`${mode}: ${resumes.length} resumes -> ${args.out}`);
  const records = [];
  const f = fs.openSync(args.out, "w");
  try {
    for (const item of resumes) {
      const rec = await extractOne(item, callFor(item), meter, show, system);
      records.push(rec);
      fs.writeSync(f, JSON.stringify(rec) + "\n");
    }
  } finally {
    fs.closeSync(f);
  }

  const valid = records.filter((r) => r.ok).length;
  const retried = records.filter((r) => r.attempts > 1).length;
  console.log(`\nValid: ${valid}/${records.length}   retried: ${retried}   calls: ${meter.calls}`);
  console.log(`Tokens: ${num(meter.tokensIn)} in + ${num(meter.tokensOut)} out`);
  console.log(`Total: Rs ${meter.inr.toFixed(4)} ($${meter.usd.toFixed(6)})   per resume: Rs ${meter.per(records.length).toFixed(4)}   `
    + `per 10,000 resumes: Rs ${(meter.per(records.length) * 10_000).toFixed(2)}`);
  return valid === records.length ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
