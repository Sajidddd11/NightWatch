// Event processing: the decision pipeline of Problem Statement §10, the ledger, holds,
// freezes and analyst verdicts. Everything here is synchronous except rule compilation,
// and sessions.js guarantees one event of a night runs at a time.
import { MONEY_IN, MONEY_OUT } from './constants.js';
import { makeCtx, resolveFact } from './facts.js';
import { evalCond } from './evaluate.js';
import { compileRuleset } from './compiler/index.js';
import { parseTs, dhakaHourKey } from './time.js';

const ack = () => ({
  status: 200,
  body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] },
});

const SEVERITY = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

/** Compile a ruleset; returns null on failure (caller answers 422 / keeps old rules). */
async function tryCompile(rules, budgetMs) {
  try {
    return await compileRuleset(rules, budgetMs);
  } catch (e) {
    console.error('compile failed:', e.message);
    return null;
  }
}

export async function processEvent(s, ev, budgetMs) {
  const t = parseTs(ev.ts);
  let resp;

  switch (ev.type) {
    case 'SESSION_START': {
      const rs = await tryCompile(ev.config.rules, budgetMs);
      if (rs) {
        s.ruleset = rs;
        resp = ack();
      } else {
        // night exists with no rules: engine events get the ruleset's default
        const d = ev.config.rules?.default;
        s.ruleset = { default: d && d.decision ? d : { decision: 'APPROVE', reason: 'NONE' }, rules: [], factKeys: [] };
        return { status: 422, body: { error: 'COMPILATION_FAILED' } };
      }
      break;
    }
    case 'RULES_UPDATE': {
      const rs = await tryCompile(ev.rules, budgetMs);
      if (!rs) return { status: 422, body: { error: 'COMPILATION_FAILED' } };
      s.ruleset = rs;
      resp = ack();
      break;
    }
    case 'ANALYST_VERDICT':
      applyVerdict(s, ev);
      resp = ack();
      break;
    default:
      if (MONEY_IN.has(ev.type)) resp = moneyIn(s, ev);
      else if (MONEY_OUT.has(ev.type)) resp = moneyOut(s, ev, t);
      else resp = ack(); // LOGIN, SIM_SWAP, SESSION_END, ...
  }
  s.history.push({ ev, t });
  return resp;
}

// ---- money in -----------------------------------------------------------------------------
function moneyIn(s, ev) {
  const bal = s.balances.get(ev.account_id) + ev.amount;
  s.balances.set(ev.account_id, bal);
  return {
    status: 200,
    body: {
      decision: 'APPROVE',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
      balance_after: bal,
      facts: {},
      explanation: `APPROVE: ${ev.type} of ${ev.amount} credited to ${ev.account_id}; no rules apply to incoming money.`,
    },
  };
}

// ---- money out ----------------------------------------------------------------------------
function systemDecline(s, ev, code, why) {
  return {
    status: 200,
    body: {
      decision: 'DECLINE',
      reason_codes: [code],
      matched_rules: [],
      actions: [],
      balance_after: s.balances.get(ev.account_id),
      facts: {},
      explanation: `DECLINE (${code}): ${why}`,
    },
  };
}

function moneyOut(s, ev, t) {
  const acct = ev.account_id;
  const balance = s.balances.get(acct);
  let resp;

  if (s.frozen.has(acct)) {
    resp = systemDecline(s, ev, 'ACCOUNT_FROZEN', `account ${acct} is frozen.`);
  } else if (balance < ev.amount) {
    resp = systemDecline(s, ev, 'INSUFFICIENT_FUNDS', `available balance ${balance} is lower than amount ${ev.amount}.`);
  } else {
    resp = ruleDecision(s, ev, t, balance);
  }
  recordMoneyOut(s, ev, resp.body);
  return resp;
}

