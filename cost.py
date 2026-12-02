"""Cost meter: tokens in and out -> rupees, per call and running total.

Prices are USD per 1 million tokens, from the model page (checked 2026-11-23).
When the API response carries usage.cost (the AI gateway adds it), we trust that number instead.
"""
import os

PRICES_USD_PER_M = {
    # model: (input, output)
    "openai/gpt-4o-mini": (0.15, 0.60),
    "gpt-4o-mini": (0.15, 0.60),
}

# 1 USD in rupees. Default checked 2026-11-23 (open.er-api.com: 92.75). Override with env USD_INR.
USD_INR = float(os.environ.get("USD_INR", "92.75"))


def call_cost_usd(model, tokens_in, tokens_out, reported_usd=None):
    """Cost of one call in USD. Uses the API's own figure when it gave one."""
    if reported_usd is not None:
        return float(reported_usd)
    if model not in PRICES_USD_PER_M:
        raise KeyError(f"no price for {model!r}; add it to PRICES_USD_PER_M")
    p_in, p_out = PRICES_USD_PER_M[model]
    return tokens_in / 1_000_000 * p_in + tokens_out / 1_000_000 * p_out


def to_inr(usd, rate=None):
    return usd * (USD_INR if rate is None else rate)


class CostMeter:
    """Adds up every call, including retries, so the total is what you would be billed."""

    def __init__(self, model, rate=None):
        self.model = model
        self.rate = USD_INR if rate is None else rate
        self.calls = 0
        self.tokens_in = 0
        self.tokens_out = 0
        self.usd = 0.0

    def add(self, tokens_in, tokens_out, reported_usd=None):
        usd = call_cost_usd(self.model, tokens_in, tokens_out, reported_usd)
        self.calls += 1
        self.tokens_in += tokens_in
        self.tokens_out += tokens_out
        self.usd += usd
        return usd * self.rate  # this call, in rupees

    @property
    def inr(self):
        return self.usd * self.rate

    def per(self, n):
        """Average rupees per item, for 'what would 10,000 resumes cost?'."""
        return self.inr / n if n else 0.0
