import test from 'node:test';
import assert from 'node:assert/strict';
import { post, _resetSessions, start, ev, transfer, sid, cust, iso } from './helpers.js';

test.beforeEach(() => _resetSessions());

async function night(opts) {
  const s = sid();
  const r = await post(start(s, opts));
  assert.equal(r.status, 200);
  return s;
}

test('validation errors', async () => {
  const s = await night();
  const good = transfer(s, 2, 1, 100);
  const cases = [
    ['not json', '{oops', 400, 'MALFORMED_JSON'],
    ['array body', '[1]', 400, 'MALFORMED_JSON'],
    ['null body', 'null', 400, 'MALFORMED_JSON'],
    ['unknown type', { ...good, type: 'NOPE' }, 400, 'UNKNOWN_TYPE'],
    ['missing amount', (({ amount, ...r }) => r)(good), 400, 'MISSING_FIELD'],
    ['null amount', { ...good, amount: null }, 400, 'MISSING_FIELD'],
    ['float amount', { ...good, amount: 10.5 }, 400, 'INVALID_FIELD'],
    ['zero amount', { ...good, amount: 0 }, 400, 'INVALID_FIELD'],
    ['negative amount', { ...good, amount: -5 }, 400, 'INVALID_FIELD'],
    ['string amount', { ...good, amount: '100' }, 400, 'INVALID_FIELD'],
    ['bool amount', { ...good, amount: true }, 400, 'INVALID_FIELD'],
    ['unknown rail', { ...good, rail: 'SWIFT' }, 400, 'INVALID_FIELD'],
    ['bad timestamp', { ...good, ts: '2026-13-40T00:00:00+06:00' }, 400, 'INVALID_FIELD'],
    ['missing first_seen key', { ...good, counterparty: { account_id: 'X-9', bank: 'b', name: 'n' } }, 400, 'MISSING_FIELD'],
    ['unknown session', { ...good, session_id: 'nope' }, 400, 'UNKNOWN_SESSION'],
    ['unknown account', { ...good, account_id: 'A-404' }, 400, 'UNKNOWN_ACCOUNT'],
    ['unknown internal payee', { ...good, rail: 'INTERNAL', counterparty: { account_id: 'A-404', bank: 'b', name: 'n', first_seen: null } }, 400, 'UNKNOWN_ACCOUNT'],
  ];
  for (const [name, body, status, code] of cases) {
    const r = await post(body);
    assert.equal(r.status, status, name);
    assert.deepEqual(r.body, { error: code }, name);
  }
  // none of the 400s consumed seq 2: the valid event still goes through
  const ok = await post(good);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.decision, 'APPROVE');
  assert.equal(ok.body.balance_after, 99900);
});

test('duplicate returns the stored response, mismatch is 409', async () => {
  const s = await night({ balance: 1000 });
  const t = transfer(s, 2, 1, 400);
  const first = await post(t);
  const again = await post({ ...t, received_at: iso(9) }); // received_at is ignored
  assert.deepEqual(again, first);
  assert.equal(first.body.balance_after, 600); // not debited twice
  const bad = await post({ ...t, amount: 401 });
  assert.deepEqual(bad, { status: 409, body: { error: 'PAYLOAD_MISMATCH' } });
});

test('out of order: early event waits for the missing one', async () => {
  const s = await night({ balance: 1000 });
  const p3 = post(transfer(s, 3, 2, 700)); // arrives first
  await new Promise((r) => setTimeout(r, 30));
  const p2 = post(transfer(s, 2, 1, 600));
  const [r3, r2] = await Promise.all([p3, p2]);
  assert.equal(r2.body.decision, 'APPROVE'); // seq 2 processed first
  assert.equal(r2.body.balance_after, 400);
  assert.equal(r3.body.decision, 'DECLINE'); // seq 3 sees the balance left by seq 2
  assert.deepEqual(r3.body.reason_codes, ['INSUFFICIENT_FUNDS']);
});

test('lost event: gap timeout gives up the slot, late copy is STALE_SEQ', async () => {
  const s = await night({ balance: 1000, gap: 100 });
  const t0 = Date.now();
  const r3 = await post(transfer(s, 3, 2, 100)); // seq 2 never comes
  assert.equal(r3.status, 200);
  assert.ok(Date.now() - t0 >= 90, 'waited for the gap timeout');
  const late = await post(transfer(s, 2, 1, 100));
  assert.deepEqual(late, { status: 409, body: { error: 'STALE_SEQ' } });
});

test('30 simultaneous withdrawals never overdraw', async () => {
  const s = await night({ balance: 10000 });
  const jobs = [];
  for (let i = 0; i < 30; i++) jobs.push(post(transfer(s, 2 + i, 1 + i, 1000)));
  const rs = await Promise.all(jobs);
  const approved = rs.filter((r) => r.body.decision === 'APPROVE');
  assert.equal(approved.length, 10);
  assert.equal(rs.filter((r) => r.body.reason_codes[0] === 'INSUFFICIENT_FUNDS').length, 20);
  assert.equal(rs[9].body.balance_after, 0);
  assert.equal(rs[29].body.balance_after, 0);
});

