"""Score a results.jsonl against the expected answers in the input file.

    python3 score.py samples/resumes.json results.jsonl

Each input item may carry "expected" (or "gold"): {name, email, years_experience, skills, current_title}.
Prints % valid, accuracy per field (null counts as an answer: expected null + got null = right),
and the total rupees from the run. Free: it reads files only.
"""
import json
import sys

from extract import load_resumes
from schema import FIELDS


def norm(s):
    return " ".join(str(s).lower().split())


def field_right(field, got, want):
    if want is None or got is None:
        return got is None and want is None
    if field == "years_experience":
        return isinstance(got, (int, float)) and abs(float(got) - float(want)) <= 0.5
    if field == "skills":
        return {norm(x) for x in got} == {norm(x) for x in want}
    return norm(got) == norm(want)


def score(items, records):
    gold = {str(it["id"]): it.get("expected", it.get("gold")) for it in items
            if it.get("expected", it.get("gold")) is not None}
    recs = {r["id"]: r for r in records}
    right = {f: 0 for f in FIELDS}
    n_gold = 0
    for rid, want in gold.items():
        r = recs.get(rid)
        if r is None:
            continue
        n_gold += 1
        got = r["data"] or {}
        for f in FIELDS:
            right[f] += field_right(f, got.get(f), want.get(f)) if r["ok"] else 0
    return {
        "resumes": len(records),
        "valid_pct": 100 * sum(r["ok"] for r in records) / len(records) if records else 0.0,
        "scored": n_gold,
        "field_accuracy_pct": {f: 100 * right[f] / n_gold if n_gold else 0.0 for f in FIELDS},
        "total_inr": sum(r["cost_inr"] for r in records),
    }


def main(argv):
    items = load_resumes(argv[0])  # same loader as extract.py: list, {"resumes": [...]}, or folder
    records = [json.loads(l) for l in open(argv[1], encoding="utf-8") if l.strip()]
    s = score(items, records)
    print(f"Valid: {s['valid_pct']:.1f}% of {s['resumes']}   scored against expected: {s['scored']}")
    for f, pct in s["field_accuracy_pct"].items():
        print(f"  {f:<17} {pct:5.1f}%")
    print(f"Total cost: Rs {s['total_inr']:.4f}")


if __name__ == "__main__":
    main(sys.argv[1:])
