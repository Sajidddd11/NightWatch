// Fact resolution: event.<path>, built-in facts, and f.<feature>.
// resolveFact returns undefined for "missing" (absent, null, or not defined by the table).
import { MONEY_OUT } from './constants.js';
import { computeFeature, FEATURES } from './features.js';
import { dhakaHour, dhakaDay, parseDateDays } from './time.js';

/**
 * ctx = { session, ev, t, balance, cache }
 *   session  night state (history, fraudPayees ...)
 *   ev       the current event (raw JSON)
 *   t        its ts in epoch seconds
 *   balance  available balance of ev.account_id just before this event (money-out only)
 */
export function makeCtx(session, ev, t, balance) {
  return { session, ev, t, balance, cache: new Map() };
}

function eventPath(ev, path) {
  let v = ev;
  for (const p of path.split('.')) {
    if (v === null || typeof v !== 'object' || Array.isArray(v) || !Object.hasOwn(v, p)) return undefined;
    v = v[p];
  }
  return v === null ? undefined : v;
}

function builtin(name, ctx) {
  const { ev, t, session } = ctx;
  const isOut = MONEY_OUT.has(ev.type);
  switch (name) {
    case 'account.balance':
      return isOut ? ctx.balance : undefined;
    case 'txn.hour':
      return isOut ? dhakaHour(t) : undefined;
    case 'txn.geo_is_home':
      return isOut && typeof ev.geo === 'string' ? ev.geo === ev.customer.home_geo : undefined;
    case 'txn.amount_pct_of_monthly_avg': {
      if (!isOut) return undefined;
      const avg = BigInt(Math.max(1, ev.customer.avg_monthly_out));
      return Number((BigInt(ev.amount) * 100n) / avg); // floor for non-negative values
    }
    case 'counterparty.is_new':
      return ev.type === 'TRANSFER' ? ev.counterparty.first_seen === null : undefined;
    case 'counterparty.first_seen_days': {
      if (ev.type !== 'TRANSFER' || ev.counterparty.first_seen === null) return undefined;
      const d = parseDateDays(ev.counterparty.first_seen);
      return d === null ? undefined : dhakaDay(t) - d;
    }
    case 'counterparty.confirmed_fraud':
      return ev.type === 'TRANSFER' ? session.fraudPayees.has(ev.counterparty.account_id) : undefined;
    case 'counterparty.mins_since_beneficiary_add': {
      if (ev.type !== 'TRANSFER') return undefined;
      const h = session.history;
      for (let i = h.length - 1; i >= 0; i--) {
        const e = h[i].ev;
        if (e.type === 'BENEFICIARY_ADD' && e.customer.id === ev.customer.id
          && e.beneficiary.account_id === ev.counterparty.account_id) {
          return Math.floor((t - h[i].t) / 60);
        }
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

const EVENT_FIELDS = new Set([
  'event.type', 'event.amount', 'event.account_id',
  'event.customer.id', 'event.customer.segment', 'event.customer.age_band',
  'event.customer.account_age_days', 'event.customer.last_active_days',
  'event.customer.avg_monthly_out', 'event.customer.home_geo',
  'event.geo', 'event.device_id', 'event.rail', 'event.memo',
  'event.counterparty.account_id', 'event.counterparty.bank',
  'event.counterparty.name', 'event.counterparty.first_seen',
  'event.agent_id', 'event.card_id',
  'event.merchant.id', 'event.merchant.category', 'event.merchant.country',
  'event.entry_mode', 'event.biller_category',
  'event.source', 'event.source_country',
  'event.success', 'event.old_device_id', 'event.new_device_id', 'event.method',
  'event.beneficiary.account_id', 'event.beneficiary.bank', 'event.beneficiary.name',
  'event.ref_seq', 'event.verdict',
]);

const BUILTINS = new Set([
  'account.balance', 'txn.hour', 'txn.geo_is_home', 'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new', 'counterparty.first_seen_days', 'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
]);

/** True if the keyword is a built-in fact or a defined feature (i.e. reportable in `facts`). */
export function isKnownFact(name) {
  return BUILTINS.has(name) || FEATURES.has(name);
}

export function resolveFact(name, ctx) {
  if (ctx.cache.has(name)) return ctx.cache.get(name);
  let v;
  if (name.startsWith('event.')) v = EVENT_FIELDS.has(name) ? eventPath(ctx.ev, name.slice(6)) : undefined;
  else if (name.startsWith('f.')) v = computeFeature(name, ctx.ev, ctx.t, ctx.session.history);
  else v = builtin(name, ctx);
  ctx.cache.set(name, v);
  return v;
}
