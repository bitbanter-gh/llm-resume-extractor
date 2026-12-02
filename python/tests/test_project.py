"""Run from the repo root:  python3 -m unittest discover -s tests -v"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from cost import CostMeter, call_cost_usd, to_inr  # noqa: E402
from extract import check_reply  # noqa: E402
from schema import SCHEMA, FIELDS, validate  # noqa: E402

RESUME = "Priya Nair\npriya.nair@example.com\n6 years of experience"
GOOD = {"name": "Priya Nair", "email": "priya.nair@example.com", "years_experience": 6,
        "skills": ["Python"], "current_title": None}


class TestSchema(unittest.TestCase):
    def test_strict_shape(self):
        self.assertEqual(SCHEMA["required"], FIELDS)
        self.assertFalse(SCHEMA["additionalProperties"])
        for f in FIELDS:
            self.assertIn("null", SCHEMA["properties"][f]["type"])


class TestValidate(unittest.TestCase):
    def test_good_record(self):
        self.assertEqual(validate(GOOD, RESUME), [])

    def test_all_null_is_valid(self):
        self.assertEqual(validate({f: None for f in FIELDS}, RESUME), [])

    def test_missing_and_extra_fields(self):
        bad = dict(GOOD)
        del bad["email"]
        bad["phone"] = "123"
        p = " ".join(validate(bad, RESUME))
        self.assertIn("missing fields: email", p)
        self.assertIn("unexpected fields: phone", p)

    def test_made_up_email(self):
        p = validate(dict(GOOD, email="priya@gmail.com"), RESUME)
        self.assertTrue(any("not in the resume" in x for x in p))

    def test_spelled_out_email_is_grounded(self):
        text = "vikram mehta, 6+ yrs. mail me vikram_mehta52 at gmail dot com . open to relocate"
        rec = dict(GOOD, name="Vikram Mehta", email="vikram_mehta52@gmail.com")
        self.assertEqual(validate(rec, text), [])

    def test_bad_types(self):
        self.assertTrue(validate(dict(GOOD, years_experience="6"), RESUME))
        self.assertTrue(validate(dict(GOOD, years_experience=True), RESUME))
        self.assertTrue(validate(dict(GOOD, years_experience=99), RESUME))
        self.assertTrue(validate(dict(GOOD, skills="Python, Go"), RESUME))
        self.assertTrue(validate(dict(GOOD, name=""), RESUME))


class TestCheckReply(unittest.TestCase):
    def reply(self, content, finish="stop", refusal=None):
        return {"content": content, "finish_reason": finish, "refusal": refusal}

    def test_ok(self):
        import json
        data, problem = check_reply(self.reply(json.dumps(GOOD)), RESUME)
        self.assertIsNone(problem)
        self.assertEqual(data["name"], "Priya Nair")

    def test_cut_off_is_not_parsed(self):
        # Valid-looking JSON, but the model stopped on max_tokens: reject before parsing.
        import json
        _, problem = check_reply(self.reply(json.dumps(GOOD), finish="length"), RESUME)
        self.assertIn("cut off", problem)

    def test_refusal(self):
        _, problem = check_reply(self.reply("", refusal="I can't help with that."), RESUME)
        self.assertIn("refused", problem)

    def test_broken_json(self):
        _, problem = check_reply(self.reply('{"name": "Priya'), RESUME)
        self.assertIn("not valid JSON", problem)


class TestScore(unittest.TestCase):
    def test_field_accuracy(self):
        from score import score
        items = [{"id": "a", "gold": GOOD}, {"id": "b", "expected": dict(GOOD, email=None)}]
        recs = [{"id": "a", "ok": True, "data": dict(GOOD, name="priya  NAIR", skills=["python"]), "cost_inr": 0.01},
                {"id": "b", "ok": True, "data": GOOD, "cost_inr": 0.02}]
        s = score(items, recs)
        self.assertEqual(s["valid_pct"], 100.0)
        self.assertEqual(s["field_accuracy_pct"]["name"], 100.0)
        self.assertEqual(s["field_accuracy_pct"]["email"], 50.0)  # b expected null, got an email
        self.assertAlmostEqual(s["total_inr"], 0.03)


class TestCost(unittest.TestCase):
    def test_price_table(self):
        # 1M in at $0.15 + 1M out at $0.60
        self.assertAlmostEqual(call_cost_usd("openai/gpt-4o-mini", 1_000_000, 1_000_000), 0.75)
        self.assertAlmostEqual(call_cost_usd("openai/gpt-4o-mini", 400, 70), 0.000102)

    def test_reported_cost_wins(self):
        self.assertEqual(call_cost_usd("openai/gpt-4o-mini", 400, 70, reported_usd=0.0002), 0.0002)

    def test_unknown_model(self):
        with self.assertRaises(KeyError):
            call_cost_usd("some/model", 10, 10)

    def test_rupees(self):
        self.assertAlmostEqual(to_inr(1.0, rate=92.75), 92.75)

    def test_meter_running_total(self):
        m = CostMeter("openai/gpt-4o-mini", rate=100.0)
        first = m.add(400, 70)
        m.add(500, 80)  # a retry is billed too
        self.assertAlmostEqual(first, 0.0102)
        self.assertEqual((m.calls, m.tokens_in, m.tokens_out), (2, 900, 150))
        self.assertAlmostEqual(m.usd, 0.000102 + 0.000123)
        self.assertAlmostEqual(m.per(2), m.inr / 2)


if __name__ == "__main__":
    unittest.main()
