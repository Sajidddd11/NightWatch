// Step 1 of compiling a rule text: normalise it and mask the parts that must not be split
// or lower-cased: "quoted literals", (parenthesised groups) and value lists.
//
// After masking, the text is lower-case English with placeholders:
//   ⟦q3⟧  quoted literal number 3 (case preserved in `quotes[3]`)
//   ⟦p1⟧  parenthesised group number 1 (content in `parens[1]`)
//   ⟦l2⟧  list number 2, e.g. "is one of these: "BD", "IN"" (kind + items in `lists[2]`)
//   ⟦g0⟧  / ⟦g1⟧  an empty group: all-of-nothing (always true) / any-of-nothing (never true)

export const ENUM_WORDS = new Map([
  ['npsb', 'NPSB'], ['beftn', 'BEFTN'], ['rtgs', 'RTGS'], ['internal', 'INTERNAL'],
  ['student', 'STUDENT'], ['students', 'STUDENT'], ['salaried', 'SALARIED'], ['business', 'BUSINESS'],
  ['elderly', 'ELDERLY'], ['expat_family', 'EXPAT_FAMILY'], ['general', 'GENERAL'],
  ['online', 'ONLINE'], ['pos', 'POS'],
  ['18-25', '18-25'], ['26-35', '26-35'], ['36-45', '36-45'], ['46-59', '46-59'], ['60+', '60+'],
]);

const ITEM = '(?:\\u27e6q\\d+\\u27e7|-?\\d+|true|false|null|npsb|beftn|rtgs|internal|student|salaried|business|elderly|expat family|expat_family|general|online|pos|18-25|26-35|36-45|46-59|60\\+)';
const SEP = '(?:\\s*,\\s*(?:and\\s+|or\\s+)?|\\s+and\\s+|\\s+or\\s+)';
const LIST = `${ITEM}(?:${SEP}${ITEM})*`;

const OPEN = '\u27e6';
const CLOSE = '\u27e7';

export function preprocess(raw) {
  let s = String(raw)
    .normalize('NFC')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"');
  const quotes = [];
  const parens = [];
  const lists = [];

  // 1. quoted literals keep their exact text
  s = s.replace(/"([^"]*)"/g, (_, inner) => {
    quotes.push(inner);
    return ` ${OPEN}q${quotes.length - 1}${CLOSE} `;
  });

  // 2. parenthesised groups
  s = s.replace(/\(([^()]*)\)/g, (_, inner) => {
    parens.push(inner);
    return ` ${OPEN}p${parens.length - 1}${CLOSE} `;
  });

  s = s.toLowerCase();

  // "is missing or null" and unions of event kinds ("logins or transfers") contain a bare
  // "or"/"and" that must not be read as a connector between two conditions.
  s = s.replace(/\bis missing or null\b/g, 'is missing');
  const KIND = '(?:log(?:ged)? ?-?in|logins?|transfers?|(?:mfs )?cash-?outs?|card payments?|bill payments?)';
  s = s.replace(new RegExp(`\\b(${KIND}) (or|and) ((?:sent |made |did |performed )?${KIND})`, 'g'), '$1 _$2_ $3');

  // 3. empty groups / lists, said in words (Rule Language §1.7, "Lists")
  s = s.replace(/\ball of an empty list of conditions(?:\s+are met)?(?:\s*,?\s*which is always true)?/g, ` ${OPEN}g0${CLOSE} `);
  s = s.replace(/\bany one of an empty list of conditions(?:\s*,?\s*which is never true)?/g, ` ${OPEN}g1${CLOSE} `);
  const emptyList = (kind) => (_m) => {
    lists.push({ kind, items: [] });
    return ` ${OPEN}l${lists.length - 1}${CLOSE} `;
  };
  s = s.replace(/\bcontains any of an empty list(?: of (?:values|strings))?(?:\s*,?\s*which is never true)?/g, emptyList('CONTAINS'));
  s = s.replace(/\bnone of an empty list(?: of values)?(?:\s*,?\s*which is always true)?/g, emptyList('NONEOF'));
  s = s.replace(/\bone of an empty list(?: of values)?(?:\s*,?\s*which is never true)?/g, emptyList('ONEOF'));

  // 4. value lists
  const addList = (kind) => (_m, body) => {
    lists.push({ kind, items: splitItems(body, quotes) });
    return ` ${OPEN}l${lists.length - 1}${CLOSE} `;
  };
  s = s.replace(new RegExp(`\\bcontains any of(?: these| the following)?,?\\s*ignoring case\\s*:?\\s*(${LIST})`, 'g'), addList('CONTAINS'));
  s = s.replace(new RegExp(`\\bcontains any of\\s*:?\\s*(${LIST})\\s*\\u27e6p\\d+\\u27e7`, 'g'), addList('CONTAINS'));
  s = s.replace(new RegExp(`\\b(?:is|are) (?:none of|not one of)(?: these| the following| the values)?\\s*:?\\s*(${LIST})`, 'g'), addList('NONEOF'));
  s = s.replace(new RegExp(`\\b(?:is|are) one of(?: these| the following| the values)?\\s*:?\\s*(${LIST})`, 'g'), addList('ONEOF'));

  return { text: s.replace(/\s+/g, ' ').trim(), quotes, parens, lists };
}

// Turn "⟦Q0⟧, ⟦Q1⟧ and rtgs" into typed JSON values.
function splitItems(body, quotes) {
  const out = [];
  const re = new RegExp(ITEM, 'g');
  let m;
  while ((m = re.exec(body)) !== null) out.push(itemValue(m[0], quotes));
  return out;
}

export function itemValue(tok, quotes) {
  const q = /^\u27e6q(\d+)\u27e7$/.exec(tok);
  if (q) return quotes[Number(q[1])];
  if (tok === 'true') return true;
  if (tok === 'false') return false;
  if (tok === 'null') return null;
  if (/^-?\d+$/.test(tok)) return Number(tok);
  return ENUM_WORDS.get(tok.replace(/ /g, '_')) ?? tok.toUpperCase();
}

/** Put the content of (...) groups back into the text (used when matching fact phrases). */
export function expandParens(s, parens) {
  return s.replace(/\u27e6p(\d+)\u27e7/g, (_, i) => `(${parens[Number(i)].toLowerCase()})`);
}
