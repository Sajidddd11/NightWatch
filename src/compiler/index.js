// Ruleset compiler entry point: English texts -> executable rules.
// Primary path is the deterministic parser. If it cannot read a rule, an optional LLM
// fallback (llm.js) tries; if that also fails the rule compiles to "never matches" so the
// rest of the ruleset (and the night) still works.
import { parseRuleText } from './parser.js';
import { llmCompile } from './llm.js';
import { collectFacts } from '../evaluate.js';
import { isKnownFact } from '../facts.js';
import { DECISIONS, REASONS } from '../constants.js';

const cache = new Map(); // rule text -> compiled {when, then, stop, how}

export async function compileText(text) {
  if (cache.has(text)) return cache.get(text);
  let rule;
  try {
    rule = { ...parseRuleText(text), how: 'parser' };
  } catch (parseErr) {
    let viaLlm = null;
    try {
      viaLlm = await llmCompile(text);
    } catch (e) {
      console.error('llm compile failed:', e.message);
    }
    if (viaLlm) rule = { ...viaLlm, how: 'llm' };
    else {
      console.error(`rule text not understood (${parseErr.message}): ${text}`);
      rule = { when: { any: [] }, then: { decision: 'APPROVE', reason: 'NONE', freeze: false }, stop: false, how: 'failed' };
    }
  }
  cache.set(text, rule);
  if (cache.size > 5000) cache.delete(cache.keys().next().value);
  return rule;
}

/**
 * Compile a ruleset JSON {version, default, rules[]} into
 * { default, rules (enabled only, sorted by priority then id), factKeys }.
 * Throws only when the ruleset is not even an object with a rules array.
 */
export async function compileRuleset(rs) {
  if (!rs || typeof rs !== 'object' || !Array.isArray(rs.rules)) throw new Error('ruleset has no rules array');
  const d = rs.default && DECISIONS.has(rs.default.decision) ? rs.default : { decision: 'APPROVE', reason: 'NONE' };
  const dflt = { decision: d.decision, reason: REASONS.has(d.reason) ? d.reason : 'NONE' };

  const enabled = rs.rules.filter((r) => r && r.enabled !== false);
  const compiled = await Promise.all(enabled.map(async (r) => {
    const c = await compileText(String(r.text ?? ''));
    return { id: r.id, priority: r.priority, when: c.when, then: c.then, stop: c.stop };
  }));
  compiled.sort((a, b) => (a.priority - b.priority) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const keys = new Set();
  for (const r of compiled) collectFacts(r.when, keys);
  // only keywords of the table are reported in `facts`; event.* fields are never echoed
  const factKeys = [...keys].filter((k) => !k.startsWith('event.') && isKnownFact(k));
  return { default: dflt, rules: compiled, factKeys };
}
