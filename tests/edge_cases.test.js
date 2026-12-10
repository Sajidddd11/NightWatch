// Exhaustive edge-case tests across all 9 scoring dimensions (Problem Statement §11):
// Facts & features, Rule engine, Concurrency, Out-of-order, Consequences, Ledger,
// Idempotency, Validation + Fuzz, and Isolation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { post, _resetSessions, start, ev, transfer, sid, cust, iso } from './helpers.js';
import { computeFeature, FEATURES } from '../src/features.js';
import { parseTs } from '../src/time.js';
import { evalCond } from '../src/evaluate.js';
import { makeCtx } from '../src/facts.js';
import { parseRuleText } from '../src/compiler/parser.js';

test.beforeEach(() => _resetSessions());

async function night(opts) {
  const s = sid();
  const r = await post(start(s, opts));
  assert.equal(r.status, 200);
  return s;
}

// ============================================================================================
// 1. FACTS & FEATURES (18 marks)
// ============================================================================================
test('facts: all 8 built-ins, Dhaka midnight calendar day, >32-bit amounts, missing on non-applicable', async () => {
  const s = sid();
  const rules = [
    // reads ALL 8 built-in facts across two rules (one after stop, one disabled)
    { id: 'R-A', priority: 10, enabled: true, text: 'If the available balance is 1 or more, and the hour is 0 or more, and the transfer was made from the customer\'s home city, and the amount is 1 percent or more of the customer\'s average monthly outgoing amount, hold it as an account takeover, and don\'t check any further rules.' },
    { id: 'R-B', priority: 20, enabled: true, text: 'If all of these: it\'s a transfer to a payee they have never paid before, the customer first paid this payee 0 days ago or more, the payee has been confirmed as a fraudster, and the payee was added as a beneficiary 0 minutes ago or less, decline it as mule activity, and keep checking the rest.' },
    { id: 'R-DISABLED', priority: 5, enabled: false, text: 'If the customer\'s SIM was swapped 60 minutes ago or less, decline it as an account takeover, and don\'t check any further rules.' },
  ];
  const rStart = await post({
    session_id: s, seq: 1, type: 'SESSION_START', ts: '2026-12-10T23:55:00+06:00', received_at: '2026-12-10T23:55:00+06:00',
    config: {
      night_start: '2026-12-10T23:55:00+06:00', night_end: '2026-12-11T04:00:00+06:00',
      hold_capacity_per_hour: 10, gap_timeout_ms: 1500,
      accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 6_000_000_000 }],
      rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules },
    },
  });
  assert.equal(rStart.status, 200);

  // Add beneficiary at 23:58:30+06:00
  await post({
    session_id: s, seq: 2, type: 'BENEFICIARY_ADD',
    ts: '2026-12-10T23:58:30+06:00', received_at: '2026-12-10T23:58:30+06:00',
    customer: cust('C-1', { avg_monthly_out: 0, home_geo: 'Rajshahi' }),
    beneficiary: { account_id: 'X-9', bank: 'Eastern Bank', name: 'Rakib' },
  });

  // Transfer at 00:01:29+06:00 (2m59s later -> floor = 2 mins; next Dhaka calendar day 2026-12-11!)
  // Amount = 5_000_000_000 (>32-bit!), avg_monthly_out = 0 -> max(1, 0) = 1 -> pct = 500_000_000_000
  const r1 = await post({
    session_id: s, seq: 3, type: 'TRANSFER',
    ts: '2026-12-11T00:01:29+06:00', received_at: '2026-12-11T00:01:30+06:00',
    customer: cust('C-1', { avg_monthly_out: 0, home_geo: 'Rajshahi' }),
    account_id: 'A-1', amount: 5_000_000_000, rail: 'NPSB', device_id: 'D-1', geo: 'Rajshahi',
    counterparty: { account_id: 'X-9', bank: 'Eastern Bank', name: 'Rakib', first_seen: '2026-12-10' },
    extra_unknown_field: 999,
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.decision, 'HOLD');
  assert.deepEqual(r1.body.matched_rules, ['R-A']); // stopped before R-B
  assert.equal(r1.body.balance_after, 1_000_000_000);
  // ALL 8 built-ins reported (even from R-B after stop!); disabled rule's f.mins_since_sim_swap MUST NOT appear!
  assert.deepEqual(r1.body.facts, {
    'account.balance': 6_000_000_000,
    'txn.hour': 0,
    'txn.geo_is_home': true,
    'txn.amount_pct_of_monthly_avg': 500_000_000_000,
    'counterparty.is_new': false,
    'counterparty.first_seen_days': 1, // Dec 11 Dhaka - Dec 10 = 1
    'counterparty.confirmed_fraud': false,
    'counterparty.mins_since_beneficiary_add': 2, // floor(179/60) = 2
  });

  // BILL_PAY: no geo, not a transfer -> geo_is_home & all counterparty.* MUST be null
  const r2 = await post({
    session_id: s, seq: 4, type: 'BILL_PAY',
    ts: '2026-12-11T00:02:00+06:00', received_at: '2026-12-11T00:02:00+06:00',
    customer: cust('C-1', { avg_monthly_out: 30000 }),
    account_id: 'A-1', amount: 50000, biller_category: 'ELECTRICITY',
  });
  assert.equal(r2.body.facts['txn.geo_is_home'], null);
  assert.equal(r2.body.facts['counterparty.is_new'], null);
  assert.equal(r2.body.facts['counterparty.first_seen_days'], null);
  assert.equal(r2.body.facts['counterparty.confirmed_fraud'], null);
  assert.equal(r2.body.facts['counterparty.mins_since_beneficiary_add'], null);
  assert.equal(r2.body.facts['txn.amount_pct_of_monthly_avg'], 166); // floor(50000*100/30000)
});