/** Step 4-7 of the pipeline. Returns the final response and applies the money effect. */
function ruleDecision(s, ev, t, balance) {
  const rs = s.ruleset || { default: { decision: 'APPROVE', reason: 'NONE' }, rules: [], factKeys: [] };
  const ctx = makeCtx(s, ev, t, balance);

  // 4. rule engine: rules are pre-sorted (priority asc, id asc)
  const matched = [];
  for (const r of rs.rules) {
    if (evalCond(r.when, ctx)) {
      matched.push(r);
      if (r.stop) break;
    }
  }
  // every fact an enabled rule reads, even from rules after a stop
  const facts = {};
  for (const k of rs.factKeys) {
    const v = resolveFact(k, ctx);
    facts[k] = v === undefined ? null : v;
  }

  let { decision, reasons } = combine(rs.default, matched);

  // 5. hold capacity
  const hourKey = dhakaHourKey(t);
  if (decision === 'HOLD') {
    const used = s.holdUsed.get(hourKey) || 0;
    if (used >= s.config.hold_capacity_per_hour) {
      decision = 'APPROVE';
      reasons = ['HOLD_CAPACITY_EXCEEDED'];
    } else {
      s.holdUsed.set(hourKey, used + 1);
    }
  }

  // 6. freeze
  const actions = [];
  if (decision === 'DECLINE' && matched.some((r) => r.then.decision === 'DECLINE' && r.then.freeze)) {
    actions.push({ type: 'FREEZE', account_id: ev.account_id });
    s.frozen.add(ev.account_id);
  }

  // 7. money effect
  const creditTo = ev.type === 'TRANSFER' && ev.rail === 'INTERNAL' ? ev.counterparty.account_id : null;
  if (decision === 'APPROVE') {
    s.balances.set(ev.account_id, balance - ev.amount);
    if (creditTo) s.balances.set(creditTo, s.balances.get(creditTo) + ev.amount);
  } else if (decision === 'HOLD') {
    s.balances.set(ev.account_id, balance - ev.amount);
    s.holds.set(ev.seq, { account: ev.account_id, amount: ev.amount, creditTo });
  }

  const ids = matched.map((r) => r.id);
  const factText = Object.entries(facts).map(([k, v]) => `${k}=${v}`).join(', ');
  const explanation = ids.length
    ? `${decision} by ${ids.join(', ')} (${reasons.join(', ')}); facts: ${factText || 'none'}.`
    : `${decision} (${reasons.join(', ')}): no rule matched; facts: ${factText || 'none'}.`;

  return {
    status: 200,
    body: {
      decision,
      reason_codes: reasons,
      matched_rules: ids,
      actions,
      balance_after: s.balances.get(ev.account_id),
      facts,
      explanation,
    },
  };
}

/**
 * Combine several matched rules: strictest decision wins (DECLINE > HOLD > APPROVE);
 * reason_codes are the distinct non-NONE reasons in evaluation order ONLY from matched
 * rules whose decision equals the winning decision; no match -> the default.
 */
function combine(dflt, matched) {
  if (matched.length === 0) return { decision: dflt.decision, reasons: [dflt.reason] };
  let decision = 'APPROVE';
  for (const r of matched) if (SEVERITY[r.then.decision] > SEVERITY[decision]) decision = r.then.decision;
  const reasons = [];
  for (const r of matched) {
    if (r.then.decision === decision && r.then.reason !== 'NONE' && !reasons.includes(r.then.reason)) {
      reasons.push(r.then.reason);
    }
  }
  return { decision, reasons: reasons.length ? reasons : ['NONE'] };
}

function recordMoneyOut(s, ev, body) {
  s.records.set(ev.seq, { type: ev.type, cp: ev.type === 'TRANSFER' ? ev.counterparty.account_id : null });
  void body;
}

// ---- analyst verdicts (§10.4) -------------------------------------------------------------
function applyVerdict(s, ev) {
  const rec = s.records.get(ev.ref_seq);
  if (!rec) return; // never processed, given up, future, or not a money-out event: no effect
  if (ev.verdict === 'FRAUD' && rec.type === 'TRANSFER') s.fraudPayees.add(rec.cp);
  const hold = s.holds.get(ev.ref_seq);
  if (!hold) return; // not a (still open) HOLD: no money effect
  s.holds.delete(ev.ref_seq);
  if (ev.verdict === 'FRAUD') {
    s.balances.set(hold.account, s.balances.get(hold.account) + hold.amount); // released
  } else if (hold.creditTo) {
    s.balances.set(hold.creditTo, s.balances.get(hold.creditTo) + hold.amount); // captured
  }
}
