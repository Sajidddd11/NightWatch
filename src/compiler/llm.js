// OpenAI rule-text compiler with the complete verbatim Keyword Table (Rule Language §2)
// in a fixed system message so OpenAI Prompt Caching hits automatically on every call after #1.
// Disabled unless OPENAI_API_KEY is set. Output is strictly validated + outcome-checked before use.
import { DECISIONS, REASONS } from '../constants.js';
import { FEATURES } from '../features.js';
import { preprocess } from './text.js';
import { extractOutcome } from './parser.js';

const OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing']);

// Fixed system prompt (> 1024 tokens -> automatic OpenAI prompt caching).
const SYSTEM_PROMPT = `You are a precision compiler for Byte City Bank fraud rules (Night Watch).
Translate ONE spoken English fraud rule into a single JSON object. Output ONLY valid JSON.

OUTPUT SCHEMA:
{
  "when": CONDITION,
  "then": {
    "decision": "APPROVE" | "HOLD" | "DECLINE",
    "reason": "ACCOUNT_TAKEOVER" | "MULE_ACTIVITY" | "SOCIAL_ENGINEERING_SCAM" | "CARD_TESTING" | "DORMANT_REACTIVATION" | "NONE",
    "freeze": boolean
  },
  "stop": boolean
}

CONDITION is one of:
- {"fact": "<keyword>", "op": "<op>", "value": <json>}  (for "is_missing", omit "value" or set null)
- {"all": [CONDITION, ...]}
- {"any": [CONDITION, ...]}
- {"not": CONDITION}

OPERATORS:
- eq, neq: exact same JSON type, case-sensitive strings, no trimming. ("is not equal to" / "is something other than" -> neq)
- gt, gte, lt, lte: integer comparisons. ("X or more"/"at least X" -> gte; "X or less"/"no more than X"/"at most X" -> lte; "more than X" -> gt; "less than X" -> lt)
- in, not_in: JSON array of values ("is one of" -> in; "is none of" -> not_in; even for 1 element, e.g. "is none of these: \\"BD\\"" -> not_in ["BD"])
- contains_any: JSON array of strings ("contains any of these, ignoring case: ..." -> contains_any)
- is_missing: "is missing or null"

EMPTY LISTS / GROUPS:
- "all of an empty list of conditions" -> {"all": []}
- "any one of an empty list of conditions" -> {"any": []}
- "one of an empty list of values" -> op "in", value []
- "none of an empty list of values" -> op "not_in", value []
- "contains any of an empty list" -> op "contains_any", value []

STRICT CONVENTIONS:
1. Outcome words: "approve" -> APPROVE; "hold" -> HOLD; "decline" -> DECLINE.
   Reason: "account takeover" -> ACCOUNT_TAKEOVER; "mule activity" -> MULE_ACTIVITY; "social engineering scam" -> SOCIAL_ENGINEERING_SCAM; "card testing" -> CARD_TESTING; "dormant reactivation" -> DORMANT_REACTIVATION; "no fraud reason" -> NONE.
   freeze: true ONLY if "freeze the account" is said AND decision is DECLINE; otherwise false.
   stop: true for "don't check any further rules" / "do not check any further rules"; false for "keep checking the rest".
2. Exact types & literals:
   - Numbers in digits, copied verbatim (may exceed 32 bits, may be negative).
   - Quoted strings keep EXACT case, spacing, and Unicode/Bangla (including empty string "").
   - Booleans are true/false, NEVER numbers. If the text names a mismatched type ("the number 1", "the string \\"7000\\""), use that exact JSON type (1 or "7000").
   - Published enums (plain words map to exact enum string):
     * event.rail: NPSB, BEFTN, RTGS, INTERNAL
     * event.customer.segment: STUDENT, SALARIED, BUSINESS, ELDERLY, EXPAT_FAMILY, GENERAL
     * event.customer.age_band: 18-25, 26-35, 36-45, 46-59, 60+ ("aged 60 or more" -> "60+")
     * event.entry_mode: ONLINE, POS
     * event.verdict: FRAUD, LEGIT
     * event.type: LOGIN, DEVICE_CHANGE, SIM_SWAP, PASSWORD_RESET, BENEFICIARY_ADD, TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY, SALARY_CREDIT, REMITTANCE_IN, ANALYST_VERDICT
3. Grouping & negation (CRITICAL for missing facts):
   - Whenever the text literally says "it is not the case that X", ALWAYS emit {"not": <X>} — NEVER simplify or push the negation inside X (e.g. "it is not the case that the transaction was made from the customer's home city" MUST be {"not": {"fact": "txn.geo_is_home", "op": "eq", "value": true}}, NOT {"fact": "txn.geo_is_home", "op": "eq", "value": false}).
   - Conversely, when a boolean clause is negated WITHOUT the phrase "it is not the case that" (e.g. "the transaction was not made from the customer's home city", "the payee is not new", "the payee has not been confirmed as a fraudster"), emit {"fact": "<keyword>", "op": "eq", "value": false} — NEVER wrap it in {"not": ...}.
   - Preserve exact nesting of all/any/not.
4. "it's a transfer to a payee they have never paid before" compiles to ONLY {"fact":"counterparty.is_new","op":"eq","value":true} (do NOT add an extra event.type=="TRANSFER" leaf unless the rule separately states an event-type condition).
5. Enforce the text literally even if it looks strange (e.g. type mismatch, empty list, unknown fact). NEVER simplify, optimize away, or drop any condition branch or fact leaf—even when combined with an empty {"all":[]} or {"any":[]}—because every referenced fact is graded.
6. UNKNOWN / UNDEFINED FACTS: Every feature row in the table below has an EXACT (agg, event types, key, window N, include-current) tuple. NEVER pick a feature whose window N does not appear in the text, and NEVER substitute "same customer" for "same account" (or vice versa). If NO row matches ALL 5 properties verbatim (e.g. a risk score, 5m outgoing count, 40m failed logins, or 60m MFS cash-outs of the same ACCOUNT), emit a non-table name like "unknown.<slug>" with the exact op and value so the engine treats it as missing.

=== KEYWORD TABLE ===

EVENT FIELDS (event.<path>):
- event.type: event type enum above
- event.amount: amount in whole Taka (money events)
- event.account_id: customer's own account at the bank (money events)
- event.customer.id: customer id
- event.customer.segment: STUDENT | SALARIED | BUSINESS | ELDERLY | EXPAT_FAMILY | GENERAL
- event.customer.age_band: 18-25 | 26-35 | 36-45 | 46-59 | 60+
- event.customer.account_age_days: days since account was opened
- event.customer.last_active_days: days since customer was last active before tonight
- event.customer.avg_monthly_out: customer's average monthly outgoing amount in Taka
- event.customer.home_geo: customer's usual city or district
- event.geo: city/district where event was made (TRANSFER, MFS_CASHOUT, LOGIN)
- event.device_id: device used (TRANSFER, LOGIN, PASSWORD_RESET)
- event.rail: NPSB | BEFTN | RTGS | INTERNAL (TRANSFER)
- event.memo: free text on TRANSFER or MFS_CASHOUT (may be absent/null)
- event.counterparty.account_id: payee's account (TRANSFER)
- event.counterparty.bank: payee's bank (TRANSFER)
- event.counterparty.name: payee's name (TRANSFER)
- event.counterparty.first_seen: date customer first paid payee or null (TRANSFER)
- event.agent_id: MFS agent who paid cash-out (MFS_CASHOUT)
- event.card_id: card used (CARD_TXN)
- event.merchant.id: merchant id (CARD_TXN)
- event.merchant.category: what merchant sells, e.g. GROCERY (CARD_TXN)
- event.merchant.country: merchant country, e.g. BD (CARD_TXN)
- event.entry_mode: ONLINE | POS (CARD_TXN)
- event.biller_category: kind of bill, e.g. ELECTRICITY (BILL_PAY)
- event.source: who paid salary (SALARY_CREDIT)
- event.source_country: where remittance came from (REMITTANCE_IN)
- event.success: boolean login worked (LOGIN)
- event.old_device_id: device before change (DEVICE_CHANGE)
- event.new_device_id: device after change (DEVICE_CHANGE)
- event.method: password reset method e.g. SMS_OTP, CALL_CENTER (PASSWORD_RESET)
- event.beneficiary.account_id, event.beneficiary.bank, event.beneficiary.name (BENEFICIARY_ADD)
- event.ref_seq, event.verdict (ANALYST_VERDICT)

BUILT-IN FACTS:
- account.balance: available balance of account_id just before this event (money-out only)
- txn.hour: hour 0-23 on Dhaka clock when event happened (money-out only)
- txn.geo_is_home: boolean, geo === customer.home_geo (money-out with geo only)
- txn.amount_pct_of_monthly_avg: floor(amount * 100 / max(1, avg_monthly_out)) (money-out only)
- counterparty.is_new: boolean, first_seen is null (TRANSFER only)
- counterparty.first_seen_days: calendar days in Dhaka since first_seen (TRANSFER only)
- counterparty.confirmed_fraud: boolean, analysts confirmed payee as fraudster (TRANSFER only)
- counterparty.mins_since_beneficiary_add: full minutes since customer last added this payee as beneficiary (TRANSFER only)

FEATURES (match ALL 5 parts: agg, event types, key, window N, whether current event counts!):
Outgoing payments = TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY.
- f.agents_90m: distinct event.agent_id | MFS_CASHOUT | same account_id | 90m | INCLUDES current
- f.bills_20m: count | BILL_PAY | same account_id | 20m | EXCLUDES current
- f.card_cnt_5m: count | CARD_TXN | same card_id | 5m | EXCLUDES current
- f.card_count_10m: count | CARD_TXN | same card_id | 10m | EXCLUDES current
- f.card_txn_15m: count | CARD_TXN | same card_id | 15m | EXCLUDES current
- f.card_30m: count | CARD_TXN | same card_id | 30m | EXCLUDES current
- f.small_card_10m: count | CARD_TXN where amount <= 100 | same card_id | 10m | EXCLUDES current
- f.card_max_30m: max event.amount | CARD_TXN | same card_id | 30m | EXCLUDES current
- f.card_max_120m: max event.amount | CARD_TXN | same card_id | 120m | INCLUDES current
- f.cashouts_10m: count | MFS_CASHOUT | same account_id | 10m | EXCLUDES current
- f.cash_count_60m: count | MFS_CASHOUT | same customer.id | 60m | EXCLUDES current
- f.cash_max_45m: max event.amount | MFS_CASHOUT | same account_id | 45m | EXCLUDES current
- f.cp_senders_30m: distinct event.account_id | TRANSFER | same counterparty.account_id | 30m | INCLUDES current
- f.senders_15m: distinct event.account_id | TRANSFER | same counterparty.account_id | 15m | INCLUDES current
- f.senders_to_cp_60m: distinct event.account_id | TRANSFER | same counterparty.account_id | 60m | INCLUDES current
- f.payers_60m: distinct event.account_id | TRANSFER | same counterparty.account_id | 60m | EXCLUDES current
- f.cust_amt_60m: sum event.amount | TRANSFER, LOGIN | same customer.id | 60m | EXCLUDES current
- f.dev_big_60m: count | TRANSFER, MFS_CASHOUT where amount >= 10000 | same device_id | 60m | EXCLUDES current
- f.dev_fail_30m: count | LOGIN where success=false | same device_id | 30m | EXCLUDES current
- f.dev_people_60m: distinct event.customer.id | LOGIN, TRANSFER | same device_id | 60m | EXCLUDES current
- f.devices_60m: distinct event.device_id | LOGIN | same customer.id | 60m | EXCLUDES current
- f.failed_25m: count | LOGIN where success=false | same customer.id | 25m | EXCLUDES current
- f.failed_logins_20m: count | LOGIN where success=false | same customer.id | 20m | EXCLUDES current
- f.failed_logins_30m: count | LOGIN where success=false | same customer.id | 30m | EXCLUDES current
- f.failed_logins_45m: count | LOGIN where success=false | same customer.id | 45m | EXCLUDES current
- f.failed_logins_60m: count | LOGIN where success=false | same customer.id | 60m | EXCLUDES current
- f.last_memo: event.memo of latest earlier TRANSFER | same account_id
- f.last_out_memo: event.memo of latest earlier TRANSFER or MFS_CASHOUT | same account_id
- f.last_reset_method: event.method of latest earlier PASSWORD_RESET | same customer.id
- f.new_device: event.new_device_id of latest earlier DEVICE_CHANGE | same customer.id
- f.mins_since_device_change: whole mins since latest earlier DEVICE_CHANGE | same customer.id
- f.mins_since_fail: whole mins since latest earlier LOGIN (success=false) | same customer.id
- f.mins_since_login: whole mins since latest earlier LOGIN (success=true) | same customer.id
- f.mins_since_out: whole mins since latest earlier outgoing payment | same account_id
- f.mins_since_reset: whole mins since latest earlier PASSWORD_RESET | same customer.id
- f.mins_since_sim_swap: whole mins since latest earlier SIM_SWAP | same customer.id
- f.out_count_10m: count | outgoing payments | same account_id | 10m | EXCLUDES current
- f.out_count_15m: count | outgoing payments | same account_id | 15m | EXCLUDES current
- f.out_count_20m: count | outgoing payments | same account_id | 20m | EXCLUDES current
- f.out_count_25m: count | outgoing payments | same account_id | 25m | EXCLUDES current
- f.out_count_30m: count | outgoing payments | same account_id | 30m | EXCLUDES current
- f.out_cnt_60m: count | outgoing payments | same account_id | 60m | EXCLUDES current
- f.out_new_sum_90m: sum event.amount | TRANSFER where counterparty.first_seen missing/null | same account_id | 90m | EXCLUDES current
- f.out_sum_15m: sum event.amount | outgoing payments | same account_id | 15m | EXCLUDES current
- f.out_sum_30m: sum event.amount | outgoing payments | same account_id | 30m | EXCLUDES current
- f.out_sum_30m_inc: sum event.amount | outgoing payments | same account_id | 30m | INCLUDES current
- f.out_sum_60m: sum event.amount | outgoing payments | same account_id | 60m | EXCLUDES current
- f.out_sum_90m: sum event.amount | outgoing payments | same account_id | 90m | EXCLUDES current
- f.tr_max_60m: max event.amount | TRANSFER | same account_id | 60m | EXCLUDES current

EXAMPLES:
Rule: "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules."
JSON: {"when":{"all":[{"fact":"f.mins_since_sim_swap","op":"lte","value":60},{"fact":"counterparty.is_new","op":"eq","value":true},{"any":[{"fact":"event.amount","op":"gte","value":50000},{"fact":"f.out_count_10m","op":"gte","value":1}]}]},"then":{"decision":"DECLINE","reason":"ACCOUNT_TAKEOVER","freeze":true},"stop":true}

Rule: "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest."
JSON: {"when":{"all":[{"fact":"f.failed_logins_45m","op":"gte","value":2},{"fact":"f.mins_since_sim_swap","op":"lte","value":60}]},"then":{"decision":"HOLD","reason":"ACCOUNT_TAKEOVER","freeze":false},"stop":false}

Rule: "If all of an empty list of conditions are met, which is always true, and the available balance of the account just before this event is -5 or more, approve it with no fraud reason, and keep checking the rest."
JSON: {"when":{"all":[{"all":[]},{"fact":"account.balance","op":"gte","value":-5}]},"then":{"decision":"APPROVE","reason":"NONE","freeze":false},"stop":false}`;

