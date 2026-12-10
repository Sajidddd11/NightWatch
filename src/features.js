// Feature table (Rule Language §2). Each feature is one row of data; a single generic
// evaluator computes them. Reading this file = reading the keyword table.
//
// Spec fields:
//   types   event types that qualify
//   key     what must be shared with the current event: account | customer | card | device | payee
//   win     window in minutes, [t-win, t] inclusive (omit for "latest earlier event" features)
//   cur     true if the current event also counts when it qualifies
//   where   extra filter on a past event
//   agg     count | sum | max | distinct | latest | mins
//   val     value extractor (sum/max/distinct/latest)
//   dflt    value when nothing counts (0 for counts/sums; undefined = missing)
const OUT = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];
const KEYS = {
  account: (e) => e.account_id,
  customer: (e) => e.customer?.id,
  card: (e) => e.card_id,
  device: (e) => e.device_id,
  payee: (e) => e.counterparty?.account_id,
};
const amount = (e) => e.amount;

export const FEATURES = new Map();
const def = (name, spec) => FEATURES.set(`f.${name}`, spec);

// --- counts -------------------------------------------------------------
const count = (types, key, win, where) => ({ types, key, win, where, agg: 'count', dflt: 0 });
for (const n of [10, 15, 20, 25, 30]) def(`out_count_${n}m`, count(OUT, 'account', n));
def('out_cnt_60m', count(OUT, 'account', 60));
def('bills_20m', count(['BILL_PAY'], 'account', 20));
def('card_30m', count(['CARD_TXN'], 'card', 30));
def('card_cnt_5m', count(['CARD_TXN'], 'card', 5));
def('card_count_10m', count(['CARD_TXN'], 'card', 10));
def('card_txn_15m', count(['CARD_TXN'], 'card', 15));
def('cash_count_60m', count(['MFS_CASHOUT'], 'customer', 60));
def('cashouts_10m', count(['MFS_CASHOUT'], 'account', 10));
def('dev_big_60m', count(['TRANSFER', 'MFS_CASHOUT'], 'device', 60, (e) => e.amount >= 10000));
def('dev_fail_30m', count(['LOGIN'], 'device', 30, (e) => e.success === false));
def('failed_25m', count(['LOGIN'], 'customer', 25, (e) => e.success === false));
for (const n of [20, 30, 45, 60]) def(`failed_logins_${n}m`, count(['LOGIN'], 'customer', n, (e) => e.success === false));
def('small_card_10m', count(['CARD_TXN'], 'card', 10, (e) => e.amount <= 100));

// --- sums ---------------------------------------------------------------
const sum = (types, key, win, cur, where) => ({ types, key, win, cur, where, agg: 'sum', val: amount, dflt: 0 });
for (const n of [15, 30, 60, 90]) def(`out_sum_${n}m`, sum(OUT, 'account', n));
def('out_sum_30m_inc', sum(OUT, 'account', 30, true));
def('cust_amt_60m', sum(['TRANSFER', 'LOGIN'], 'customer', 60));
def('out_new_sum_90m', sum(['TRANSFER'], 'account', 90, false, (e) => e.counterparty?.first_seen == null));

// --- max ----------------------------------------------------------------
const max = (types, key, win, cur) => ({ types, key, win, cur, agg: 'max', val: amount });
def('card_max_120m', max(['CARD_TXN'], 'card', 120, true));
def('card_max_30m', max(['CARD_TXN'], 'card', 30));
def('cash_max_45m', max(['MFS_CASHOUT'], 'account', 45));
def('tr_max_60m', max(['TRANSFER'], 'account', 60));

// --- distinct counts (type-sensitive) -----------------------------------
const distinct = (types, key, win, cur, val) => ({ types, key, win, cur, agg: 'distinct', val, dflt: 0 });
const agentId = (e) => e.agent_id;
const accountId = (e) => e.account_id;
def('agents_90m', distinct(['MFS_CASHOUT'], 'account', 90, true, agentId));
def('cp_senders_30m', distinct(['TRANSFER'], 'payee', 30, true, accountId));
def('senders_15m', distinct(['TRANSFER'], 'payee', 15, true, accountId));
def('senders_to_cp_60m', distinct(['TRANSFER'], 'payee', 60, true, accountId));
def('payers_60m', distinct(['TRANSFER'], 'payee', 60, false, accountId));
def('dev_people_60m', distinct(['LOGIN', 'TRANSFER'], 'device', 60, false, (e) => e.customer?.id));
def('devices_60m', distinct(['LOGIN'], 'customer', 60, false, (e) => e.device_id));

// --- latest earlier event: value or minutes since ------------------------
const latest = (types, key, val, where) => ({ types, key, where, agg: 'latest', val });
const since = (types, key, where) => ({ types, key, where, agg: 'mins' });
def('last_memo', latest(['TRANSFER'], 'account', (e) => e.memo));
def('last_out_memo', latest(['TRANSFER', 'MFS_CASHOUT'], 'account', (e) => e.memo));
def('last_reset_method', latest(['PASSWORD_RESET'], 'customer', (e) => e.method));
def('new_device', latest(['DEVICE_CHANGE'], 'customer', (e) => e.new_device_id));
def('mins_since_device_change', since(['DEVICE_CHANGE'], 'customer'));
def('mins_since_fail', since(['LOGIN'], 'customer', (e) => e.success === false));
def('mins_since_login', since(['LOGIN'], 'customer', (e) => e.success === true));
def('mins_since_out', since(OUT, 'account'));
def('mins_since_reset', since(['PASSWORD_RESET'], 'customer'));
def('mins_since_sim_swap', since(['SIM_SWAP'], 'customer'));

/**
 * Compute one feature for the current event.
 * history: processed events in seq order [{ev, t}], NOT including the current event.
 * Returns a value, or undefined when the feature is missing.
 */
export function computeFeature(name, cur, t, history) {
  const spec = FEATURES.get(name);
  if (!spec) return undefined;
  const keyOf = KEYS[spec.key];
  const k = keyOf(cur);
  if (k === undefined || k === null) return undefined; // current event has no value at the key

  const lo = spec.win === undefined ? -Infinity : t - spec.win * 60;
  const typeOk = (e) => spec.types.includes(e.type) && (!spec.where || spec.where(e));
  const rows = []; // events that count, in seq order
  for (const h of history) {
    if (h.t < lo || h.t > t) continue;
    if (!typeOk(h.ev) || keyOf(h.ev) !== k) continue;
    rows.push(h);
  }
  if (spec.cur && typeOk(cur)) rows.push({ ev: cur, t });

  switch (spec.agg) {
    case 'count':
      return rows.length;
    case 'sum': {
      let s = 0;
      for (const r of rows) { const v = spec.val(r.ev); if (typeof v === 'number') s += v; }
      return s;
    }
    case 'max': {
      let m;
      for (const r of rows) { const v = spec.val(r.ev); if (typeof v === 'number' && (m === undefined || v > m)) m = v; }
      return m;
    }
    case 'distinct': {
      const seen = new Set();
      for (const r of rows) {
        const v = spec.val(r.ev);
        if (v !== undefined && v !== null) seen.add(`${typeof v}:${v}`);
      }
      return seen.size;
    }
    case 'latest': {
      if (rows.length === 0) return undefined;
      const v = spec.val(rows[rows.length - 1].ev);
      return v === null ? undefined : v;
    }
    case 'mins': {
      if (rows.length === 0) return undefined;
      return Math.floor((t - rows[rows.length - 1].t) / 60);
    }
    default:
      return undefined;
  }
}