test('hold capacity: third hold in the same hour becomes APPROVE', async () => {
  const s = await night({ hold: 2, rules: ['If the amount is 1 or more, hold it as an account takeover, and keep checking the rest.'] });
  const r = [];
  for (let i = 0; i < 3; i++) r.push(await post(transfer(s, 2 + i, 1 + i, 100)));
  assert.deepEqual(r.map((x) => x.body.decision), ['HOLD', 'HOLD', 'APPROVE']);
  assert.deepEqual(r[2].body.reason_codes, ['HOLD_CAPACITY_EXCEEDED']);
  assert.deepEqual(r[2].body.matched_rules, ['R-1']);
  assert.equal(r[2].body.balance_after, 100000 - 300);
  // next hour (ts 22:30 + 60m = 23:30 is another clock hour than 22:xx)
  const later = await post(transfer(s, 5, 70, 100));
  assert.equal(later.body.decision, 'HOLD');
});

test('freeze: decline + freeze, then ACCOUNT_FROZEN; credits still land', async () => {
  const s = await night({ rules: ['If the amount is 5000 Taka or more, then decline it as mule activity, freeze the account, and don\'t check any further rules.'] });
  const d = await post(transfer(s, 2, 1, 6000));
  assert.equal(d.body.decision, 'DECLINE');
  assert.deepEqual(d.body.actions, [{ type: 'FREEZE', account_id: 'A-1' }]);
  assert.equal(d.body.balance_after, 100000);
  const f = await post(transfer(s, 3, 2, 10));
  assert.deepEqual(f.body.reason_codes, ['ACCOUNT_FROZEN']);
  assert.deepEqual(f.body.matched_rules, []);
  const cr = await post(ev(s, 4, 3, 'SALARY_CREDIT', { customer: cust(), account_id: 'A-1', amount: 500, source: 'ACME' }));
  assert.equal(cr.body.decision, 'APPROVE');
  assert.equal(cr.body.balance_after, 100500);
});

test('analyst verdicts: release, capture + internal credit, confirmed fraud payee', async () => {
  const hold = 'If the amount is 1 or more, hold it as an account takeover, and keep checking the rest.';
  const s = await night({ rules: [hold], balance: 1000 });
  const internal = { account_id: 'A-2', bank: 'Byte City Bank', name: 'Self', first_seen: '2026-12-01' };
  const h1 = await post(transfer(s, 2, 1, 300, { rail: 'INTERNAL', counterparty: internal }));
  assert.equal(h1.body.balance_after, 700);
  const v1 = await post(ev(s, 3, 2, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'LEGIT' }));
  assert.equal(v1.body.decision, 'ACK');
  // receiver got the money: send A-2 something and watch its balance
  const h2 = await post(transfer(s, 4, 3, 100, { customer: cust('C-2'), account_id: 'A-2', counterparty: { account_id: 'X-1', bank: 'b', name: 'n', first_seen: null } }));
  assert.equal(h2.body.balance_after, 200); // 300 credited - 100 reserved
  // FRAUD on an open hold releases the reservation
  const v2 = await post(ev(s, 5, 4, 'ANALYST_VERDICT', { ref_seq: 4, verdict: 'FRAUD' }));
  assert.equal(v2.body.decision, 'ACK');
  const probe = await post(transfer(s, 6, 5, 1, { customer: cust('C-2'), account_id: 'A-2', counterparty: { account_id: 'X-1', bank: 'b', name: 'n', first_seen: null } }));
  assert.equal(probe.body.balance_after, 299);
  // a second verdict on a resolved hold changes nothing
  await post(ev(s, 7, 6, 'ANALYST_VERDICT', { ref_seq: 4, verdict: 'FRAUD' }));
  const probe2 = await post(transfer(s, 8, 7, 1, { customer: cust('C-2'), account_id: 'A-2', counterparty: { account_id: 'X-1', bank: 'b', name: 'n', first_seen: null } }));
  assert.equal(probe2.body.balance_after, 298);
});

test('confirmed_fraud fact after a FRAUD verdict, whatever the decision was', async () => {
  const rule = 'If the payee has been confirmed as a fraudster, decline it as mule activity and keep checking the rest.';
  const s = await night({ rules: [rule] });
  const first = await post(transfer(s, 2, 1, 100));
  assert.equal(first.body.decision, 'APPROVE');
  assert.equal(first.body.facts['counterparty.confirmed_fraud'], false);
  await post(ev(s, 3, 2, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
  const second = await post(transfer(s, 4, 3, 100));
  assert.equal(second.body.decision, 'DECLINE');
  assert.deepEqual(second.body.matched_rules, ['R-1']);
});

test('RULES_UPDATE replaces the ruleset; features see earlier history', async () => {
  const s = await night();
  await post(transfer(s, 2, 1, 100));
  await post(transfer(s, 3, 2, 100));
  const upd = ev(s, 4, 3, 'RULES_UPDATE', {
    rules: { version: 'R-2', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [{ id: 'R-9', priority: 1, enabled: true, text: 'If the account has already sent 2 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 15 minutes before this one, hold it as an account takeover, and keep checking the rest.' }] },
  });
  assert.equal((await post(upd)).body.decision, 'ACK');
  const r = await post(transfer(s, 5, 4, 100));
  assert.equal(r.body.decision, 'HOLD');
  assert.equal(r.body.facts['f.out_count_15m'], 2);
});

test('hour in facts uses the Dhaka clock', async () => {
  const s = await night({ rules: ['If the hour is 22 or more, hold it as an account takeover, and keep checking the rest.'] });
  const r = await post(transfer(s, 2, 1, 100));
  assert.equal(r.body.facts['txn.hour'], 22);
  assert.equal(r.body.decision, 'HOLD');
  void iso;
});
