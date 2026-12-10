// Helpers to build valid events for tests.
import { handleDecide, _resetSessions } from '../src/sessions.js';

export const post = (ev) => handleDecide(typeof ev === 'string' ? ev : JSON.stringify(ev));
export { _resetSessions };

const T0 = Date.parse('2026-12-10T22:30:00+06:00');
export const iso = (min) => {
  // minute offset from the start of the night, rendered in +06:00
  const d = new Date(T0 + min * 60000 + 6 * 3600000);
  return `${d.toISOString().slice(0, 19)}+06:00`;
};

export const cust = (id = 'C-1', over = {}) => ({
  id, segment: 'SALARIED', age_band: '26-35', account_age_days: 1000, last_active_days: 1,
  avg_monthly_out: 30000, home_geo: 'Rajshahi', ...over,
});

let counter = 0;
export const sid = () => `S-test-${++counter}`;

export function start(session, { rules = [], balance = 100000, accounts, hold = 5, gap = 1500, dflt } = {}) {
  return {
    session_id: session, seq: 1, type: 'SESSION_START', ts: iso(0), received_at: iso(0),
    config: {
      night_start: iso(0), night_end: iso(400), hold_capacity_per_hour: hold, gap_timeout_ms: gap,
      accounts: accounts || [{ account_id: 'A-1', customer_id: 'C-1', balance }, { account_id: 'A-2', customer_id: 'C-2', balance: 0 }],
      rules: {
        version: 'R-1', default: dflt || { decision: 'APPROVE', reason: 'NONE' },
        rules: rules.map((text, i) => ({ id: `R-${i + 1}`, priority: (i + 1) * 10, enabled: true, text })),
      },
    },
  };
}

export const ev = (session, seq, min, type, rest = {}) => ({
  session_id: session, seq, type, ts: iso(min), received_at: iso(min), ...rest,
});

export const transfer = (session, seq, min, amount, over = {}) => ev(session, seq, min, 'TRANSFER', {
  customer: cust(), account_id: 'A-1', amount, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka',
  counterparty: { account_id: 'X-9', bank: 'Eastern Bank', name: 'Rakib', first_seen: null },
  ...over,
});
