// Session store + delivery handling: ordering, duplicates, stale events, gap timeout.
//
// Each night (session_id) is processed strictly in seq order. Events that arrive early are
// buffered and their HTTP request is held open until their turn. If a seq never shows up
// we wait gap_timeout_ms, give up the missing seqs and carry on (a late copy then gets 409 STALE_SEQ).
import { validateEvent } from './validate.js';
import { MONEY_TYPES } from './constants.js';
import { processEvent } from './engine.js';

const sessions = new Map();

const err = (status, code) => ({ status, body: { error: code } });

// Canonical JSON (sorted keys) so duplicate detection ignores key order.
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
// received_at may legitimately differ between deliveries of the same event, so it is ignored.
function payloadHash(ev) {
  const { received_at: _ignored, ...rest } = ev;
  return canon(rest);
}

function newSession(ev) {
  const cfg = ev.config;
  const accounts = new Map();
  const balances = new Map();
  for (const a of cfg.accounts) {
    accounts.set(a.account_id, a.customer_id);
    balances.set(a.account_id, a.balance);
  }
  return {
    id: ev.session_id,
    config: cfg,
    accounts,
    balances,
    ruleset: null,
    history: [], // processed events in seq order: {ev, t}
    frozen: new Set(),
    holds: new Map(), // seq -> {account, amount, creditTo}
    holdUsed: new Map(), // dhaka-hour key -> final holds used
    fraudPayees: new Set(),
    records: new Map(), // seq -> {type, cp} for money events (verdict lookups)
    // ordering
    nextSeq: 1,
    buffer: new Map(), // seq -> {ev, hash, promise, resolve}
    processed: new Map(), // seq -> {hash, resp}
    running: false,
    timer: null,
    timerFor: 0,
    touched: Date.now(),
  };
}

function clearTimer(s) {
  if (s.timer) clearTimeout(s.timer);
  s.timer = null;
  s.timerFor = 0;
}

// Arm (or clear) the gap timer depending on whether the next seq is missing.
function armTimer(s) {
  if (s.buffer.size === 0 || s.buffer.has(s.nextSeq)) return clearTimer(s);
  if (s.timer && s.timerFor === s.nextSeq) return;
  clearTimer(s);
  s.timerFor = s.nextSeq;
  const wait = Number.isInteger(s.config.gap_timeout_ms) ? s.config.gap_timeout_ms : 1500;
  s.timer = setTimeout(() => onGap(s), wait);
}

// The missing seq never came: give up every missing slot below the lowest buffered seq.
function onGap(s) {
  s.timer = null;
  s.timerFor = 0;
  if (s.buffer.size === 0 || s.buffer.has(s.nextSeq)) return;
  s.nextSeq = Math.min(...s.buffer.keys());
  pump(s);
}

// Process every consecutive buffered event. Only one pump runs per session at a time, so
// processing (including awaiting a rule compile) never interleaves within a night.
async function pump(s) {
  if (s.running) return;
  s.running = true;
  try {
    while (s.buffer.has(s.nextSeq)) {
      const item = s.buffer.get(s.nextSeq);
      let resp;
      try {
        const elapsed = Date.now() - item.arrivedAt;
        const budgetMs = Math.max(1200, Math.min(5200, 6400 - elapsed));
        resp = await processEvent(s, item.ev, budgetMs);
      } catch (e) {
        console.error('processEvent failed', e);
        resp = err(500, 'INTERNAL_ERROR');
      }
      s.processed.set(s.nextSeq, { hash: item.hash, resp });
      s.buffer.delete(s.nextSeq);
      s.nextSeq += 1;
      item.resolve(resp);
    }
  } finally {
    s.running = false;
  }
  armTimer(s);
}

export async function handleDecide(text) {
  let ev;
  try {
    ev = JSON.parse(text);
  } catch {
    return err(400, 'MALFORMED_JSON');
  }
  if (ev === null || typeof ev !== 'object' || Array.isArray(ev)) return err(400, 'MALFORMED_JSON');

  const bad = validateEvent(ev);
  if (bad) return err(400, bad);

  let s = sessions.get(ev.session_id);
  if (!s) {
    if (ev.type !== 'SESSION_START') return err(400, 'UNKNOWN_SESSION');
    s = newSession(ev);
    sessions.set(ev.session_id, s);
  }
  s.touched = Date.now();

  // Unknown accounts are rejected on arrival: a 400 never consumes the seq's turn.
  if (MONEY_TYPES.has(ev.type)) {
    if (!s.accounts.has(ev.account_id)) return err(400, 'UNKNOWN_ACCOUNT');
    if (ev.type === 'TRANSFER' && ev.rail === 'INTERNAL' && !s.accounts.has(ev.counterparty.account_id)) {
      return err(400, 'UNKNOWN_ACCOUNT');
    }
  }

  const hash = payloadHash(ev);
  const done = s.processed.get(ev.seq);
  if (done) return done.hash === hash ? done.resp : err(409, 'PAYLOAD_MISMATCH');
  const waiting = s.buffer.get(ev.seq);
  if (waiting) return waiting.hash === hash ? waiting.promise : err(409, 'PAYLOAD_MISMATCH');
  if (ev.seq < s.nextSeq) return err(409, 'STALE_SEQ');

  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  s.buffer.set(ev.seq, { ev, hash, promise, resolve, arrivedAt: Date.now() });
  pump(s);
  armTimer(s);
  return promise;
}

// Forget nights that have been idle for a long time (memory hygiene for the 48h window).
setInterval(() => {
  const cutoff = Date.now() - 12 * 3600 * 1000;
  for (const [id, s] of sessions) if (s.touched < cutoff && !s.running && s.buffer.size === 0 && !s.timer) sessions.delete(id);
}, 600_000).unref();

// Test helper.
export function _resetSessions() {
  for (const s of sessions.values()) clearTimer(s);
  sessions.clear();
}