test('features: every tricky feature (window boundaries, cur=true/false, missing keys, latest null memo, cust_amt_60m)', () => {
  assert.equal(FEATURES.size, 49, 'all 49 keyword-table features registered');
  const h = [
    { t: parseTs(iso(0)), ev: { type: 'LOGIN', customer: cust('C-1'), device_id: 'D-1', geo: 'Dhaka', success: false } },
    { t: parseTs(iso(5)), ev: { type: 'TRANSFER', customer: cust('C-1'), account_id: 'A-1', amount: 10000, device_id: 'D-1', counterparty: { account_id: 'X-1', first_seen: null }, memo: 'first' } },
    { t: parseTs(iso(10)), ev: { type: 'TRANSFER', customer: cust('C-1'), account_id: 'A-1', amount: 5000, device_id: 'D-1', counterparty: { account_id: 'X-1', first_seen: '2026-12-01' }, memo: null } },
    { t: parseTs(iso(12)), ev: { type: 'MFS_CASHOUT', customer: cust('C-1'), account_id: 'A-1', amount: 2000, agent_id: 'AG-1', memo: 'cash' } },
    { t: parseTs(iso(15)), ev: { type: 'CARD_TXN', customer: cust('C-1'), account_id: 'A-1', amount: 100, card_id: 'CARD-1' } },
    { t: parseTs(iso(16)), ev: { type: 'CARD_TXN', customer: cust('C-1'), account_id: 'A-1', amount: 101, card_id: 'CARD-1' } },
    { t: parseTs(iso(20)), ev: { type: 'TRANSFER', customer: cust('C-2'), account_id: 'A-2', amount: 3000, device_id: 'D-1', counterparty: { account_id: 'X-1', first_seen: null } } },
  ];
  const curTr = { type: 'TRANSFER', customer: cust('C-1'), account_id: 'A-1', amount: 4000, device_id: 'D-1', counterparty: { account_id: 'X-1', first_seen: null } };
  const t30 = parseTs(iso(30));

  // Window boundary [t-W, t] inclusive: t=30, W=30 -> t=0 IS included!
  assert.equal(computeFeature('f.failed_logins_30m', curTr, t30, h), 1);
  assert.equal(computeFeature('f.failed_25m', curTr, t30, h), 0); // t=0 < 30-25=5 -> excluded!
  assert.equal(computeFeature('f.dev_fail_30m', curTr, t30, h), 1);

  // cur=true vs cur=false on same payee
  assert.equal(computeFeature('f.payers_60m', curTr, t30, h), 2); // A-1, A-2 (cur A-1 already in history)
  const curA3 = { ...curTr, account_id: 'A-3' };
  assert.equal(computeFeature('f.payers_60m', curA3, t30, h), 2); // cur excluded -> A-1, A-2
  assert.equal(computeFeature('f.senders_to_cp_60m', curA3, t30, h), 3); // cur included -> A-1, A-2, A-3
  assert.equal(computeFeature('f.cp_senders_30m', curA3, t30, h), 3);
  assert.equal(computeFeature('f.senders_15m', curA3, t30, h), 2); // only t=20 (A-2) + cur (A-3)

  // out_sum_30m vs out_sum_30m_inc
  assert.equal(computeFeature('f.out_sum_30m', curTr, t30, h), 10000 + 5000 + 2000 + 100 + 101);
  assert.equal(computeFeature('f.out_sum_30m_inc', curTr, t30, h), 10000 + 5000 + 2000 + 100 + 101 + 4000);
  // out_new_sum_90m: only t=5 (first_seen: null), skips t=10 (first_seen: '2026-12-01')
  assert.equal(computeFeature('f.out_new_sum_90m', curTr, t30, h), 10000);
  // cust_amt_60m: TRANSFER + LOGIN (skips LOGIN with no amount) -> 10000 + 5000 = 15000
  assert.equal(computeFeature('f.cust_amt_60m', curTr, t30, h), 15000);
  // dev_big_60m: >=10000 on D-1 -> only t=5 (10000)
  assert.equal(computeFeature('f.dev_big_60m', curTr, t30, h), 1);
  // dev_people_60m: LOGIN + TRANSFER on D-1 -> C-1, C-2 = 2
  assert.equal(computeFeature('f.dev_people_60m', curTr, t30, h), 2);
  // last_memo: latest earlier TRANSFER of A-1 is t=10 which has memo: null -> MISSING (undefined)!
  assert.equal(computeFeature('f.last_memo', curTr, t30, h), undefined);
  // last_out_memo: latest earlier TRANSFER/MFS_CASHOUT of A-1 is t=12 which has memo: 'cash'!
  assert.equal(computeFeature('f.last_out_memo', curTr, t30, h), 'cash');
  // card features on TRANSFER (no card_id) -> undefined (missing)
  assert.equal(computeFeature('f.small_card_10m', curTr, t30, h), undefined);
  // card features on CARD_TXN: t=15 (100 <= 100) counts, t=16 (101) doesn't
  const curCard = { type: 'CARD_TXN', customer: cust('C-1'), account_id: 'A-1', amount: 500, card_id: 'CARD-1' };
  assert.equal(computeFeature('f.small_card_10m', curCard, parseTs(iso(25)), h), 1);
  assert.equal(computeFeature('f.card_max_30m', curCard, parseTs(iso(25)), h), 101);
  assert.equal(computeFeature('f.card_max_120m', curCard, parseTs(iso(25)), h), 500); // includes cur!
  // agents_90m includes cur when MFS_CASHOUT, excludes cur when TRANSFER
  assert.equal(computeFeature('f.agents_90m', curTr, t30, h), 1); // AG-1 from t=12
  const curCash = { type: 'MFS_CASHOUT', customer: cust('C-1'), account_id: 'A-1', amount: 100, agent_id: 'AG-2' };
  assert.equal(computeFeature('f.agents_90m', curCash, t30, h), 2); // AG-1 + AG-2
});

