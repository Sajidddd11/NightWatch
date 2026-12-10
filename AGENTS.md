# ByteCity Hackathon – Mission 01 (Online Preliminary) Agent Rules

Context: 4-hour contest (10 Dec 2026, 6:00 PM–10:00 PM BST). Build an HTTP API from a problem statement, deploy it to a public HTTPS URL, submit before 10:00 PM. An automated grader runs public + hidden tests (correctness, edge cases, error handling, response time). Code may be reviewed for originality; organisers may request a walkthrough.

## Hard constraints (never violate)
1. `GET /health` must return HTTP 200 on the public HTTPS base URL.
2. Field names, status codes, JSON shapes must match the spec EXACTLY – no renames, no extra "helpful" behaviour.
3. No localhost / expiring tunnels (ngrok free, trycloudflare, etc.). Use a stable host.
4. The deployment must remain online and UNCHANGED after the deadline until 14 Dec 10:00 PM. Do not redeploy after submitting.
5. Repo must have regular, meaningful commits (made after 6:00 PM); commit early and often. Submit the exact commit hash that is deployed.
6. README must include: setup instructions, tech stack, AI models / coding assistants used (be honest and specific).
7. Never commit secrets (.env, keys, tokens). Provide `.env.example` only.
8. Code must be original and understandable by the team (walkthrough possible) – keep it simple, commented where non-obvious.

## Workflow
1. Read the full problem statement first; extract endpoints, rules, error formats, time limits into `SPEC_CHECKLIST.md`.
2. Use skills: `hackathon-api-contract`, `api-edge-case-testing`, `api-security-hardening`, `hackathon-deploy-submit`.
3. Implement → run public test cases locally → add edge-case tests → deploy early (within first 90 min) → keep iterating with commits.
4. Prefer a boring, fast stack (stateless, in-memory or SQLite) with no cold-start (avoid free tiers that sleep).
5. Final 20 minutes: freeze features, verify deployed URL, fill README, submit form. Stop redeploying after submission.
