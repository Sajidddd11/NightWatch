# SPEC_CHECKLIST – Night Watch (Mission 01)

Source: `Night_Watch_Problem_Statement.md` (PS), `Night_Watch_Rule_Language.md` (RL), `Night_Watch_Night_0.json` (N0).
Rule of thumb: copy names verbatim, no extras. Grader compares field by field.

## 1. Endpoints
| Method | Path | Success | Notes |
|---|---|---|---|
| GET | `/health` | 200 `{"status":"ok"}` | grader waits ≤90 s before first night |
| POST | `/decide` | 200 + response body (§3) | every event type; per-request timeout 8 s (includes held-back events + rule compile) |

Other: unknown route → JSON 404, wrong method → JSON 405, never HTML, never 5xx for client mistakes.

## 2. Request
Envelope (ALL required): `session_id` str, `seq` int ≥1, `type` str, `ts` and `received_at` = `YYYY-MM-DDTHH:MM:SS+06:00` (whole seconds). `received_at` is NEVER used by any rule/pipeline step. Unknown extra fields: ignore.

| type | extra required fields |
|---|---|
| SESSION_START | `config`{night_start, night_end, hold_capacity_per_hour int, gap_timeout_ms int, accounts[{account_id, customer_id, balance}], rules{ruleset}} |
| SESSION_END | – |
| RULES_UPDATE | `rules` (complete ruleset, replaces previous) |
| LOGIN | customer, device_id, geo, success(bool) |
| DEVICE_CHANGE | customer, old_device_id, new_device_id |
| SIM_SWAP | customer |
| PASSWORD_RESET | customer, device_id, method |
| BENEFICIARY_ADD | customer, beneficiary{account_id, bank, name} |
| TRANSFER (money-out) | customer, account_id, amount, rail(NPSB/BEFTN/RTGS/INTERNAL), device_id, geo, counterparty{account_id, bank, name, first_seen(date\|null, KEY REQUIRED)}, memo(optional/null) |
| MFS_CASHOUT (money-out) | customer, account_id, amount, agent_id, geo, memo(optional) |
| CARD_TXN (money-out) | customer, account_id, amount, card_id, merchant{id, category, country}, entry_mode(ONLINE/POS) |
| BILL_PAY (money-out) | customer, account_id, amount, biller_category |
| SALARY_CREDIT (money-in) | customer, account_id, amount, source |
| REMITTANCE_IN (money-in) | customer, account_id, amount, source_country |
| ANALYST_VERDICT | ref_seq int, verdict(FRAUD/LEGIT) |

Customer block: id, segment(STUDENT/SALARIED/BUSINESS/ELDERLY/EXPAT_FAMILY/GENERAL), age_band(18-25/26-35/36-45/46-59/60+), account_age_days, last_active_days, avg_monthly_out (≥0), home_geo.
`amount` = positive integer (not 1.5, not "100", not true, not 0/negative).

## 3. Response (HTTP 200)
```
{ decision: APPROVE|HOLD|DECLINE|ACK, reason_codes:[...], matched_rules:[ids in eval order],
  actions:[] | [{type:"FREEZE", account_id}], balance_after:int (money events only),
  facts:{...} (events that reached rule engine), explanation:string (every money event) }
```
Non-money event → exactly `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`.
Money-in → APPROVE, `["NONE"]`, no rules, balance_after = new balance.
`facts` = every built-in fact + feature read by ANY enabled rule of live ruleset (all leaves, even after a `stop`, even if short-circuited), value or `null`. No `event.*`, no disabled rules' facts, no unread features.

## 4. Errors (status + `{"error":CODE}` both graded)
| Status | Code | When |
|---|---|---|
| 400 | MALFORMED_JSON | body not JSON or not an object |
| 400 | MISSING_FIELD | required field absent OR null (except `memo`, `counterparty.first_seen` null OK) |
| 400 | INVALID_FIELD | wrong type / impossible value (bad amount, unknown rail, bad timestamp…) |
| 400 | UNKNOWN_TYPE | type not in list |
| 400 | UNKNOWN_SESSION | no SESSION_START seen for session_id |
| 400 | UNKNOWN_ACCOUNT | money event account_id, or INTERNAL `counterparty.account_id`, not in config.accounts |
| 409 | PAYLOAD_MISMATCH | seq already known, different payload |
| 409 | STALE_SEQ | night already moved past this seq without it (given up) |
| 422 | COMPILATION_FAILED | only SESSION_START / RULES_UPDATE; takes its seq's turn; duplicate gets same 422 |

400s: change no state, not stored, do NOT consume the seq turn. Exactly one problem per invalid test event.

