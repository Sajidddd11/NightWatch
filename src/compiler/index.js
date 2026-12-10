// Ruleset compiler entry point: English texts -> executable rules.
//
// When OPENAI_API_KEY is configured: uses OpenAI (with the full verbatim keyword table +
// deterministic outcome verification) as primary so arbitrary spoken English paraphrases,
// deep nesting, and tricky feature distinctions never silently miscompile; falls back
// immediately to the deterministic parser if OpenAI times out or errors.
// When OPENAI_API_KEY is absent (e.g. offline tests): uses the deterministic parser directly.
import { parseRuleText } from './parser.js';
import { llmCompile } from './llm.js';
import { collectFacts } from '../evaluate.js';
import { isKnownFact } from '../facts.js';
import { DECISIONS, REASONS } from '../constants.js';

const cache = new Map(); // rule text -> compiled {when, then, stop, how}
const inflight = new Map(); // rule text -> Promise (deduplicates concurrent nights)

async function compileOnce(text, budgetMs) {
  let rule = null;
  let parseErr = null;
  const useLlmFirst = Boolean(process.env.OPENAI_API_KEY);

  if (useLlmFirst) {
    try {
      const viaLlm = await llmCompile(text, budgetMs);
      if (viaLlm) rule = { ...viaLlm, how: 'llm' };
    } catch (e) {
      console.error('llm compile error:', e.message);
    }
    if (!rule) {
      try {
        rule = { ...parseRuleText(text), how: 'parser' };
      } catch (e) {
        parseErr = e;
      }
    }
  } else {
    try {
      rule = { ...parseRuleText(text), how: 'parser' };
    } catch (e) {
      parseErr = e;
    }
  }

  if (rule) {
    // When OpenAI is enabled, only cache LLM compiles so a transient parser fallback doesn't
    // stick for future nights; when offline, cache parser compiles normally.
    if (!useLlmFirst || rule.how === 'llm') {
      cache.set(text, rule);
      if (cache.size > 5000) cache.delete(cache.keys().next().value);
    }
    return rule;
  }

  console.error(`rule text not understood (${parseErr?.message || 'unknown'}): ${text}`);
  return { when: { any: [] }, then: { decision: 'APPROVE', reason: 'NONE', freeze: false }, stop: false, how: 'failed' };
}

export async function compileText(text, budgetMs = 5200) {
  if (cache.has(text)) return cache.get(text);
  if (inflight.has(text)) return inflight.get(text);
  const p = compileOnce(text, budgetMs).finally(() => inflight.delete(text));
  inflight.set(text, p);
  return p;
}

/**
 * Compile a ruleset JSON {version, default, rules[]} into
 * { default, rules (enabled only, sorted by priority then id), factKeys }.
 * Throws only when the ruleset is not even an object with a rules array.
 */
export async function compileRuleset(rs, budgetMs = 5200) {
  if (!rs || typeof rs !== 'object' || !Array.isArray(rs.rules)) throw new Error('ruleset has no rules array');
  const d = rs.default && DECISIONS.has(rs.default.decision) ? rs.default : { decision: 'APPROVE', reason: 'NONE' };
  const dflt = { decision: d.decision, reason: REASONS.has(d.reason) ? d.reason : 'NONE' };

  const enabled = rs.rules.filter((r) => r && r.enabled !== false);
  const compiled = await Promise.all(enabled.map(async (r) => {
    const c = await compileText(String(r.text ?? ''), budgetMs);
    return { id: r.id, priority: r.priority, when: c.when, then: c.then, stop: c.stop };
  }));
  compiled.sort((a, b) => (a.priority - b.priority) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const keys = new Set();
  for (const r of compiled) collectFacts(r.when, keys);
  // only keywords of the table are reported in `facts`; event.* fields are never echoed
  const factKeys = [...keys].filter((k) => !k.startsWith('event.') && isKnownFact(k));
  return { default: dflt, rules: compiled, factKeys };
}

export function _clearCompilerCache() {
  cache.clear();
  inflight.clear();
}