// ============================================================================================
// 2. RULE ENGINE (14 marks): operators, strict types, priority/tie-break, stop, combine, unknown
// ============================================================================================
test('evaluate: strict types, missing facts, neq/not_in false on missing, not flips false->true, NFC contains_any', () => {
  const session = { history: [], fraudPayees: new Set() };
  const e = {
    type: 'TRANSFER', amount: 1000, rail: 'NPSB', geo: 'Dhaka', memo: 'e\u0301 জরুরি', // NFD e + combining acute
    customer: cust('C-1'), counterparty: { account_id: 'X-1', first_seen: null },
    extra_secret: 42,
  };
  const ctx = makeCtx(session, e, parseTs(iso(10)), 5000);

  // Booleans are NOT numbers
  assert.equal(evalCond({ fact: 'counterparty.is_new', op: 'eq', value: true }, ctx), true);
  assert.equal(evalCond({ fact: 'counterparty.is_new', op: 'eq', value: 1 }, ctx), false);
  assert.equal(evalCond({ fact: 'counterparty.is_new', op: 'neq', value: 1 }, ctx), false); // type mismatch -> false!
  assert.equal(evalCond({ fact: 'event.amount', op: 'eq', value: '1000' }, ctx), false);
  // Missing facts: neq and not_in MUST be false; not(...) flips to true; is_missing is true
  assert.equal(evalCond({ fact: 'event.merchant.country', op: 'neq', value: 'BD' }, ctx), false);
  assert.equal(evalCond({ fact: 'event.merchant.country', op: 'not_in', value: ['BD'] }, ctx), false);
  assert.equal(evalCond({ fact: 'event.merchant.country', op: 'not_in', value: [] }, ctx), false);
  assert.equal(evalCond({ not: { fact: 'event.merchant.country', op: 'neq', value: 'BD' } }, ctx), true);
  assert.equal(evalCond({ fact: 'event.merchant.country', op: 'is_missing' }, ctx), true);
  // Extra unknown event fields MUST be ignored (count as missing!)
  assert.equal(evalCond({ fact: 'event.extra_secret', op: 'eq', value: 42 }, ctx), false);
  assert.equal(evalCond({ fact: 'event.extra_secret', op: 'is_missing' }, ctx), true);
  // Empty arrays & groups
  assert.equal(evalCond({ fact: 'event.rail', op: 'in', value: [] }, ctx), false);
  assert.equal(evalCond({ fact: 'event.rail', op: 'not_in', value: [] }, ctx), true);
  assert.equal(evalCond({ fact: 'event.memo', op: 'contains_any', value: [] }, ctx), false);
  assert.equal(evalCond({ fact: 'event.memo', op: 'contains_any', value: [''] }, ctx), true); // empty string matches present string
  assert.equal(evalCond({ fact: 'event.merchant.country', op: 'contains_any', value: [''] }, ctx), false); // missing -> false
  // Unicode NFC + case-insensitive
  assert.equal(evalCond({ fact: 'event.memo', op: 'contains_any', value: ['\u00c9'] }, ctx), true); // NFC capital É matches NFD e+acute!
  assert.equal(evalCond({ fact: 'event.memo', op: 'contains_any', value: ['জরুরি'] }, ctx), true);
  assert.equal(evalCond({ all: [] }, ctx), true);
  assert.equal(evalCond({ any: [] }, ctx), false);
  // Mixed-type in / not_in
  assert.equal(evalCond({ fact: 'event.amount', op: 'in', value: ['1000', true] }, ctx), false);
  assert.equal(evalCond({ fact: 'event.amount', op: 'not_in', value: ['1000', true] }, ctx), true);
});

