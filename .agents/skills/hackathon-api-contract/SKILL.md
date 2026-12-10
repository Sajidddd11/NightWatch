---
name: hackathon-api-contract
description: Turn an API problem statement into an exact contract checklist and implement it with strict spec fidelity (field names, status codes, error bodies, time limits). Use at the start of the hackathon API task and whenever implementing or changing an endpoint.
---

# Hackathon API Contract Fidelity

The grader only sees HTTP. Every mismatch in a field name or status code fails tests.

## Steps
1. Create `SPEC_CHECKLIST.md` listing, per endpoint: method, path, request schema (types, required/optional, ranges), success status + body, every error status + body, business rules, time limit.
2. Copy field names verbatim (case, underscores). Never rename, pluralize, or "improve".
3. Ambiguities: choose the most literal reading of the spec; note the decision in the checklist.
4. Response rules:
   - Always `Content-Type: application/json` (unless spec says otherwise).
   - Numeric types stay numeric (don't stringify); keep spec's rounding/precision exactly.
   - Don't leak extra fields unless spec allows them.
   - Unknown route → JSON 404; wrong method → 405; malformed JSON → 400 (or per spec). Never return HTML stack traces.
5. Validation order matters: follow the spec's order (e.g. 400 malformed → 422/400 validation → 404 not found → 409 conflict). If unspecified: syntax → schema → semantic → existence → state conflict.
6. Performance: respond fast; no blocking I/O in hot paths; avoid per-request heavy init; keep p95 well under the time limit.
7. Write a test per public example in the problem statement before coding the logic; keep them in `tests/`.
8. Always provide `GET /health` → 200 `{"status":"ok"}` (unless spec defines a body).