## 5. Ordering / delivery
- seq 1 = SESSION_START (sent alone). Process strictly in seq order per session. Early arrivals are buffered and their HTTP request held.
- Missing seq: wait `gap_timeout_ms` (1500) then give up the slot(s); process buffered events. Late copy (≥4 s later) → 409 STALE_SEQ.
- Duplicate (same seq + same payload) → exact stored response (even if rules changed). Duplicate of still-buffered event → same eventual response.
- Several nights concurrently; bursts ~30 requests; sessions fully isolated.

## 6. Pipeline for a valid new money event (PS §10.2)
1. Money-in → credit, APPROVE `["NONE"]`, no rules.
2. Account frozen → DECLINE `["ACCOUNT_FROZEN"]`, matched `[]`, actions `[]`.
3. available balance < amount → DECLINE `["INSUFFICIENT_FUNDS"]`, matched `[]`.
4. Rule engine (live ruleset).
5. HOLD and this Dhaka-hour's capacity used (count of FINAL holds in that hour of event `ts`) → APPROVE `["HOLD_CAPACITY_EXCEEDED"]`; matched_rules unchanged; does not consume capacity.
6. Final DECLINE and ANY matched DECLINE rule has freeze:true → actions `[{"type":"FREEZE","account_id":…}]`, freeze account permanently. Money-in still credited to frozen.
7. Apply money effect (APPROVE debit, HOLD reserve, DECLINE none; approved INTERNAL credits receiver), set balance_after, store response by seq.

Verdicts (§10.4): HOLD open + FRAUD → release (balance += amount). HOLD open + LEGIT → capture (+ credit receiver if INTERNAL). Otherwise no money effect. FRAUD on a TRANSFER (any prior decision) → payee `counterparty.account_id` becomes `confirmed_fraud` for all later transfers to it (global in session). Hold capacity never returns.

## 7. Rule engine (RL)
- Ruleset: `{version, default{decision,reason}, rules[{id, priority, enabled, text}]}`. Evaluate enabled rules by priority ASC, tie by id code-point ASC. `stop` only when rule MATCHES.
- Condition tree: leaf{fact, op, value} | all | any | not. Empty all=true, empty any=false.
- Ops: eq, neq, gt, gte, lt, lte, in, not_in, contains_any (NFC + lowercase both sides, substring), is_missing. Every op except is_missing → false when fact missing/null/wrong type (incl. neq, not_in). Strict types: boolean ≠ number. Unknown keyword = missing. Empty-string element in contains_any matches any present string.
- Facts: `event.<path>`, built-ins (account.balance, txn.hour, txn.geo_is_home, txn.amount_pct_of_monthly_avg, counterparty.is_new / first_seen_days / confirmed_fraud / mins_since_beneficiary_add), features `f.*` (full table in RL §2, implemented table-driven).
- Feature rules: history = every valid non-duplicate event already processed (any decision; excludes lost/invalid/duplicates/422); same key value as current event or feature missing; window `[t-W, t]` inclusive on `ts`; "minutes since" floor; computed only for events reaching rule engine; sees events from before a RULES_UPDATE.
- Text outcome words: approve/hold/decline; reasons ACCOUNT_TAKEOVER/MULE_ACTIVITY/SOCIAL_ENGINEERING_SCAM/CARD_TESTING/DORMANT_REACTIVATION/NONE; "freeze the account"; "don't check any further rules"=stop true, "keep checking the rest"=stop false.
- Failed SESSION_START compile → night exists, no rules, engine events get ruleset default. Failed RULES_UPDATE → previous ruleset stays.

## 8. Ambiguity decisions (most literal reading; revisit only with evidence)
| # | Ambiguity | Decision |
|---|---|---|
| A1 | How multiple matched rules combine into final decision/reasons (spec silent) | decision = most severe matched (DECLINE > HOLD > APPROVE); `reason_codes` = distinct reasons of matched rules in evaluation order, `NONE` dropped; nothing matched → `[default.reason]`. Isolated in one function. |
| A2 | Duplicate payload comparison | deep-equal ignoring `received_at` |
| A3 | Gap timeout | one timer per blocked session; on expiry give up ALL missing seqs below lowest buffered seq |
| A4 | Events after SESSION_END | process normally if valid (no spec text) |
| A5 | `received_at` missing on an event | MISSING_FIELD (envelope says every event has it) |
| A6 | Check order | JSON → type → required/types → session → account → seq conflict (each test has one problem, so order rarely matters) |
| A7 | Participant Guidelines doc | referenced by PS but NOT in repo; nothing technical expected there |
