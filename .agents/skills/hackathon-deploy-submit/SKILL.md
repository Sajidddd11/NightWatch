---
name: hackathon-deploy-submit
description: Deploy the hackathon API to a stable public HTTPS URL, verify it, write the README, manage commits, and complete the submission checklist before the 10:00 PM BST deadline. Use when deploying, preparing README/commits, or doing the final submission.
---

# Deploy & Submit Checklist

## Hosting rules
- Public HTTPS base URL; **no localhost, no expiring tunnels**.
- Must stay online and **unchanged** until 14 Dec 2026 10:00 PM BST. Choose a host that doesn't sleep / expire (avoid free tiers that cold-start or auto-delete). Good options: Render (paid/always-on), Railway, Fly.io, Cloud Run (min-instances=1), a VPS with Caddy/nginx + Let's Encrypt, Netlify/Cloudflare for serverless-suitable APIs.
- Deploy a skeleton with `/health` in the **first hour**, then iterate.
- Bind to `0.0.0.0` and read `PORT` from env.

## Verify (run against the public URL, not localhost)
```
curl -i https://<base>/health          # expect HTTP 200
curl -i https://<base>/nonexistent     # expect clean JSON 404
```
Run the public test cases against the deployed URL; check latency (`curl -w "%{time_total}"`).

## Git
- Repo created after 6:00 PM; commit regularly with meaningful messages (small commits, not one dump).
- Record commit hash: `git rev-parse HEAD` – must equal the deployed version.
- Push; make repo public (or share after the deadline).

## README must contain
1. Project overview + live URL
2. Setup/run instructions (install, env vars, start, test)
3. Tech stack (language, framework, DB, host)
4. **AI models / coding assistants used** (e.g. Antigravity with Claude Sonnet 5.5) – accurate
5. Brief design notes / assumptions on spec ambiguities

## Final 20 minutes
1. Feature freeze; full test suite green.
2. Confirm deployed commit == pushed HEAD.
3. Submit Google Form: Team ID, base URL, repo link, commit hash. Aim to submit ≥15 min early.
4. After submission: **do not redeploy or change the deployment** (score → zero). Keep service running.