test('priority tie-break by code-point id, multiple matched rules combine severity & reasons', async () => {
  const s = sid();
  await post({
    session_id: s, seq: 1, type: 'SESSION_START', ts: iso(0), received_at: iso(0),
    config: {
      night_start: iso(0), night_end: iso(400), hold_capacity_per_hour: 5, gap_timeout_ms: 1500,
      accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 100000 }],
      rules: {
        version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [
          { id: 'R-b', priority: 10, enabled: true, text: 'If the amount is 100 or more, decline it as mule activity, freeze the account, and keep checking the rest.' },
          { id: 'R-a', priority: 10, enabled: true, text: 'If the amount is 100 or more, hold it as an account takeover, and keep checking the rest.' },
          { id: 'R-c', priority: 20, enabled: true, text: 'If the amount is 100 or more, hold it as an account takeover, and don\'t check any further rules.' },
          { id: 'R-d', priority: 30, enabled: true, text: 'If the amount is 100 or more, decline it as card testing, and keep checking the rest.' },
        ],
      },
    },
  });
  const r = await post(transfer(s, 2, 1, 500));
  assert.equal(r.body.decision, 'DECLINE'); // DECLINE > HOLD
  assert.deepEqual(r.body.matched_rules, ['R-a', 'R-b', 'R-c']); // R-a before R-b (tie-break), stops at R-c
  assert.deepEqual(r.body.reason_codes, ['MULE_ACTIVITY']); // only reasons from rules with winning decision (DECLINE)
  assert.deepEqual(r.body.actions, [{ type: 'FREEZE', account_id: 'A-1' }]); // any matched DECLINE had freeze:true
});

test('default decision HOLD respects hold capacity', async () => {
  const s = await night({ hold: 1, dflt: { decision: 'HOLD', reason: 'NONE' } });
  const r1 = await post(transfer(s, 2, 1, 100));
  const r2 = await post(transfer(s, 3, 2, 100));
  assert.equal(r1.body.decision, 'HOLD');
  assert.deepEqual(r1.body.reason_codes, ['NONE']);
  assert.equal(r2.body.decision, 'APPROVE');
  assert.deepEqual(r2.body.reason_codes, ['HOLD_CAPACITY_EXCEEDED']);
});

