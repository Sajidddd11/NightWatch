// Manual smoke test of the real HTTP layer (not part of `npm test`).
// Usage: node tests/http_smoke.mjs [baseUrl]   (without argument it starts a local server)
import { readFileSync } from 'node:fs';
import { createServer } from '../src/server.js';

let base = process.argv[2];
let server;
if (!base) {
  server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
}
const night = JSON.parse(readFileSync(new URL('../Night_Watch_Night_0.json', import.meta.url), 'utf8'));
const j = async (path, init) => { const r = await fetch(base + path, init); return [r.status, await r.json()]; };

console.log('health', await j('/health'));
console.log('404', await j('/nope'));
console.log('405', await j('/decide'));
console.log('bad json', await j('/decide', { method: 'POST', body: '{x' }));
let bad = 0;
const sess = night.deliveries.filter((d) => d.wave === 'seq');
for (const d of night.deliveries) {
  const ev = { ...d.event, session_id: 'S-http-' + (process.argv[3] || 'x') };
  const [status, body] = await j('/decide', { method: 'POST', body: JSON.stringify(ev) });
  const ok = status === d.status && body.decision === d.body.decision && JSON.stringify(body.reason_codes) === JSON.stringify(d.body.reason_codes);
  if (!ok) { bad++; console.log('MISMATCH seq', ev.seq, status, body); }
}
console.log(bad === 0 ? `Night 0 OK (${night.deliveries.length} events, ${sess.length} sequential)` : `${bad} mismatches`);
server?.close();
