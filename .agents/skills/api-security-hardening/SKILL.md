---
name: api-security-hardening
description: Security checklist for a public hackathon HTTP API (input validation, injection, DoS, secrets, headers, dependency hygiene). Use when writing handlers, handling input, configuring the server, or before committing/deploying.
---

# API Security Hardening (public endpoint, graded by bots)

Goal: stay correct and up under hostile/odd input without breaking the spec.

## Must do
- **Validate all input** with a schema library (zod / pydantic / joi / ajv); reject unknown types; enforce length/size/range limits.
- **Body size limit** (e.g. 1 MB) and request timeout; cap array sizes and recursion depth to avoid CPU/memory DoS.
- **No injection**: parameterized queries / ORM only; never build SQL/shell/regex from input; never `eval`/`exec`/`pickle` user data; escape regex input; no path traversal (`..`) in any file access.
- **Secrets**: env vars only, `.env` in `.gitignore`, ship `.env.example`; scan with `gitleaks detect` (or `git grep -nE "(api[_-]?key|secret|token)"`) before every push. If one leaks, rotate it.
- **Errors**: global handler, no stack traces/internal paths in responses; log server-side only.
- **Headers**: disable `X-Powered-By`; use helmet (Node) / secure headers; CORS only as spec needs (permissive is OK for a pure grader API, but don't allow credentials).
- **Safe regex / algorithms**: avoid ReDoS and O(n²) on large inputs.
- **Dependencies**: minimal; pin versions; run `npm audit` / `pip-audit` / `govulncheck`; no suspicious packages.
- **HTTPS** end-to-end via host; redirect HTTP→HTTPS only if it doesn't break the grader (grader uses HTTPS).
- **Rate limiting**: do NOT rate-limit aggressively – the grader sends bursts from one IP. If used, set very high limits.
- **Auth**: implement only what the spec demands; compare secrets in constant time; never log tokens.

## Don't
- Don't add auth, captcha, IP blocks, or extra validation that changes spec-mandated behaviour.
- Don't expose debug/admin endpoints, directory listings, or `.git` over HTTP.
- Don't run as root in Docker; use a slim base image.

## Pre-deploy security pass
1. `git status` – no secrets/`.env`/large artifacts staged.
2. Dependency audit clean of critical issues.
3. Fuzz with malformed JSON/huge payloads → no crash, no 5xx.
4. Confirm debug mode off (`NODE_ENV=production`, `DEBUG=False`).
