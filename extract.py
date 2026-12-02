"""Resume to JSON extractor with a cost meter.

    python3 extract.py samples/resumes.json --dry-run      # no network, fake model, proves the pipeline
    python3 extract.py samples/resumes.json                # prints the plan and a cost estimate, calls nothing
    python3 extract.py samples/resumes.json --yes          # real calls (needs AI_GATEWAY_API_KEY)
    python3 extract.py samples/test13.json --yes --prompt v2   # the fixed prompt from the video

Input: a JSON file with a list of {"id": ..., "text": ...}, or a folder of .txt files (id = file name).
Output: one JSON line per resume in --out (default results.jsonl).
"""
import argparse
import json
import os
import sys
from pathlib import Path

import llm
from cost import CostMeter, call_cost_usd, to_inr, USD_INR
from schema import parse_json, validate

EST_OUT_TOKENS = 80  # a filled record is about 60-90 tokens


def load_resumes(path):
    p = Path(path)
    if p.is_dir():
        return [{"id": f.stem, "text": f.read_text(encoding="utf-8")} for f in sorted(p.glob("*.txt"))]
    items = json.loads(p.read_text(encoding="utf-8"))
    if isinstance(items, dict):  # allow {"resumes": [...]}
        items = items.get("resumes") or items.get("items") or []
    out = []
    for i, it in enumerate(items):
        text = it.get("text") or it.get("resume") or ""
        if text.strip():
            out.append({"id": str(it.get("id", i)), "text": text, **{k: v for k, v in it.items() if k not in ("id", "text")}})
    return out


def check_reply(reply, resume_text):
    """Return (data, problem). Order matters: a cut-off or refused reply is never parsed."""
    if reply["refusal"]:
        return None, "model refused: " + reply["refusal"]
    if reply["finish_reason"] != "stop":
        return None, f"finish_reason is {reply['finish_reason']!r}, reply was cut off"
    data, problem = parse_json(reply["content"])
    if problem:
        return None, problem
    problems = validate(data, resume_text)
    return (data, None) if not problems else (None, "; ".join(problems))


def extract_one(item, call, meter, show, system=None):
    """At most two calls: the first, and one retry that tells the model what was wrong."""
    messages = llm.build_messages(item["text"], system)
    rec = {"id": item["id"], "ok": False, "data": None, "attempts": 0, "tokens_in": 0, "tokens_out": 0, "cost_inr": 0.0, "error": None}
    for attempt in (1, 2):
        reply = call(messages, attempt)
        rupees = meter.add(reply["tokens_in"], reply["tokens_out"], reply["cost_usd"])
        rec["attempts"] = attempt
        rec["tokens_in"] += reply["tokens_in"]
        rec["tokens_out"] += reply["tokens_out"]
        rec["cost_inr"] += rupees
        data, problem = check_reply(reply, item["text"])
        show(item["id"], attempt, reply, rupees, problem)
        if not problem:
            rec.update(ok=True, data=data, error=None)
            break
        rec["error"] = problem
        messages = messages + [
            {"role": "assistant", "content": reply["content"]},
            {"role": "user", "content": f"That reply was invalid: {problem}. Reply again with the complete JSON object only."},
        ]
    rec["cost_inr"] = round(rec["cost_inr"], 6)
    return rec


def make_printer(meter):
    tty = sys.stderr.isatty()

    def progress(n_chars):
        if tty:
            print(f"\r    streaming... {n_chars} chars", end="", file=sys.stderr, flush=True)

    def show(rid, attempt, reply, rupees, problem):
        if tty:
            print("\r" + " " * 40 + "\r", end="", file=sys.stderr)
        tag = "ok" if not problem else "INVALID"
        retry = " (retry)" if attempt == 2 else ""
        print(f"  {rid:<8}{retry:<8} in {reply['tokens_in']:>4}  out {reply['tokens_out']:>3}  "
              f"Rs {rupees:.4f}   running Rs {meter.inr:.4f}   {tag}")
        if problem:
            print(f"            -> {problem}")

    return progress, show


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("source", help="JSON list of {id, text} or a folder of .txt resumes")
    ap.add_argument("--out", default="results.jsonl")
    ap.add_argument("--limit", type=int, default=0, help="only the first N resumes")
    ap.add_argument("--model", default=llm.MODEL)
    ap.add_argument("--prompt", choices=["v1", "v2"], default="v1", help="v2 adds the four fix rules")
    ap.add_argument("--dry-run", action="store_true", help="fake model, no network calls")
    ap.add_argument("--yes", action="store_true", help="really call the API (costs money)")
    args = ap.parse_args(argv)

    system = llm.SYSTEM_V2 if args.prompt == "v2" else llm.SYSTEM
    resumes = load_resumes(args.source)
    if args.limit:
        resumes = resumes[: args.limit]
    if not resumes:
        sys.exit(f"no resumes found in {args.source}")

    if not args.dry_run and not args.yes:  # plan + estimate only
        tin = sum(sum(llm.count_tokens(m["content"]) + 4 for m in llm.build_messages(r["text"], system)) + 3 for r in resumes)
        usd = call_cost_usd(args.model, tin, EST_OUT_TOKENS * len(resumes))
        print(f"Plan: {len(resumes)} resumes -> {args.model} at {llm.BASE_URL}")
        print(f"Estimate: ~{tin:,} input + ~{EST_OUT_TOKENS * len(resumes):,} output tokens = "
              f"${usd:.5f} = Rs {to_inr(usd):.4f} (at Rs {USD_INR}/USD), more if retries happen.")
        print("Nothing was sent. Add --yes to run it, or --dry-run to test offline.")
        return 0
    if args.yes and not args.dry_run and "AI_GATEWAY_API_KEY" not in os.environ:
        sys.exit("AI_GATEWAY_API_KEY is not set.")

    meter = CostMeter(args.model)
    progress, show = make_printer(meter)
    if args.dry_run:
        # The second resume gets a cut-off first reply, so a dry run also shows the retry path.
        bad = {resumes[1]["id"]} if len(resumes) > 1 else set()
        def call_for(item):
            return lambda msgs, attempt: llm.fake_stream_chat(
                msgs, args.model, progress, bad_first=(attempt == 1 and item["id"] in bad))
    else:
        def call_for(item):
            return lambda msgs, attempt: llm.stream_chat(msgs, args.model, progress)

    mode = "DRY RUN (fake model, no network)" if args.dry_run else f"LIVE {args.model}"
    print(f"{mode}: {len(resumes)} resumes -> {args.out}")
    records = []
    with open(args.out, "w", encoding="utf-8") as f:
        for item in resumes:
            rec = extract_one(item, call_for(item), meter, show, system)
            records.append(rec)
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    valid = sum(r["ok"] for r in records)
    retried = sum(r["attempts"] > 1 for r in records)
    print(f"\nValid: {valid}/{len(records)}   retried: {retried}   calls: {meter.calls}")
    print(f"Tokens: {meter.tokens_in:,} in + {meter.tokens_out:,} out")
    print(f"Total: Rs {meter.inr:.4f} (${meter.usd:.6f})   per resume: Rs {meter.per(len(records)):.4f}   "
          f"per 10,000 resumes: Rs {meter.per(len(records)) * 10_000:.2f}")
    return 0 if valid == len(records) else 1


if __name__ == "__main__":
    sys.exit(main())
