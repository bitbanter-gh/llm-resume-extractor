# Resume to JSON extractor with a cost meter

The final project of the BitBanter course **LLMs from Zero** (Ep 6). It's a small command-line tool, written twice: once in Python and once in JavaScript (Node). Both versions do the same thing with the same flags and print the same output. It reads resumes, asks an LLM for five fields as strict JSON, checks every answer locally and retries once if an answer is bad. It writes one JSON line per resume and prints what each call cost in rupees.

- Notes for this episode: https://bitbanter.in/resources/llm/ep6-project
- `python/`: Python 3.9+, standard library only. `tiktoken` is optional. Without it, token estimates fall back to 4 characters per token.
- `js/`: Node 18.17+, no npm packages. It uses the built-in `fetch` and `node:test`, so there is nothing to install. Token estimates use 4 characters per token.

## Files

Each folder has the same five modules. The video walks through the Python one.

| Python | JavaScript | What it does |
|---|---|---|
| `extract.py` | `extract.js` | The CLI: load resumes, call the model, check, retry once, write JSONL, print the cost meter |
| `llm.py` | `llm.js` | The prompt (v1 and v2), a streaming chat call (`urllib` / `fetch`), and a fake model for `--dry-run` |
| `schema.py` | `schema.js` | The strict JSON schema sent to the model, and the local validator |
| `cost.py` | `cost.js` | Price table, USD to rupees, and `CostMeter` (per call and running total) |
| `score.py` | `score.js` | Compares a results file with the expected answers: % valid, accuracy per field, total rupees |
| `tests/test_project.py` | `tests/project.test.js` | 17 unit tests for the validator, the reply checks, the scorer and the cost math |
| `samples/` | `samples/` | `resumes.json` (three made-up resumes with expected answers) and `test13.json` (the 13 test resumes from the video, including 3 traps: no data, a prompt injection, dates only) |
| `results/` | | Our real runs from the video (v1 and v2 prompt), raw JSONL plus the printed output and scores |

## 1. Try it free first (no key, no network)

```bash
git clone https://github.com/bitbanter-gh/llm-resume-extractor.git
cd llm-resume-extractor
```

Python:

```bash
cd python
python3 -m unittest discover -s tests -v
python3 extract.py samples/resumes.json --dry-run
```

JavaScript:

```bash
cd js
node --test
node extract.js samples/resumes.json --dry-run
```

`--dry-run` swaps the model for a few regular expressions. It cuts off its first reply to resume 2 on purpose, so you also see the retry path. Its accuracy means nothing. It only shows that the pipeline runs.

## 2. Get a key from Vercel AI Gateway

The code talks to any OpenAI-compatible endpoint. By default that's **Vercel AI Gateway**, which gives you one key and one base URL for models from OpenAI, Anthropic, Google and others. You switch models by changing a `provider/model` string, not your code.

1. Sign up or log in at https://vercel.com.
2. Open **AI Gateway** in the dashboard sidebar, then **API Keys**, then **Create key**. Give it a name.
3. Copy the key right away. Vercel shows it only once.
4. Free credits: Vercel gives a monthly free credit once you add a payment method to your team. It starts with your first request. After you buy credits, the free credit stops. Check https://vercel.com/docs/ai-gateway/pricing for current terms.
5. Tokens cost the provider's list price. The gateway adds no markup.

Put the key in your shell (never in the code, never in git):

```bash
# macOS / Linux
export AI_GATEWAY_API_KEY="paste-your-key-here"
```

```powershell
# Windows PowerShell
$env:AI_GATEWAY_API_KEY = "paste-your-key-here"
```

`.env.example` lists every setting. `.env` is in `.gitignore`.

## 3. Plan, then run for real

The commands below are for Python, run inside `python/`. For JavaScript, run them inside `js/` and use `node extract.js` and `node score.js` in place of `python3 extract.py` and `python3 score.py`. The flags are the same.

