# Night Watch – real-time fraud rule engine (ByteCity Hackathon, Mission 01)

HTTP service for the Byte City Bank "Night Watch" problem: `GET /health` and `POST /decide`.
It keeps per-night state (balances, holds, freezes, history), puts events back in order,
reads English fraud rules, and answers every event synchronously.

**Live URL:** _(fill in after deploy)_  **Commit:** _(fill in `git rev-parse HEAD`)_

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
| `src/compiler/` | English rule text → rule AST (`text.js` masking, `parser.js` structure/outcome, `atoms.js` clause → keyword, `llm.js` optional fallback) |

Key behaviours
- A night is processed strictly in `seq` order. Early events are held until their turn; a seq that never arrives is given up after `gap_timeout_ms`, a late copy gets `409 STALE_SEQ`.
- One event of a night runs at a time, so concurrent withdrawals can never overdraw an account.
- Duplicates (same seq, same payload ignoring `received_at`) get the stored response; a different payload gets `409 PAYLOAD_MISMATCH`.
- Rules are compiled by a deterministic parser built around the "how the desk speaks" conventions. A rule it cannot read falls back to an optional LLM call (only if `OPENAI_API_KEY` is set); if that also fails the rule never matches (the night still works).

Assumptions where the statement is silent (see `SPEC_CHECKLIST.md`)
- Several matched rules: most severe decision wins (DECLINE > HOLD > APPROVE); `reason_codes` are the distinct non-`NONE` reasons of the matched rules in evaluation order.
- Duplicate detection ignores `received_at`.

## AI models / coding assistants used
- **Antigravity** coding agent (Claude Sonnet 5.5) was used to plan, write code and tests, under the team's direction.
- The optional runtime fallback calls an OpenAI chat model (`OPENAI_MODEL`, default `gpt-4.1-mini`) only if an API key is configured; the deployed core does not need it.