function validCond(n, depth = 0) {
  if (!n || typeof n !== 'object' || Array.isArray(n) || depth > 7) return false;
  if ('all' in n) return Array.isArray(n.all) && n.all.every((c) => validCond(c, depth + 1));
  if ('any' in n) return Array.isArray(n.any) && n.any.every((c) => validCond(c, depth + 1));
  if ('not' in n) return validCond(n.not, depth + 1);
  if (typeof n.fact !== 'string' || !n.fact || !OPS.has(n.op)) return false;
  if (n.op === 'in' || n.op === 'not_in' || n.op === 'contains_any') return Array.isArray(n.value);
  if (n.op === 'is_missing') return true;
  return ['string', 'number', 'boolean'].includes(typeof n.value) || n.value === null;
}

function valid(r) {
  return r && validCond(r.when) && r.then && DECISIONS.has(r.then.decision) && REASONS.has(r.then.reason)
    && typeof r.stop === 'boolean';
}

// Per Rule Language §1.7, every window number N is written in exact digits in the rule text.
// If the LLM hallucinated a windowed feature whose window N does not appear in the text,
// flag it so we retry once (or replace it with unknown.<name> so it resolves as missing).
function findHallucinatedWindow(node, text) {
  if (!node || typeof node !== 'object') return null;
  if ('all' in node) return node.all.map((c) => findHallucinatedWindow(c, text)).find(Boolean) || null;
  if ('any' in node) return node.any.map((c) => findHallucinatedWindow(c, text)).find(Boolean) || null;
  if ('not' in node) return findHallucinatedWindow(node.not, text);
  const spec = FEATURES.get(node.fact);
  if (spec && spec.win !== undefined && !new RegExp(`\\b${spec.win}\\b`).test(text)) {
    return `${node.fact} (${spec.win}m window not in rule text)`;
  }
  return null;
}

