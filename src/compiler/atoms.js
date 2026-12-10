// Atom recognition: turn one clause of a rule text ("the customer's SIM was swapped 60
// minutes ago or less") into one leaf {fact, op, value}.
//
// Strategy: (1) work out WHICH keyword of the table the clause talks about, by matching the
// words the desk uses for its meaning; (2) work out the comparison (op + value) from what is
// left of the clause. Anything unrecognised throws ParseError, so a wrong guess never slips by.
import { FEATURES } from '../features.js';
import { expandParens, itemValue, ENUM_WORDS } from './text.js';

export class ParseError extends Error { }

const num = (s) => Number(s);
const NUM = '(-?\\d+)';

// ---------------------------------------------------------------------------------------------
// Comparison: op + value from the clause text (after the fact phrase and windows are removed)
// ---------------------------------------------------------------------------------------------
const UNIT = '(?:taka|minutes?|times?|percent|%|hours?|days?|payments?|logins?|attempts?|transfers?|cash-?outs?|agents?|devices?|accounts?|senders?|payers?|customers?|people|persons?|cards?)?';
const AGO = '(?:\\s+(?:ago|before|old|since))?';

function typedValue(a, ctx) {
  let m;
  if ((m = /the string \u27e6q(\d+)\u27e7/.exec(a))) return { v: ctx.quotes[num(m[1])] };
  if ((m = /the number (-?\d+)/.exec(a))) return { v: num(m[1]) };
  if ((m = /\u27e6q(\d+)\u27e7/.exec(a))) return { v: ctx.quotes[num(m[1])] };
  if ((m = /\b(true|false)\b/.exec(a))) return { v: m[1] === 'true' };
  if (/\bnull\b/.test(a)) return { v: null };
  if ((m = new RegExp(`(?:^|\\s)${NUM}(?:\\s|$)`).exec(a))) return { v: num(m[1]) };
  for (const [w, val] of ENUM_WORDS) {
    if (new RegExp(`(?:^|[^a-z0-9_])${w.replace('+', '\\+')}(?:$|[^a-z0-9_+])`).test(a)) return { v: val };
  }
  return null;
}

