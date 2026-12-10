# Night Watch – real-time fraud rule engine (ByteCity Hackathon, Mission 01)

HTTP service for the Byte City Bank "Night Watch" problem: `GET /health` and `POST /decide`.
It keeps per-night state (balances, holds, freezes, history), puts events back in order,
reads English fraud rules, and answers every event synchronously.

**Live URL:** https://hackathon-nightwatch-77olja-21f27c-187-53-141-244.sslip.io

## Tech stack
- Node.js 22, plain ES modules, **no runtime dependencies** (`node:http` only)
- In-memory state per `session_id` (a night is small; no database)
- Docker image (`node:22-alpine`), deployed with Dokploy
- Tests: built-in `node:test`

## Run locally
```bash
npm start                 # listens on $PORT (default 3000)
npm test                  # unit + Night 0 replay + compiler tests (offline)
node tests/http_smoke.mjs # optional: starts the real HTTP server and replays Night 0 over HTTP
```
Environment (see `.env.example`): `PORT`, and optionally `OPENAI_API_KEY` / `OPENAI_MODEL` (default `gpt-4.1-mini`).

## Docker
```bash
docker build -t night-watch . && docker run -p 3000:3000 night-watch
```
Run **one** instance only: sessions live in process memory.

## How it works
| File | Job |
|---|---|
| `src/server.js` | HTTP routes, body limit, JSON 404/405 |
| `src/validate.js` | request schema → `MISSING_FIELD` / `INVALID_FIELD` / `UNKNOWN_TYPE` |
| `src/sessions.js` | per-night store; seq ordering, buffering, gap timeout, duplicates, `STALE_SEQ`, `PAYLOAD_MISMATCH`, `UNKNOWN_*` |
| `src/engine.js` | decision pipeline (frozen → funds → rules → hold capacity → freeze → apply), ledger, holds, analyst verdicts |
| `src/features.js` | the keyword table's `f.*` features as data + one generic evaluator |
| `src/facts.js` | `event.*`, built-in facts, feature lookup |
| `src/evaluate.js` | rule conditions with strict operators (missing/type-mismatch → false) |
| `src/compiler/` | English rule text → rule AST (`llm.js` OpenAI compiler with full verbatim keyword table + outcome cross-check, `parser.js` / `atoms.js` / `text.js` deterministic parser fallback) |

Key behaviours
- A night is processed strictly in `seq` order. Early events are held until their turn; a seq that never arrives is given up after `gap_timeout_ms`, a late copy gets `409 STALE_SEQ`.
- One event of a night runs at a time, so concurrent withdrawals can never overdraw an account.
- Duplicates (same seq, same payload ignoring `received_at`) get the stored response; a different payload gets `409 PAYLOAD_MISMATCH`.
- Rule compilation uses a hybrid pipeline with in-flight deduplication and per-text caching: when `OPENAI_API_KEY` is configured, rules compile via OpenAI (using the full verbatim keyword table in a cached system prompt, deterministic outcome verification, and a dynamic timeout budget that guarantees responses stay inside the 8s limit), falling back automatically to the built-in deterministic parser on any timeout or error. Without an API key, it runs purely on the deterministic parser.

Assumptions where the statement is silent (see `SPEC_CHECKLIST.md`)
- Several matched rules: most severe decision wins (DECLINE > HOLD > APPROVE); `reason_codes` are the distinct non-`NONE` reasons of the matched rules in evaluation order.
- Duplicate detection ignores `received_at`.

## AI models / coding assistants used
- **Antigravity** coding agent (Claude Sonnet 5.5, Claude Opus 5.5, and Gemini models) was used for planning, implementation, auditing, and writing tests under the team's direction.
- At runtime, rule compilation uses the OpenAI Chat Completions API (`OPENAI_MODEL`, default `gpt-4.1-mini`) when `OPENAI_API_KEY` is set, with a hand-written deterministic parser as instant fallback.