// ============================================================================================
// 3. OUT-OF-ORDER (12 marks) & 7. IDEMPOTENCY (9 marks)
// ============================================================================================
test('OOO RULES_UPDATE: earlier seq uses old ruleset, later seq uses new ruleset', async () => {
  const s = await night({
    rules: ['If the amount is 1000 or more, hold it as an account takeover, and keep checking the rest.'],
  });
  const upd = ev(s, 3, 2, 'RULES_UPDATE', {
    rules: {
      version: 'R-2', default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{ id: 'R-new', priority: 1, enabled: true, text: 'If the amount is 1000 or more, decline it as mule activity, and don\'t check any further rules.' }],
    },
  });
  // Arrive out of order: seq 4, then seq 3 (RULES_UPDATE), then seq 2!
  const p4 = post(transfer(s, 4, 3, 2000));
  const p3 = post(upd);
  await new Promise((r) => setTimeout(r, 30));
  const p2 = post(transfer(s, 2, 1, 2000));
  const [r4, r3, r2] = await Promise.all([p4, p3, p2]);
  assert.equal(r2.body.decision, 'HOLD'); // used OLD ruleset R-1
  assert.equal(r3.body.decision, 'ACK');
  assert.equal(r4.body.decision, 'DECLINE'); // used NEW ruleset R-2
  // Duplicate of seq 2 AFTER RULES_UPDATE must STILL return its original HOLD response!
  const dup2 = await post(transfer(s, 2, 1, 2000));
  assert.deepEqual(dup2, r2);
});

test('duplicate of a still-buffered OOO event shares response; mismatch while buffered -> 409', async () => {
  const s = await night({ balance: 1000 });
  const t3 = transfer(s, 3, 2, 300);
  const p3a = post(t3);
  const p3b = post({ ...t3, received_at: iso(10) }); // duplicate while seq 3 is buffered waiting on seq 2
  const mis = await post({ ...t3, amount: 301 });
  assert.deepEqual(mis, { status: 409, body: { error: 'PAYLOAD_MISMATCH' } });
  const r2 = await post(transfer(s, 2, 1, 200));
  const [r3a, r3b] = await Promise.all([p3a, p3b]);
  assert.equal(r2.body.balance_after, 800);
  assert.equal(r3a.body.balance_after, 500);
  assert.deepEqual(r3b, r3a);
});

test('multiple consecutive missing seqs given up in one gap timeout, all late copies get STALE_SEQ', async () => {
  const s = await night({ gap: 80 });
  // seq 2 and 3 both lost; seq 4 arrives
  const r4 = await post(transfer(s, 4, 3, 100));
  assert.equal(r4.status, 200);
  assert.deepEqual(await post(transfer(s, 2, 1, 100)), { status: 409, body: { error: 'STALE_SEQ' } });
  assert.deepEqual(await post(transfer(s, 3, 2, 100)), { status: 409, body: { error: 'STALE_SEQ' } });
});

