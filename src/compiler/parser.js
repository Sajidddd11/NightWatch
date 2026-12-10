// Rule text -> compiled rule {when, then:{decision, reason, freeze}, stop}.
//
// 1. Pull the outcome out of the text (decision, reason, freeze, stop). The desk always says
//    it with fixed words (Rule Language §1.7), wherever in the text it appears.
// 2. What is left is the condition. Read its spoken structure (both/either/all of these/
//    N things/it is not the case that/...) with a small recursive-descent parser, and hand
//    every plain clause to parseAtom.
import { preprocess } from './text.js';
import { parseAtom, ParseError } from './atoms.js';

const REASONS = [
  ['account takeover', 'ACCOUNT_TAKEOVER'],
  ['mule activity', 'MULE_ACTIVITY'],
  ['social engineering scam', 'SOCIAL_ENGINEERING_SCAM'],
  ['card testing', 'CARD_TESTING'],
  ['dormant reactivation', 'DORMANT_REACTIVATION'],
  ['no fraud reason', 'NONE'],
];

const DECISION_RE = /\b(approve|hold|decline)\s+(?:it|this|the (?:transaction|payment|transfer|event|request|cash-?out))\b(?:\s+(?:for|pending)\s+(?:the\s+)?(?:analysts?|analyst review|review|manual review))?/g;

