// End-to-end HTTP smoke + live verification test.
// Usage: node tests/http_smoke.mjs [baseUrl] [sessionSuffix]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from '../src/server.js';

let base = process.argv[2];
let server;
if (!base) {
  server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
}
base = base.replace(/\/$/, '');
const tag = process.argv[3] || `${Date.now()}`;
const night = JSON.parse(readFileSync(new URL('../Night_Watch_Night_0.json', import.meta.url), 'utf8'));

const j = async (path, init) => {
  const t0 = Date.now();
  const r = await fetch(base + path, init);
  return { status: r.status, body: await r.json(), ms: Date.now() - t0 };
};

// 1. Basic HTTP endpoints
const h = await j('/health');
assert.equal(h.status, 200);
assert.deepEqual(h.body, { status: 'ok' });
console.log('health OK', h.ms, 'ms');

assert.equal((await j('/nope')).status, 404);
assert.equal((await j('/decide')).status, 405);
assert.deepEqual((await j('/decide', { method: 'POST', body: '{x' })).body, { error: 'MALFORMED_JSON' });
console.log('404/405/MALFORMED_JSON OK');

// 2. Full Night 0 replay INCLUDING out-of-order wave (4 before 3) + field-by-field assertion
const s0 = `S-n0-${tag}`;
const check = (actual, d) => {
  assert.equal(actual.status, d.status, `status seq ${d.event.seq}`);
  for (const k of ['decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after', 'facts']) {
    if (k in d.body) assert.deepEqual(actual.body[k], d.body[k], `${k} seq ${d.event.seq}`);
  }
};
const ds = night.deliveries;
let i = 0;
while (i < ds.length) {
  if (ds[i].wave === 'ooo') {
    const block = [];
    while (i < ds.length && ds[i].wave === 'ooo') block.push(ds[i++]);
    const order = night.waves.find((w) => w.kind === 'ooo').order;
    const bySeq = new Map(block.map((d) => [d.event.seq, d]));
    const rs = await Promise.all(order.map((seq, k) => new Promise((resolve) => {
      setTimeout(async () => {
        const d = bySeq.get(seq);
        const res = await j('/decide', { method: 'POST', body: JSON.stringify({ ...d.event, session_id: s0 }) });
        resolve([d, res]);
      }, k * 40);
    })));
    for (const [d, res] of rs) {
      check(res, d);
      console.log(`  seq ${d.event.seq} (ooo) OK ${res.ms} ms`);
    }
  } else {
    const d = ds[i++];
    const res = await j('/decide', { method: 'POST', body: JSON.stringify({ ...d.event, session_id: s0 }) });
    check(res, d);
    console.log(`  seq ${d.event.seq} (${d.event.type}) OK ${res.ms} ms`);
  }
}
console.log('Night 0 full OOO replay OK');

// 3. 30-request concurrency burst over real HTTP
const sBurst = `S-burst-${tag}`;
const t0 = Date.parse('2026-12-10T22:30:00+06:00');
const iso = (m) => `${new Date(t0 + m * 60000 + 6 * 3600000).toISOString().slice(0, 19)}+06:00`;
const st = await j('/decide', {
  method: 'POST',
  body: JSON.stringify({
    session_id: sBurst, seq: 1, type: 'SESSION_START', ts: iso(0), received_at: iso(0),
    config: {
      night_start: iso(0), night_end: iso(300), hold_capacity_per_hour: 5, gap_timeout_ms: 1500,
      accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 10000 }],
      rules: {
        version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [{
          id: 'R-FAIL-DEV', priority: 10, enabled: true,
          text: 'If the number of earlier logins of the same device that failed in the 30 minutes before this event is 3 or more, hold it as an account takeover, and keep checking the rest.',
        }],
      },
    },
  }),
});
assert.equal(st.status, 200);
console.log('burst SESSION_START OK', st.ms, 'ms');

const bStart = Date.now();
const burst = await Promise.all(Array.from({ length: 30 }, (_, k) => j('/decide', {
  method: 'POST',
  body: JSON.stringify({
    session_id: sBurst, seq: 2 + k, type: 'TRANSFER', ts: iso(1 + k), received_at: iso(1 + k),
    customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35', account_age_days: 500, last_active_days: 1, avg_monthly_out: 30000, home_geo: 'Dhaka' },
    account_id: 'A-1', amount: 1000, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka',
    counterparty: { account_id: 'X-9', bank: 'EBL', name: 'Test', first_seen: null },
  }),
})));
const approved = burst.filter((r) => r.body.decision === 'APPROVE');
const insuff = burst.filter((r) => r.body.reason_codes?.[0] === 'INSUFFICIENT_FUNDS');
assert.equal(approved.length, 10);
assert.equal(insuff.length, 20);
assert.equal(approved[0].body.facts['f.dev_fail_30m'], 0);
console.log(`30-request HTTP burst OK in ${Date.now() - bStart} ms (10 APPROVE, 20 INSUFFICIENT_FUNDS, f.dev_fail_30m verified)`);

server?.close();