// ============================================================================================
// 9. ISOLATION (6 marks)
// ============================================================================================
test('isolation: 5 concurrent nights sharing account/customer/payee IDs never leak state', async () => {
  const ids = [sid(), sid(), sid(), sid(), sid()];
  await Promise.all(ids.map((s, i) => post(start(s, {
    balance: (i + 1) * 10000,
    rules: i === 0
      ? ['If the amount is 100 or more, decline it as mule activity, freeze the account, and don\'t check any further rules.']
      : ['If the payee has been confirmed as a fraudster, decline it as mule activity, and keep checking the rest.'],
  }))));
  // Night 0 freezes A-1; Night 1 gets FRAUD verdict on X-9; Nights 2..4 must be completely unaffected
  const r0 = await post(transfer(ids[0], 2, 1, 500));
  assert.equal(r0.body.decision, 'DECLINE');
  assert.deepEqual(r0.body.actions, [{ type: 'FREEZE', account_id: 'A-1' }]);

  await post(transfer(ids[1], 2, 1, 500));
  await post(ev(ids[1], 3, 2, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
  const r1b = await post(transfer(ids[1], 4, 3, 500));
  assert.equal(r1b.body.decision, 'DECLINE'); // confirmed_fraud in Night 1

  const others = await Promise.all(ids.slice(2).map((s) => post(transfer(s, 2, 1, 500))));
  others.forEach((r, idx) => {
    assert.equal(r.body.decision, 'APPROVE');
    assert.equal(r.body.facts['counterparty.confirmed_fraud'], false);
    assert.equal(r.body.balance_after, (idx + 3) * 10000 - 500);
  });
});

// ============================================================================================
// 4. PARSER HARDENING CHECKS (offline key/cur/comparison fixes)
// ============================================================================================
test('parser distinguishes device vs customer keys, cur=true vs false, and >= / <=', () => {
  const p1 = parseRuleText('If the number of earlier logins of the same device that failed in the 30 minutes before this event is 3 or more, hold it as an account takeover, and keep checking the rest.');
  assert.equal(p1.when.fact, 'f.dev_fail_30m');

  const p2 = parseRuleText('If the number of earlier logins of the same customer that failed in the 30 minutes before this event is 3 or more, hold it as an account takeover, and keep checking the rest.');
  assert.equal(p2.when.fact, 'f.failed_logins_30m');

  const p3 = parseRuleText('If the number of different sender accounts among earlier transfers to the same payee in the 60 minutes before this event (the current event does not count) is 3 or more, decline it as mule activity, and keep checking the rest.');
  assert.equal(p3.when.fact, 'f.payers_60m');

  const p4 = parseRuleText('If the number of different sender accounts among earlier transfers to the same payee in the 60 minutes before this event (the current event also counts if it qualifies) is 3 or more, decline it as mule activity, and keep checking the rest.');
  assert.equal(p4.when.fact, 'f.senders_to_cp_60m');

  const p5 = parseRuleText('If the amount is greater than or equal to 50000 Taka, hold it as an account takeover, and keep checking the rest.');
  assert.deepEqual(p5.when, { fact: 'event.amount', op: 'gte', value: 50000 });

  const p6 = parseRuleText('If the amount is less than or equal to 100 Taka, hold it as card testing, and keep checking the rest.');
  assert.deepEqual(p6.when, { fact: 'event.amount', op: 'lte', value: 100 });
});

// ============================================================================================
// 8. FUZZ TEST: hostile / bizarre inputs must NEVER produce 5xx or invalid JSON
// ============================================================================================
test('fuzz: random malformed / type-confused payloads never crash or return 5xx', async () => {
  const s = await night();
  const base = transfer(s, 2, 1, 100);
  const nasty = [
    '', '   ', '{', '}', '[]', '123', '"hi"', 'true', 'null',
    JSON.stringify({}),
    JSON.stringify({ session_id: s, seq: 0, type: 'TRANSFER', ts: iso(1), received_at: iso(1) }),
    JSON.stringify({ ...base, seq: '2' }),
    JSON.stringify({ ...base, seq: 1.5 }),
    JSON.stringify({ ...base, seq: -1 }),
    JSON.stringify({ ...base, amount: 1e30 }),
    JSON.stringify({ ...base, amount: NaN }),
    JSON.stringify({ ...base, customer: null }),
    JSON.stringify({ ...base, customer: [] }),
    JSON.stringify({ ...base, customer: { ...base.customer, segment: 'VIP' } }),
    JSON.stringify({ ...base, customer: { ...base.customer, age_band: '99+' } }),
    JSON.stringify({ ...base, customer: { ...base.customer, avg_monthly_out: -1 } }),
    JSON.stringify({ ...base, counterparty: null }),
    JSON.stringify({ ...base, counterparty: { ...base.counterparty, first_seen: '2026-02-30' } }),
    JSON.stringify({ ...base, memo: 12345 }),
    JSON.stringify({ ...base, ts: '2026-02-29T10:00:00+06:00' }), // 2026 is not a leap year!
    JSON.stringify({ ...base, received_at: 'invalid' }),
    JSON.stringify(ev(s, 2, 1, 'LOGIN', { customer: cust(), device_id: 'D-1', geo: 'Dhaka', success: 'true' })),
    JSON.stringify(ev(s, 2, 1, 'CARD_TXN', { customer: cust(), account_id: 'A-1', amount: 100, card_id: 'C', merchant: { id: 'M', category: 'G', country: 'BD' }, entry_mode: 'TAP' })),
    JSON.stringify(ev(s, 2, 1, 'ANALYST_VERDICT', { ref_seq: 1, verdict: 'MAYBE' })),
    JSON.stringify(ev(s, 2, 1, 'ANALYST_VERDICT', { ref_seq: 0, verdict: 'FRAUD' })),
    JSON.stringify(ev(s, 2, 1, 'RULES_UPDATE', { rules: null })),
  ];
  for (const payload of nasty) {
    const r = await post(payload);
    assert.ok(r.status >= 400 && r.status < 500, `expected 4xx for ${payload.slice(0, 60)}, got ${r.status}`);
    assert.equal(typeof r.body?.error, 'string');
  }
  // Session must still be completely clean: seq 2 still available!
  const ok = await post(base);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.decision, 'APPROVE');
});
