// Replays the official practice night (Night_Watch_Night_0.json) against an in-process server.
// Delivery order: as listed in the file; deliveries of an "ooo" wave are sent concurrently in
// the wave's `order`, with a tiny stagger.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleDecide, _resetSessions } from '../src/sessions.js';

const night = JSON.parse(readFileSync(new URL('../Night_Watch_Night_0.json', import.meta.url), 'utf8'));

// In-process call of the same function the HTTP route uses (keeps the test fast and offline).
const post = (ev) => handleDecide(JSON.stringify(ev));

// Compare only the fields the grader checks.
function check(actual, d) {
  assert.equal(actual.status, d.status, `status of seq ${d.event.seq}`);
  for (const k of ['decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after', 'facts']) {
    if (k in d.body) assert.deepEqual(actual.body[k], d.body[k], `${k} of seq ${d.event.seq}`);
  }
}

test('Night 0 replay', async () => {
  _resetSessions();
  const ds = night.deliveries;
  let i = 0;
  while (i < ds.length) {
    if (ds[i].wave === 'ooo') {
      const block = [];
      while (i < ds.length && ds[i].wave === 'ooo') block.push(ds[i++]);
      const order = night.waves.find((w) => w.kind === 'ooo').order;
      const bySeq = new Map(block.map((d) => [d.event.seq, d]));
      const results = await Promise.all(order.map((seq, k) => new Promise((resolve) => {
        setTimeout(async () => resolve([bySeq.get(seq), await post(bySeq.get(seq).event)]), k * 30);
      })));
      for (const [d, actual] of results) check(actual, d);
    } else {
      const d = ds[i++];
      check(await post(d.event), d);
    }
  }
});
