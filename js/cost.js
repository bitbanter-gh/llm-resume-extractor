// Cost meter: tokens in and out -> rupees, per call and running total.
//
// Prices are USD per 1 million tokens, from the model page (checked 2026-11-23).
// When the API response carries usage.cost (the AI gateway adds it), we trust that number instead.

export const PRICES_USD_PER_M = {
  // model: [input, output]
  "openai/gpt-4o-mini": [0.15, 0.6],
  "gpt-4o-mini": [0.15, 0.6],
};

// 1 USD in rupees. Default checked 2026-11-23 (open.er-api.com: 92.75). Override with env USD_INR.
export const USD_INR = Number(process.env.USD_INR ?? "92.75");

/** Cost of one call in USD. Uses the API's own figure when it gave one. */
export function callCostUsd(model, tokensIn, tokensOut, reportedUsd = null) {
  if (reportedUsd !== null && reportedUsd !== undefined) return Number(reportedUsd);
  const price = PRICES_USD_PER_M[model];
  if (!price) throw new Error(`no price for '${model}'; add it to PRICES_USD_PER_M`);
  const [pIn, pOut] = price;
  return (tokensIn / 1_000_000) * pIn + (tokensOut / 1_000_000) * pOut;
}

export function toInr(usd, rate = null) {
  return usd * (rate === null ? USD_INR : rate);
}

/** Adds up every call, including retries, so the total is what you would be billed. */
export class CostMeter {
  constructor(model, rate = null) {
    this.model = model;
    this.rate = rate === null ? USD_INR : rate;
    this.calls = 0;
    this.tokensIn = 0;
    this.tokensOut = 0;
    this.usd = 0;
  }

  add(tokensIn, tokensOut, reportedUsd = null) {
    const usd = callCostUsd(this.model, tokensIn, tokensOut, reportedUsd);
    this.calls += 1;
    this.tokensIn += tokensIn;
    this.tokensOut += tokensOut;
    this.usd += usd;
    return usd * this.rate; // this call, in rupees
  }

  get inr() {
    return this.usd * this.rate;
  }

  /** Average rupees per item, for "what would 10,000 resumes cost?". */
  per(n) {
    return n ? this.inr / n : 0;
  }
}