/** Returns {op, value} or null. `kind` is 'num' | 'str' | 'bool' | 'any'. */
export function comparison(a, ctx, kind = 'any') {
  let m;
  if (/\bis (?:missing|null)(?: or (?:missing|null))?\b|\bhas no value\b|\bis absent\b/.test(a)) return { op: 'is_missing' };
  if ((m = /\u27e6l(\d+)\u27e7/.exec(a))) {
    const l = ctx.lists[num(m[1])];
    const op = { CONTAINS: 'contains_any', NONEOF: 'not_in', ONEOF: 'in' }[l.kind];
    return { op, value: l.items };
  }
  if (/\u27e6g[01]\u27e7/.test(a)) throw new ParseError('group placeholder inside atom');

  if ((m = /(?:is not equal to|is something other than|does not equal|is anything other than|is different from|differs from|is not)\s+(.*)$/.exec(a))) {
    const tv = typedValue(m[1], ctx);
    if (tv) return { op: 'neq', value: tv.v };
  }
  // numeric thresholds (check "greater/less than or equal to" BEFORE "equal to")
  if ((m = new RegExp(`${NUM}\\s*${UNIT}${AGO}\\s+or\\s+(?:more|greater|higher|above)`).exec(a))) return { op: 'gte', value: num(m[1]) };
  if ((m = new RegExp(`${NUM}\\s*${UNIT}${AGO}\\s+or\\s+(?:less|fewer|lower|below)`).exec(a))) return { op: 'lte', value: num(m[1]) };
  if ((m = new RegExp(`(?:at least|a minimum of|no less than|greater than or equal to|more than or equal to)\\s+${NUM}`).exec(a))) return { op: 'gte', value: num(m[1]) };
  if ((m = new RegExp(`(?:no more than|at most|a maximum of|less than or equal to|fewer than or equal to)\\s+${NUM}`).exec(a))) return { op: 'lte', value: num(m[1]) };
  if ((m = new RegExp(`(?:more than|greater than|exceeds?|higher than)\\s+${NUM}`).exec(a))) return { op: 'gt', value: num(m[1]) };
  if ((m = new RegExp(`(?:less than|fewer than|lower than)\\s+${NUM}`).exec(a))) return { op: 'lt', value: num(m[1]) };
  // equality
  if ((m = /\b(?:is|are|was|were|equals?|equal to|exactly)\s+(?:equal to\s+|exactly\s+)?(.*)$/.exec(a))) {
    const tv = typedValue(m[1], ctx);
    if (tv) return { op: 'eq', value: tv.v };
  }
  if (kind === 'str' || kind === 'any') {
    const tv = /\u27e6q\d+\u27e7/.test(a) ? typedValue(a, ctx) : null;
    if (tv) return { op: 'eq', value: tv.v };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Feature frame: "number of X ... in the N minutes before this one", "SIM swapped N minutes ago"
// ---------------------------------------------------------------------------------------------
const FILTER_TAG = {
  dev_big_60m: 'big', dev_fail_30m: 'failed', failed_25m: 'failed', failed_20m: 'failed',
  mins_since_fail: 'failed', mins_since_login: 'ok', small_card_10m: 'small', out_new_sum_90m: 'newpayee',
};
for (const n of [20, 30, 45, 60]) FILTER_TAG[`failed_logins_${n}m`] = 'failed';

const CATALOG = [...FEATURES.entries()].map(([fname, spec]) => ({
  fname,
  agg: spec.agg,
  key: spec.key,
  types: [...spec.types].sort().join(','),
  win: spec.win,
  cur: !!spec.cur,
  tag: FILTER_TAG[fname.slice(2)],
}));

function detectKey(t) {
  if (/\b(?:same|this|the) device\b|\bfrom the same device\b|\bon the same device\b/.test(t) && !/different devices/.test(t)) return 'device';
  if (/\b(?:same|this|the) card\b|\bby the (?:same )?card\b|\bon the (?:same )?card\b/.test(t)) return 'card';
  if (/\b(?:same|this) payee\b|\bto the (?:same )?payee\b|\bsame counterparty\b/.test(t)) return 'payee';
  if (/\b(?:same|this|the) customer\b|\bby the (?:same )?customer\b|\bcustomer'?s?\b/.test(t) && !/different customers/.test(t)) return 'customer';
  if (/\b(?:same|this|the) account\b|\bfrom (?:the |this )?(?:same )?account\b|\baccount'?s?\b/.test(t) && !/different (?:sender )?accounts/.test(t)) return 'account';
  return undefined;
}

function detectTypes(a) {
  const types = new Set();
  let t = a;
  if (/outgoing (?:payments?|transactions?|transfers?)|transfers?,? (?:mfs )?cash-?outs?,? card payments?(?:,)? (?:or|and) bill payments?|payments? out/.test(t)) {
    for (const x of ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']) types.add(x);
    t = t
      .replace(/outgoing (?:payments?|transactions?|transfers?)/g, ' ')
      .replace(/transfers?,? (?:mfs )?cash-?outs?,? card payments?(?:,)? (?:or|and) bill payments?/g, ' ');
  }
  if (/\blog(?:ged|ging|s)?[ -]?in|\blogins?\b|\bsign[- ]?ins?\b/.test(t)) types.add('LOGIN');
  if (/\btransfers?\b/.test(t)) types.add('TRANSFER');
  if (/cash(?:ed)?[ -]?outs?\b|\bmfs agents?\b|\bagents?\b/.test(t)) types.add('MFS_CASHOUT');
  if (/\bcard\b/.test(t)) types.add('CARD_TXN');
  if (/\bbill payments?\b|\bbills?\b/.test(t)) types.add('BILL_PAY');
  if (/password resets?|\bresets?\b/.test(t)) types.add('PASSWORD_RESET');
  if (/\bsim\b/.test(t)) types.add('SIM_SWAP');
  if (/device (?:was |is |has been |had been )?(?:changes?|changed|switch)|changed (?:their |the |his |her )?device|\bnew device\b/.test(t)) types.add('DEVICE_CHANGE');
  return [...types].sort().join(',');
}

/** Returns {fact, rest} where rest = clause text with the measuring phrases removed, or null. */
function featureFrame(a) {
  let t = a;
  let win;
  let m;
  // window: "in the 10 minutes before this one", "in the last 45 minutes"
  const w1 = /(?:\b(?:in|within|during|over|across)\s+)?\bthe\s+(?:(?:last|past|previous|preceding)\s+)?(\d+)\s+minutes?\s+(?:before|prior to|leading up to|preceding)\s+(?:this|the current|the)\s*(?:one|event|payment|transfer|cash-?out|transaction|request|card payment|bill payment)?/;
  const w2 = /\b(?:in|within|during|over|across)\s+the\s+(?:last|past|previous|preceding)\s+(\d+)\s+minutes?/;
  const w3 = /\b(\d+)\s+minutes?\s+(?:before|prior to)\s+(?:this|the current)\s*(?:one|event|payment|transfer|cash-?out|transaction)?/;
  for (const w of [w1, w2, w3]) {
    if ((m = w.exec(t))) { win = num(m[1]); t = t.replace(w, ' '); break; }
  }
  const hasAgo = /\bminutes?\s+(?:ago|since)\b|\bsince\b.*\b(?:last|latest)\b|\bago\b/.test(t);

  let cur = null;
  const curNoRe = /\b(?:(?:the )?current (?:event|one|transfer|payment) does not count|not counting (?:this|the current) (?:one|event|transfer|payment)|excluding (?:this|the current) (?:one|event|transfer|payment)|with (?:this|the current) (?:one|event|transfer|payment) not counted)\b/;
  const curYesRe = /\b(?:(?:the )?current (?:event|one|transfer|payment) (?:also )?counts(?: if it qualifies)?|(?:including|counting) (?:this|the current) (?:one|event|payment|transfer|cash-?out|transaction|card payment|bill payment)(?:\s+itself)?|with (?:this|the current) (?:one|event|transfer|payment) (?:also )?counted|this (?:one|event|transfer|payment) (?:included|also counts|counts|too)|including (?:it|the current one))\b/;
  if (curNoRe.test(t)) { cur = false; t = t.replace(curNoRe, ' '); }
  else if (curYesRe.test(t)) { cur = true; t = t.replace(curYesRe, ' '); }

  if (win === undefined && !hasAgo && !/\b(?:last|latest|most recent|previous)\b.*\b(?:memo|method|device)\b|\bmemo\b.*\b(?:last|latest|previous)\b/.test(t)) return null;

  const types = detectTypes(t);
  if (!types) return null;

  // value filters that are part of a feature definition (amount at most 100 / at least 10000)
  let tag;
  if (/\b10000\b/.test(t) && /(?:transfer|cash-?out)/.test(t)) {
    tag = 'big';
    t = t.replace(/(?:\b(?:of|worth|for|with an amount of|whose amount is|with amounts? of)\s+)?(?:(?:at least|no less than)\s+)?10000(?:\s+taka)?(?:\s+or\s+more)?/, ' ');
  } else if (/\b100\b/.test(t) && /card/.test(t) && !/\b100 or more\b/.test(t)) {
    tag = 'small';
    t = t.replace(/(?:\b(?:of|worth|for|with an amount of|whose amount is|with amounts? of)\s+)?(?:(?:at most|no more than)\s+)?100(?:\s+taka)?(?:\s+or\s+less)?/, ' ');
  }
  if (/\b(?:fail(?:ed|ures?)?|unsuccessful|did not succeed|incorrect)\b/.test(t)) tag = tag || 'failed';
  else if (/\bsuccessful(?:ly)?\b|\bsucceeded\b/.test(t)) tag = tag || 'ok';
  if (/never paid|new payees?|first[- ]time|not paid before|not been paid|unknown payees?|never been paid/.test(t)) tag = tag || 'newpayee';

  // measure
  let agg = 'count';
  if (win === undefined && hasAgo) agg = 'mins';
  else if (win === undefined) agg = 'latest';
  else if (/\b(?:total|sum of|combined|altogether|add(?:s|ed)? up)\b/.test(t)) agg = 'sum';
  else if (/\b(?:largest|biggest|highest|maximum|greatest)\b/.test(t)) agg = 'max';
  else if (/\b(?:different|distinct|unique|separate)\b/.test(t)) agg = 'distinct';

  const key = detectKey(t);
  let cands = CATALOG.filter((c) => c.agg === agg && c.types === types && (agg === 'mins' || agg === 'latest' || c.win === win));
  if (key && cands.length > 0) {
    const byKey = cands.filter((c) => c.key === key);
    // If the text explicitly named a key (e.g. device vs customer), enforce it so a non-existent
    // key/window combination resolves as an undefined (missing) feature rather than the wrong key.
    if (byKey.length > 0 || (agg !== 'mins' && agg !== 'latest')) cands = byKey;
  }
  let pick = cands.filter((c) => c.tag === tag);
  if (pick.length === 0 && !tag) pick = cands.filter((c) => c.tag === undefined);
  if (pick.length === 0) pick = cands.filter((c) => c.tag === tag || c.tag === undefined);
  if (pick.length > 1) {
    const wantCur = cur === null ? false : cur;
    const byCur = pick.filter((c) => c.cur === wantCur);
    if (byCur.length) pick = byCur;
  }
  if (pick.length === 1 && cur !== null && pick[0].cur !== cur && agg !== 'mins' && agg !== 'latest') {
    pick = [];
  }
  if (pick.length > 1 && agg === 'latest') {
    // memo of transfers vs transfers-or-cash-outs is already separated by `types`; method/device are unique
    pick = pick.slice(0, 1);
  }
  // an unsupported window (not in the table) reads a MISSING fact, never a computed one
  const fact = pick.length ? pick[0].fname : `f.undefined_${agg}_${types.toLowerCase().replace(/,/g, '_')}_${win ?? 'x'}`;
  const valueKind = agg === 'latest' ? 'str' : 'num';
  return { fact, rest: t, valueKind };
}

// ---------------------------------------------------------------------------------------------
// Built-in facts and event fields
// ---------------------------------------------------------------------------------------------
const NEG = /\b(?:not|never|hasn't|has not|have not|haven't|isn't|is not|wasn't|was not|didn't|did not|no longer)\b/;

function boolAtom(fact, polarityTrue, a, ctx) {
  const c = /\bequal|equals\b/.test(a) ? comparison(a, ctx, 'bool') : null;
  if (c) return { fact, ...c };
  return { fact, op: 'eq', value: polarityTrue };
}

const SEGMENT_WORDS = '(student|salaried|business|elderly|expat family|expat_family|general)';

function enumValue(w) {
  return ENUM_WORDS.get(w.replace(/ /g, '_')) ?? w.toUpperCase().replace(/ /g, '_');
}

function numericAtom(fact, a, ctx) {
  const c = comparison(a, ctx, 'num');
  if (!c) throw new ParseError(`no numeric comparison in: ${a}`);
  return { fact, ...c };
}

function stringAtom(fact, a, ctx) {
  const c = comparison(a, ctx, 'str');
  if (!c) throw new ParseError(`no comparison in: ${a}`);
  return { fact, ...c };
}

export function parseAtom(raw, ctx) {
  const a0 = raw.replace(/\s+/g, ' ').trim();
  const a = expandParens(a0, ctx.parens);
  let m;
  if (!a) throw new ParseError('empty clause');
  if (/\u27e6g0\u27e7/.test(a)) return { all: [] };
  if (/\u27e6g1\u27e7/.test(a)) return { any: [] };

  // ---- explicitly undefined table concepts (scores etc.) -> missing fact --------------------
  if (/\b(?:risk|trust|credit|fraud) score\b/.test(a)) {
    const c = comparison(a, ctx, 'any');
    if (c) return { fact: 'unknown.score', ...c };
  }

  // ---- built-in counterparty facts ---------------------------------------------------------
  if (/beneficiar/.test(a) && /\b(?:minutes?|ago|since)\b/.test(a)) {
    return numericAtom('counterparty.mins_since_beneficiary_add', a, ctx);
  }
  if (/first paid|first[- ]seen|first sent/.test(a) && /\bdays?\b/.test(a)) {
    return numericAtom('counterparty.first_seen_days', a, ctx);
  }
  // ---- features ------------------------------------------------------------------------------
  const frame = featureFrame(a);
  if (frame) {
    const c = comparison(frame.rest, ctx, frame.valueKind);
    if (!c) throw new ParseError(`no comparison in feature clause: ${a}`);
    return { fact: frame.fact, ...c };
  }

  if (/confirmed (?:as )?(?:a )?fraud|fraudster|flagged as (?:a )?fraud/.test(a)) {
    return boolAtom('counterparty.confirmed_fraud', !NEG.test(a), a, ctx);
  }
  if (/new payee|payee is new|first[- ]time payee|never paid|never sent|(?:never|not) (?:yet )?been paid|not paid (?:this payee |them |it )?before|(?:has|have|had) not paid|payee (?:they|the customer|this customer|it) (?:has|have) not/.test(a)) {
    return boolAtom('counterparty.is_new', true, a, ctx);
  }
  if (/(?:has|have|had) (?:already )?paid (?:this payee |them |it |that payee )?before|not a new payee|payee is not new|(?:already|previously) paid|whether the payee is new/.test(a)) {
    return boolAtom('counterparty.is_new', /whether the payee is new/.test(a) ? true : false, a, ctx);
  }

  // ---- built-in transaction facts ----------------------------------------------------------
  if (/percent(?:age)?|%/.test(a)) {
    if (/monthly|average/.test(a)) return numericAtom('txn.amount_pct_of_monthly_avg', a, ctx);
    throw new ParseError(`unsupported percentage fact: ${a}`);
  }
  if (/(?:home|usual) (?:city|district|location|geo|area|town)|away from (?:home|their usual)|outside (?:of )?(?:their|the customer's|his|her) (?:home|usual)|from home/.test(a) && !/home geo is|customer's home (?:city|district) is/.test(a)) {
    return boolAtom('txn.geo_is_home', !/away from|outside|\bnot\b|never/.test(a), a, ctx);
  }
  if (/\bhour\b/.test(a)) return numericAtom('txn.hour', a, ctx);
  if (/\b(?:account |available |current )?balance\b|could still spend|left to spend/.test(a)) return numericAtom('account.balance', a, ctx);

  // ---- customer profile ----------------------------------------------------------------------
  if (/\baverage monthly|monthly average|avg monthly/.test(a)) return numericAtom('event.customer.avg_monthly_out', a, ctx);
  if (/last active|inactive|dormant|\bidle\b|since (?:the customer|they|it) (?:was|were) last active|not been active/.test(a) && /\bdays?\b/.test(a)) {
    return numericAtom('event.customer.last_active_days', a, ctx);
  }
  if (/account (?:age|is|was|has been|has)\b.*\bdays\b|\bdays old\b|opened .* days|account age/.test(a)) {
    return numericAtom('event.customer.account_age_days', a, ctx);
  }
  if ((m = new RegExp(`\\b${SEGMENT_WORDS}\\b(?: customers?| segment)?`).exec(a)) && /customer|segment|\bis\b|\bare\b|belongs?/.test(a)) {
    const seg = enumValue(m[1]);
    const rest = a.replace(m[0], ' ');
    if (/\bnot\b|something other than|other than/.test(rest)) return { fact: 'event.customer.segment', op: 'neq', value: seg };
    const cl = comparison(a, ctx, 'str');
    if (cl && (cl.op === 'in' || cl.op === 'not_in')) return { fact: 'event.customer.segment', ...cl };
    return { fact: 'event.customer.segment', op: 'eq', value: seg };
  }
  if (/\baged?\b|age band|years? old/.test(a)) {
    const cl = comparison(a, ctx, 'str');
    if (cl && (cl.op === 'in' || cl.op === 'not_in')) return { fact: 'event.customer.age_band', ...cl };
    if ((m = /\b(18-25|26-35|36-45|46-59|60\+)/.exec(a))) {
      return { fact: 'event.customer.age_band', op: /\bnot\b|other than/.test(a) ? 'neq' : 'eq', value: m[1] };
    }
    if (/60 or more|60 and (?:over|above)|over 60|at least 60/.test(a)) return { fact: 'event.customer.age_band', op: /\bnot\b|other than/.test(a) ? 'neq' : 'eq', value: '60+' };
    if (/18 to 25/.test(a)) return { fact: 'event.customer.age_band', op: /\bnot\b|other than/.test(a) ? 'neq' : 'eq', value: '18-25' };
    if (/26 to 35/.test(a)) return { fact: 'event.customer.age_band', op: /\bnot\b|other than/.test(a) ? 'neq' : 'eq', value: '26-35' };
    if (/36 to 45/.test(a)) return { fact: 'event.customer.age_band', op: /\bnot\b|other than/.test(a) ? 'neq' : 'eq', value: '36-45' };
    if (/46 to 59/.test(a)) return { fact: 'event.customer.age_band', op: /\bnot\b|other than/.test(a) ? 'neq' : 'eq', value: '46-59' };
    throw new ParseError(`age band not understood: ${a}`);
  }
  if (/home (?:city|district|geo|location)|usual (?:city|district)/.test(a) && /\u27e6q|\u27e6l/.test(a)) return stringAtom('event.customer.home_geo', a, ctx);

  // ---- event type ----------------------------------------------------------------------------
  if (/\bevent type\b/.test(a)) return stringAtom('event.type', a, ctx);
  if ((m = /\b(?:it is|it's|this is|the event is|the payment is|the transaction is) an? (transfer|mfs cash-?out|cash-?out|card payment|bill payment)\b/.exec(a)) && !/payee/.test(a)) {
    const t = { transfer: 'TRANSFER', 'card payment': 'CARD_TXN', 'bill payment': 'BILL_PAY' }[m[1]] || 'MFS_CASHOUT';
    return { fact: 'event.type', op: /\bnot\b/.test(a) ? 'neq' : 'eq', value: t };
  }

  // ---- event fields ------------------------------------------------------------------------
  if (/\bmemo\b/.test(a)) return stringAtom('event.memo', a, ctx);
  if (/\bmerchant\b.*\bcountry\b|\bcountry\b.*\bmerchant\b|merchant is (?:located )?in/.test(a)) return stringAtom('event.merchant.country', a, ctx);
  if (/\bmerchant\b.*\b(?:category|type)\b|\bmerchant sells\b|\bsells\b/.test(a)) return stringAtom('event.merchant.category', a, ctx);
  if (/\bmerchant\b/.test(a)) return stringAtom('event.merchant.id', a, ctx);
  if (/\bbill(?:er)?\b.*\b(?:category|type)\b|\bcategory of the bill\b|\bbiller\b/.test(a)) return stringAtom('event.biller_category', a, ctx);
  if (/\bentry mode\b|\bonline\b|\bpos\b|point[- ]of[- ]sale|in[- ]store/.test(a)) {
    const neg = /\bnot\b|other than/.test(a);
    const v = /\bonline\b/.test(a) ? 'ONLINE' : 'POS';
    return { fact: 'event.entry_mode', op: neg ? 'neq' : 'eq', value: v };
  }
  if (/\bpayee'?s? (?:bank)\b|\bbank\b/.test(a)) return stringAtom('event.counterparty.bank', a, ctx);
  if (/\bpayee'?s? name\b|\bpayee name\b|\bname of the payee\b/.test(a)) return stringAtom('event.counterparty.name', a, ctx);
  if (/\bpayee\b|\bcounterparty\b|\brecipient\b/.test(a) && /\u27e6q|\u27e6l/.test(a)) return stringAtom('event.counterparty.account_id', a, ctx);
  if (/\bagent\b/.test(a)) return stringAtom('event.agent_id', a, ctx);
  if (/\bcard\b.*\u27e6q|\bcard id\b/.test(a)) return stringAtom('event.card_id', a, ctx);
  if (/\bdevice\b/.test(a)) return stringAtom('event.device_id', a, ctx);
  if (/\brail\b|\b(?:npsb|beftn|rtgs)\b|internal transfer/.test(a)) {
    const cl = comparison(a, ctx, 'str');
    if (cl && (cl.op === 'in' || cl.op === 'not_in')) return { fact: 'event.rail', ...cl };
    if ((m = /\b(npsb|beftn|rtgs)\b/.exec(a)) || (m = /\b(internal)\b/.exec(a))) {
      return { fact: 'event.rail', op: /\bnot\b|other than/.test(a) ? 'neq' : 'eq', value: itemValue(m[1], ctx.quotes) };
    }
    throw new ParseError(`rail not understood: ${a}`);
  }
  if (/\b(?:location|geo|city|district|place|made from|made in|sent from|located)\b/.test(a)) return stringAtom('event.geo', a, ctx);
  if (/\bamount\b/.test(a)) return numericAtom('event.amount', a, ctx);

  throw new ParseError(`clause not understood: ${a0}`);
}