export function extractOutcome(text) {
  let s = text;
  const found = [...s.matchAll(DECISION_RE)];
  if (found.length === 0) throw new ParseError('no decision found');
  const decisions = new Set(found.map((m) => m[1].toUpperCase()));
  if (decisions.size > 1) throw new ParseError('several decisions in one rule');
  const decision = [...decisions][0];
  s = s.replace(DECISION_RE, ' ');

  let reason = null;
  for (const [phrase, code] of REASONS) {
    const re = new RegExp(`(?:\\b(?:as|with|under|for)\\s+)?(?:\\b(?:an?|the)\\s+)?\\b${phrase}\\b`, 'g');
    if (re.test(s)) {
      if (reason) throw new ParseError('several reasons in one rule');
      reason = code;
      s = s.replace(re, ' ');
    }
  }
  if (!reason) throw new ParseError('no reason found');

  let freeze = false;
  const fre = /\b(?:and\s+)?(?:also\s+)?freeze the account\b/g;
  if (fre.test(s)) { freeze = true; s = s.replace(fre, ' '); }

  let stop = null;
  const stopRe = /\b(?:and\s+)?(?:also\s+)?(?:don'?t|do not) check any further rules\b/g;
  const contRe = /\b(?:and\s+)?(?:also\s+)?keep checking the rest\b/g;
  if (stopRe.test(s)) { stop = true; s = s.replace(stopRe, ' '); }
  if (contRe.test(s)) { stop = stop === true ? null : false; s = s.replace(contRe, ' '); }
  if (stop === null) throw new ParseError('stop/continue not said');
  return { decision, reason, freeze: freeze && decision === 'DECLINE', stop, rest: s };
}

// ---- condition text clean-up --------------------------------------------------------------------
const LEAD = /^(?:(?:if|when|whenever|then|once|and|but|so|provided that|given that|in case|where|as soon as|do this|do that|do so|this applies|apply this)\b[\s,]*)+/;
const TRAIL = /[\s,;:]*\b(?:when|if|whenever|and|then|once|but|so|provided that|given that|in case)\s*$/;
const JUNK = /^(?:that|this|it|all of that|all of those|everything|they)\s+(?:matches|match|happens|holds|is true|is met|applies|comes together)$/;

function cleanCondition(rest) {
  const sentences = rest.split(/(?<=[.!?])\s+/);
  const parts = [];
  for (let sent of sentences) {
    let t = sent.replace(/[.!?]+\s*$/, '').replace(/;/g, ',').trim();
    for (let i = 0; i < 4; i++) {
      t = t.replace(/^[\s,;:]+|[\s,;:]+$/g, '').replace(LEAD, '').replace(TRAIL, '');
    }
    t = t.replace(/^[\s,;:]+|[\s,;:]+$/g, '');
    if (!t || JUNK.test(t)) continue;
    parts.push(t);
  }
  return parts.join(' , and ');
}

// ---- spoken structure --------------------------------------------------------------------------
const FILLER = /^(?:on top of (?:both of |all of )?(?:those|that|these|both|all of that)|in addition(?: to (?:both of |all of )?(?:those|that|these))?|also|additionally|as well)\b/;

function tokenize(s) {
  return s.match(/\u27e6[a-z]+\d+\u27e7|[,:;]|[^\s,:;]+/g) || [];
}

class CondParser {
  constructor(text, ctx) {
    this.w = tokenize(text);
    this.i = 0;
    this.ctx = ctx;
  }

  ahead(n = 14) { return this.w.slice(this.i, this.i + n).join(' '); }
  peek() { return this.w[this.i]; }
  done() { return this.i >= this.w.length; }
  eat(n = 1) { this.i += n; }

  skipFiller() {
    let m;
    while ((m = FILLER.exec(this.ahead()))) this.eat(m[0].split(' ').length);
    if (this.peek() === ',') this.eat();
  }

  isOrMore(k) {
    // "or" is part of a threshold ("50000 Taka or more", "greater than or equal to") and not a connector
    return this.w[k] === 'or' && /^(?:more|less|fewer|greater|higher|lower|above|below|equal)$/.test(this.w[k + 1] || '');
  }

  // "…before this one, including this one, is 3 or more": a comma followed by a participle/verb
  // continues the same clause; any other comma separates clauses.
  commaInsideAtom(k) {
    const nxt = this.w[k + 1] || '';
    if (nxt === 'not' && /^(?:counting|including)$/.test(this.w[k + 2] || '')) return true;
    return /^(?:including|included|counting|counted|excluding|excluded|which|that|is|are|was|were|has|have|had|being|with|without|taken|where|while|whose|ignoring|sent|made|used|done|paid|from|by|to|over|across|among|in|on|at|for|of|within|during)$/.test(nxt);
  }

  isConnector(k) {
    const x = this.w[k];
    if (x === ',') return !this.commaInsideAtom(k);
    if (x === ':' || x === ';' || x === 'and') return true;
    return x === 'or' && !this.isOrMore(k);
  }

  atom() {
    const start = this.i;
    while (!this.done() && !this.isConnector(this.i)) this.i++;
    if (this.i === start) throw new ParseError(`expected a condition at: ${this.ahead()}`);
    return parseAtom(this.w.slice(start, this.i).join(' '), this.ctx);
  }

  // After an item: is the next thing the separator `sep` (optionally after a comma)?
  nextSep(sep) {
    if (this.peek() === ',' && this.w[this.i + 1] === sep) return 2;
    if (this.peek() === sep && !(sep === 'or' && this.isOrMore(this.i))) return 1;
    return 0;
  }

  list(sep, items) {
    for (; ;) {
      const n = this.nextSep(sep);
      if (n) {
        this.eat(n);
        this.skipFiller();
        items.push(this.expr());
        continue;
      }
      // "A, B, and C": comma-separated items before the final separator
      if (this.peek() === ',' && this.i + 1 < this.w.length && !this.isConnector(this.i + 1)) {
        this.eat();
        items.push(this.expr());
        continue;
      }
      return items;
    }
  }

  expr() {
    const a = this.ahead();
    let m;
    if ((m = /^it is not the case that\b/.exec(a))) {
      this.eat(m[0].split(' ').length);
      return { not: this.expr() };
    }
    if ((m = /^(?:all of (?:these|the following)|both of these|every one of these|each of these|(?:\w+) (?:things|conditions|checks|tests))\b[^:]*:/.exec(a))) {
      this.eat(m[0].split(' ').length);
      return { all: this.list('and', [this.expr()]) };
    }
    if ((m = /^(?:any one of (?:these|the following)|any of (?:these|the following)|at least one of (?:these|the following)|one of (?:these|the following))\b[^:]*:/.exec(a))) {
      this.eat(m[0].split(' ').length);
      return { any: this.list('or', [this.expr()]) };
    }
    if (/^both\b/.test(a)) {
      this.eat();
      const x = this.expr();
      if (!this.nextSep('and')) throw new ParseError('both ... and ...: "and" not found');
      this.eat(this.nextSep('and'));
      this.skipFiller();
      return { all: [x, this.expr()] };
    }
    if (/^either\b/.test(a)) {
      this.eat();
      const x = this.expr();
      if (!this.nextSep('or')) throw new ParseError('either ... or ...: "or" not found');
      this.eat(this.nextSep('or'));
      return { any: [x, this.expr()] };
    }
    return this.atom();
  }

  top() {
    const first = this.expr();
    let node;
    if (this.nextSep('or')) node = { any: this.list('or', [first]) };
    else {
      const items = this.list('and', [first]);
      node = items.length === 1 ? items[0] : { all: items };
    }
    if (!this.done()) throw new ParseError(`unexpected text: ${this.ahead()}`);
    return node;
  }
}

/** Compile one rule text. Throws ParseError when any part is not understood. */
export function parseRuleText(raw) {
  const ctx = preprocess(raw);
  const out = extractOutcome(ctx.text);
  const cond = cleanCondition(out.rest);
  const when = cond ? new CondParser(cond, ctx).top() : { all: [] };
  return {
    when,
    then: { decision: out.decision, reason: out.reason, freeze: out.freeze },
    stop: out.stop,
  };
}

export { ParseError };
