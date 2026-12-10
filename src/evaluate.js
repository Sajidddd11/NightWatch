// Rule condition evaluator (Rule Language §1.3-1.4). Pure functions, no I/O.
import { resolveFact } from './facts.js';

const isNum = (v) => typeof v === 'number';

// Strict leaf comparison. Every operator except is_missing is false when the fact is
// missing/null or of a type the operator or value does not accept.
function leaf(node, ctx) {
  const f = resolveFact(node.fact, ctx);
  const missing = f === undefined || f === null;
  const { op, value } = node;
  if (op === 'is_missing') return missing;
  if (missing) return false;

  switch (op) {
    case 'eq':
      return value !== null && typeof f !== 'object' && typeof f === typeof value && f === value;
    case 'neq':
      return value !== null && typeof f !== 'object' && typeof f === typeof value && f !== value;
    case 'gt': return isNum(f) && isNum(value) && f > value;
    case 'gte': return isNum(f) && isNum(value) && f >= value;
    case 'lt': return isNum(f) && isNum(value) && f < value;
    case 'lte': return isNum(f) && isNum(value) && f <= value;
    case 'in':
      return Array.isArray(value) && value.some((x) => typeof x === typeof f && x === f);
    case 'not_in':
      return Array.isArray(value) && !value.some((x) => typeof x === typeof f && x === f);
    case 'contains_any': {
      if (typeof f !== 'string' || !Array.isArray(value)) return false;
      const hay = f.normalize('NFC').toLowerCase();
      return value.some((x) => typeof x === 'string' && hay.includes(x.normalize('NFC').toLowerCase()));
    }
    default:
      return false;
  }
}

export function evalCond(node, ctx) {
  if ('all' in node) return node.all.every((c) => evalCond(c, ctx));
  if ('any' in node) return node.any.some((c) => evalCond(c, ctx));
  if ('not' in node) return !evalCond(node.not, ctx);
  return leaf(node, ctx);
}

/** Collect every fact keyword read by a condition tree. */
export function collectFacts(node, out = new Set()) {
  if ('all' in node) node.all.forEach((c) => collectFacts(c, out));
  else if ('any' in node) node.any.forEach((c) => collectFacts(c, out));
  else if ('not' in node) collectFacts(node.not, out);
  else out.add(node.fact);
  return out;
}