```bash
# Plan only: request count and a cost estimate. Sends nothing.
python3 extract.py samples/resumes.json

# Real calls (costs a fraction of a rupee for these 3)
python3 extract.py samples/resumes.json --yes --out results.jsonl
python3 score.py samples/resumes.json results.jsonl

# The 13 test resumes, first with the v1 prompt, then with the four fix rules
python3 extract.py samples/test13.json --yes --out v1.jsonl
python3 extract.py samples/test13.json --yes --prompt v2 --out v2.jsonl
python3 score.py samples/test13.json v2.jsonl
```

Input is either a JSON list of `{"id": ..., "text": ...}` (an optional `"expected"` object is used by `score.py`) or a folder of `.txt` files, one resume per file.

## Settings (environment)

| Variable | Default |
|---|---|
| `AI_GATEWAY_API_KEY` | none, needed for `--yes` |
| `LLM_BASE_URL` | `https://ai-gateway.vercel.sh/v1` (any OpenAI-compatible endpoint works) |
| `LLM_MODEL` | `openai/gpt-4o-mini` |
| `USD_INR` | `92.75` (checked 2026-11-23) |

**Changing the model.** Set `LLM_MODEL` to a `provider/model` name copied from the gateway's model list (https://vercel.com/ai-gateway/models). Also add its prices to `PRICES_USD_PER_M` in `cost.py` (or `cost.js`). If the API sends `usage.cost`, the meter uses that. Otherwise it uses the table. `gpt-4o-mini` is marked deprecated on OpenAI's model page, so check that it's still served before you run it.

**Another provider.** Point `LLM_BASE_URL` at it (for example `https://api.openai.com/v1`), use its model name, and put its key in `AI_GATEWAY_API_KEY`. The code only sends it as a Bearer token.

## How one resume is processed

Names below are the Python ones. The JavaScript functions are the camelCase versions (`buildMessages`, `streamChat`, `checkReply`, `extractOne`).

1. `llm.build_messages`: a system message with the field rules and the null rule, and a user message with the resume inside `<resume>` tags.
2. `llm.stream_chat`: POST to `/chat/completions` with `temperature 0`, `max_tokens 400`, `response_format` set to the strict schema, and `stream` with `include_usage`. It reads the server-sent events line by line until `[DONE]`.
3. `extract.check_reply` checks in this order: refusal, then `finish_reason` must be `stop`, then parse the JSON, then `schema.validate`. That last step checks types and grounding: the email must appear in the resume and years must be between 0 and 60.
4. `extract.extract_one`: if a check fails, it sends one retry with the problem stated. Both calls go on the meter. A second failure is saved as `ok: false`.
5. The record goes to the JSONL file, and the CLI prints the call cost and the running total.

## Our results (2026-12-01, gpt-4o-mini via AI Gateway, temperature 0, 13 resumes)

| Prompt | Valid | Calls | ₹ total | ₹ per 10,000 | name | email | years | skills | title |
|---|---|---|---|---|---|---|---|---|---|
| v1 | 13/13 | 13 | 0.0957 | 73.62 | 100% | 100% | 84.6% | 92.3% | 61.5% |
| v2 (+4 rules) | 13/13 | 14 | 0.1278 | 98.31 | 100% | 92.3% | 92.3% | 84.6% | 100% |

All 13 records were valid both times, but only 61.5% of the v1 titles were right. The four v2 rules fixed titles for 34% more cost. They also caused two new skills mistakes. In one v2 resume the grounding check caught a made-up email, and the retry sent `null` back. Raw output is in `python/results/`.

Valid means safe to store. Only `score.py` against known answers tells you whether a record is right.

## Stretch goals

- Run it on your own resume, and add a field (phone, location, education).
- Add a price row and compare two models on `samples/test13.json`: accuracy and ₹ per 10,000.
- Fix the dates resume (`t-dates`, expected 9 years) and the title-in-skills mistakes without breaking anything else.
- When you put your version on GitHub, write your own numbers in the README: resumes, % valid, field accuracy, ₹ per 10,000.

## License

MIT
