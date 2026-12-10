// OPTIONAL fallback: ask an OpenAI model to translate a rule text the parser could not read.
// Disabled unless OPENAI_API_KEY is set. The answer is validated before use (see `valid`).
import { FEATURES } from '../features.js';
import { DECISIONS, REASONS } from '../constants.js';

const OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing']);

const BUILTINS = [
  'account.balance (int, money-out only)', 'txn.hour (0-23, Dhaka)', 'txn.geo_is_home (bool)',
  'txn.amount_pct_of_monthly_avg (int)', 'counterparty.is_new (bool, transfers)',
  'counterparty.first_seen_days (int)', 'counterparty.confirmed_fraud (bool)',
  'counterparty.mins_since_beneficiary_add (int)',
];

function prompt(text) {
  return `You translate ONE spoken fraud rule of Byte City Bank into JSON. Output JSON only.

Schema: {"when": CONDITION, "then": {"decision": "APPROVE|HOLD|DECLINE", "reason": "ACCOUNT_TAKEOVER|MULE_ACTIVITY|SOCIAL_ENGINEERING_SCAM|CARD_TESTING|DORMANT_REACTIVATION|NONE", "freeze": bool}, "stop": bool}
CONDITION = {"fact": KEYWORD, "op": OP, "value": V} | {"all": [CONDITION]} | {"any": [CONDITION]} | {"not": CONDITION}
OP = eq neq gt gte lt lte in not_in contains_any is_missing.  in/not_in/contains_any take arrays. Booleans are never numbers.
"stop" = true for "don't check any further rules", false for "keep checking the rest". freeze only when "freeze the account" is said (DECLINE only).
Numbers are copied exactly. Quoted words keep exact case. "X or more"=gte, "X or less"=lte, "more than"=gt, "less than"=lt.
"it's a transfer to a payee they have never paid before" = {"fact":"counterparty.is_new","op":"eq","value":true} (no event.type check).
Event fields are "event.<field>": event.amount, event.rail (NPSB|BEFTN|RTGS|INTERNAL), event.customer.segment (STUDENT|SALARIED|BUSINESS|ELDERLY|EXPAT_FAMILY|GENERAL), event.customer.age_band (18-25|26-35|36-45|46-59|60+), event.customer.account_age_days, event.customer.last_active_days, event.customer.avg_monthly_out, event.customer.home_geo, event.geo, event.device_id, event.memo, event.counterparty.account_id|bank|name, event.agent_id, event.card_id, event.merchant.id|category|country, event.entry_mode (ONLINE|POS), event.biller_category.
Built-in facts: ${BUILTINS.join('; ')}.
Features (use EXACT names, windows are fixed; a window not in this list reads a missing fact, use any f.* name that is not listed): ${[...FEATURES.keys()].join(', ')}.
Meaning of features: f.out_count_{10,15,20,25,30}m / f.out_cnt_60m = number of outgoing payments (transfers, MFS cash-outs, card payments, bill payments) of the same account in the N minutes before this one; f.out_sum_{15,30,60,90}m = their total amount; f.failed_logins_{20,30,45,60}m = failed logins of the customer; f.mins_since_sim_swap / _device_change / _reset / _login / _fail / _out = whole minutes since the latest such event; f.card_* = card payments of the same card; f.cashouts_10m, f.cash_count_60m = MFS cash-outs; f.agents_90m = different MFS agents; f.cp_senders_30m, f.senders_15m, f.senders_to_cp_60m (include this event), f.payers_60m (excludes it) = different sender accounts to the same payee; f.dev_* = same device; f.last_memo / f.last_out_memo = memo of latest earlier transfer (or transfer/cash-out).

RULE TEXT:
${text}`;
}

function validCond(n, depth = 0) {
  if (!n || typeof n !== 'object' || depth > 6) return false;
  if ('all' in n) return Array.isArray(n.all) && n.all.every((c) => validCond(c, depth + 1));
  if ('any' in n) return Array.isArray(n.any) && n.any.every((c) => validCond(c, depth + 1));
  if ('not' in n) return validCond(n.not, depth + 1);
  if (typeof n.fact !== 'string' || !OPS.has(n.op)) return false;
  if (['in', 'not_in', 'contains_any'].includes(n.op)) return Array.isArray(n.value);
  if (n.op === 'is_missing') return true;
  return ['string', 'number', 'boolean'].includes(typeof n.value) || n.value === null;
}

function valid(r) {
  return r && validCond(r.when) && r.then && DECISIONS.has(r.then.decision) && REASONS.has(r.then.reason)
    && typeof r.stop === 'boolean';
}

export async function llmCompile(text) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const model = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
  const deadline = Date.now() + 5000; // the whole /decide request must finish within 8 s
  const body = {
    model,
    messages: [
      { role: 'system', content: 'You compile fraud rule texts into JSON. Reply with one JSON object only.' },
      { role: 'user', content: prompt(text) },
    ],
    response_format: { type: 'json_object' },
  };
  // reasoning families (gpt-5*, o*) only accept the default temperature
  if (!/^(gpt-5|o\d)/.test(model)) body.temperature = 0;

  for (let attempt = 0; attempt < 2; attempt++) {
    const left = deadline - Date.now();
    if (left < 800) break;
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(left),
        body: JSON.stringify(body),
      });
      if (!res.ok) { console.error('openai status', res.status); continue; }
      const data = await res.json();
      const r = JSON.parse(data?.choices?.[0]?.message?.content ?? 'null');
      if (valid(r)) {
        return { when: r.when, then: { decision: r.then.decision, reason: r.then.reason, freeze: r.then.decision === 'DECLINE' && !!r.then.freeze }, stop: r.stop };
      }
    } catch (e) {
      console.error('openai call failed:', e.message);
    }
  }
  return null;
}
