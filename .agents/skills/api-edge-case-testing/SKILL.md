---
name: api-edge-case-testing
description: Systematically enumerate and test edge cases and error handling for a REST/JSON API (hidden grader tests). Use after implementing endpoints or when asked to harden correctness, validation, or error responses.
---

# API Edge-Case Testing

Hidden tests check edge cases and error handling. For EVERY endpoint, test the following and make behaviour match the spec (or the spec's closest analogue).

## Input checklist
- Missing body / empty body / `{}` / `null` / array instead of object / invalid JSON / wrong Content-Type.
- Missing required field, null field, wrong type (string vs number vs bool vs array), extra unknown fields.
- Numbers: 0, negative, -0, decimals, huge (2^53+), NaN-like strings, exponent form, leading zeros.
- Strings: empty, whitespace-only, very long (100k), unicode / emoji / RTL, newline, leading/trailing spaces, case differences.
- Boundaries: min, min-1, max, max+1; empty list, single item, very large list, duplicates, unsorted input.
- Dates/times: invalid dates, leap day, timezone offsets, DST, epoch, ISO variants.
- Query/path params: missing, repeated, URL-encoded, non-numeric IDs, huge IDs, trailing slash.
- Idempotency / state: repeat the same request twice, delete then get, update nonexistent, concurrent requests (race conditions), ordering.
- Floating-point: use decimal/integer cents where money is involved; round per spec.

## Protocol checklist
- Unknown route 404 JSON, wrong method 405, unsupported media 415 (or 400), payload too large 413.
- Server never returns 500 for client mistakes; wrap handlers in a global error handler returning the spec's error shape.
- Correct status for each error class (400 vs 422 vs 404 vs 409) per spec.
- Case-insensitive headers, HEAD/OPTIONS don't crash.

## Method
1. Build a table: endpoint × case → expected status/body (from spec).
2. Write automated tests (pytest/jest/etc.) + a quick fuzz loop (random types/values) asserting "no 5xx, always valid JSON".
3. Load-test lightly (e.g. `hey`/`ab`/`autocannon`, 200 concurrent) to check latency and no crashes.
4. Re-run the full suite before each commit that touches logic.
