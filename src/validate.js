// Request validation. Returns an error code string (MISSING_FIELD, INVALID_FIELD, UNKNOWN_TYPE)
// or null when the event is structurally valid. Session-dependent checks live in sessions.js.
import { parseTs, parseDateDays } from './time.js';
import {
  EVENT_TYPES, RAILS, SEGMENTS, AGE_BANDS, ENTRY_MODES, VERDICTS,
} from './constants.js';

class Bad extends Error {
  constructor(code) { super(code); this.code = code; }
}
const MISSING = () => new Bad('MISSING_FIELD');
const INVALID = () => new Bad('INVALID_FIELD');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => typeof v === 'number' && Number.isSafeInteger(v);

// "need" = required and non-null, otherwise MISSING_FIELD.
function need(o, k) {
  const v = o[k];
  if (v === undefined || v === null) throw MISSING();
  return v;
}
const str = (o, k) => { const v = need(o, k); if (typeof v !== 'string') throw INVALID(); return v; };
const int = (o, k, min) => {
  const v = need(o, k);
  if (!isInt(v) || (min !== undefined && v < min)) throw INVALID();
  return v;
};
const bool = (o, k) => { const v = need(o, k); if (typeof v !== 'boolean') throw INVALID(); return v; };
const oneOf = (o, k, set) => { const v = str(o, k); if (!set.has(v)) throw INVALID(); return v; };
const ts = (o, k) => { const v = str(o, k); if (parseTs(v) === null) throw INVALID(); return v; };
const obj = (o, k) => { const v = need(o, k); if (!isObj(v)) throw INVALID(); return v; };
const optStr = (o, k) => { const v = o[k]; if (v !== undefined && v !== null && typeof v !== 'string') throw INVALID(); };

function customer(ev) {
  const c = obj(ev, 'customer');
  str(c, 'id');
  oneOf(c, 'segment', SEGMENTS);
  oneOf(c, 'age_band', AGE_BANDS);
  int(c, 'account_age_days', 0);
  int(c, 'last_active_days', 0);
  int(c, 'avg_monthly_out', 0);
  str(c, 'home_geo');
}

const money = (ev) => { str(ev, 'account_id'); int(ev, 'amount', 1); };

// Per-type field checks, in the order the statement lists them.
const CHECKS = {
  SESSION_START(ev) {
    const c = obj(ev, 'config');
    ts(c, 'night_start');
    ts(c, 'night_end');
    int(c, 'hold_capacity_per_hour', 0);
    int(c, 'gap_timeout_ms', 0);
    const accts = need(c, 'accounts');
    if (!Array.isArray(accts)) throw INVALID();
    for (const a of accts) {
      if (!isObj(a)) throw INVALID();
      str(a, 'account_id');
      str(a, 'customer_id');
      int(a, 'balance');
    }
    obj(c, 'rules');
  },
  SESSION_END() {},
  RULES_UPDATE(ev) { obj(ev, 'rules'); },
  LOGIN(ev) { customer(ev); str(ev, 'device_id'); str(ev, 'geo'); bool(ev, 'success'); },
  DEVICE_CHANGE(ev) { customer(ev); str(ev, 'old_device_id'); str(ev, 'new_device_id'); },
  SIM_SWAP(ev) { customer(ev); },
  PASSWORD_RESET(ev) { customer(ev); str(ev, 'device_id'); str(ev, 'method'); },
  BENEFICIARY_ADD(ev) {
    customer(ev);
    const b = obj(ev, 'beneficiary');
    str(b, 'account_id'); str(b, 'bank'); str(b, 'name');
  },
  TRANSFER(ev) {
    customer(ev); money(ev);
    oneOf(ev, 'rail', RAILS);
    str(ev, 'device_id'); str(ev, 'geo');
    const cp = obj(ev, 'counterparty');
    str(cp, 'account_id'); str(cp, 'bank'); str(cp, 'name');
    // first_seen: key must exist; value is a date or null
    if (!('first_seen' in cp)) throw MISSING();
    if (cp.first_seen !== null && (typeof cp.first_seen !== 'string' || parseDateDays(cp.first_seen) === null)) throw INVALID();
    optStr(ev, 'memo');
  },
  MFS_CASHOUT(ev) { customer(ev); money(ev); str(ev, 'agent_id'); str(ev, 'geo'); optStr(ev, 'memo'); },
  CARD_TXN(ev) {
    customer(ev); money(ev);
    str(ev, 'card_id');
    const m = obj(ev, 'merchant');
    str(m, 'id'); str(m, 'category'); str(m, 'country');
    oneOf(ev, 'entry_mode', ENTRY_MODES);
  },
  BILL_PAY(ev) { customer(ev); money(ev); str(ev, 'biller_category'); },
  SALARY_CREDIT(ev) { customer(ev); money(ev); str(ev, 'source'); },
  REMITTANCE_IN(ev) { customer(ev); money(ev); str(ev, 'source_country'); },
  ANALYST_VERDICT(ev) { int(ev, 'ref_seq', 1); oneOf(ev, 'verdict', VERDICTS); },
};

export function validateEvent(ev) {
  try {
    str(ev, 'session_id');
    const seq = need(ev, 'seq');
    if (!isInt(seq) || seq < 1) throw INVALID();
    const type = str(ev, 'type');
    if (!EVENT_TYPES.has(type)) return 'UNKNOWN_TYPE';
    ts(ev, 'ts');
    ts(ev, 'received_at');
    CHECKS[type](ev);
    return null;
  } catch (e) {
    if (e instanceof Bad) return e.code;
    throw e;
  }
}