function scrubHallucinatedWindows(node, text) {
  if (!node || typeof node !== 'object') return node;
  if ('all' in node) return { all: node.all.map((c) => scrubHallucinatedWindows(c, text)) };
  if ('any' in node) return { any: node.any.map((c) => scrubHallucinatedWindows(c, text)) };
  if ('not' in node) return { not: scrubHallucinatedWindows(node.not, text) };
  const spec = FEATURES.get(node.fact);
  if (spec && spec.win !== undefined && !new RegExp(`\\b${spec.win}\\b`).test(text)) {
    return { ...node, fact: `unknown.${node.fact.slice(2)}` };
  }
  return node;
}

// Deterministic outcome check (Rule Language §1.7 uses fixed outcome phrases).
function expectedOutcome(text) {
  try {
    const out = extractOutcome(preprocess(text).text);
    return { decision: out.decision, reason: out.reason, freeze: out.freeze, stop: out.stop };
  } catch {
    return null;
  }
}

export async function llmCompile(text, budgetMs = 5200) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const model = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
  const deadline = Date.now() + budgetMs;
  const exp = expectedOutcome(text);
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `Rule: ${text}` },
  ];

  for (let attempt = 0; attempt < 2; attempt++) {
    const left = deadline - Date.now();
    if (left < 700) break;
    // Give attempt 1 up to 85% of budget (so normal calls never cut short), leaving room for retry on fast bad output.
    const reqTimeout = attempt === 0 ? Math.min(left, Math.max(2500, Math.floor(budgetMs * 0.85))) : left;
    const body = {
      model,
      messages,
      response_format: { type: 'json_object' },
    };
    if (!/^(gpt-5|o\d)/.test(model)) body.temperature = 0;

    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(reqTimeout),
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        console.error('openai status', res.status);
        continue;
      }
      const data = await res.json();
      const raw = data?.choices?.[0]?.message?.content ?? 'null';
      const r = JSON.parse(raw);
      if (valid(r)) {
        const badWin = findHallucinatedWindow(r.when, text);
        if (badWin && attempt === 0 && (deadline - Date.now()) > 1200) {
          messages.push({ role: 'assistant', content: raw });
          messages.push({ role: 'user', content: `Error: you used ${badWin}. Never pick a feature whose window does not appear in the rule text; use "unknown.<slug>" instead. Return corrected JSON only.` });
          continue;
        }
        const when = badWin ? scrubHallucinatedWindows(r.when, text) : r.when;
        const compiled = {
          when,
          then: {
            decision: r.then.decision,
            reason: r.then.reason,
            freeze: r.then.decision === 'DECLINE' && !!r.then.freeze,
          },
          stop: r.stop,
        };
        // Cross-check deterministic outcome phrases (decision/reason/freeze/stop).
        if (exp && (compiled.then.decision !== exp.decision || compiled.then.reason !== exp.reason
          || compiled.then.freeze !== exp.freeze || compiled.stop !== exp.stop)) {
          compiled.then.decision = exp.decision;
          compiled.then.reason = exp.reason;
          compiled.then.freeze = exp.freeze;
          compiled.stop = exp.stop;
        }
        return compiled;
      }
      messages.push({ role: 'assistant', content: raw });
      messages.push({ role: 'user', content: 'Invalid schema. Fix and return ONLY valid JSON matching the exact schema.' });
    } catch (e) {
      console.error('openai call failed:', e.message);
    }
  }
  return null;
}
