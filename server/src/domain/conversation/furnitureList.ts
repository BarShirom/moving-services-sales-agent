import { itemColorSchema, type ItemCharacteristics } from '../furnitureTypes.js';
import { feminine, plural as plurals } from '../itemDisplay.js';
import type { Lead } from '../lead.js';
import type { NextQuestion } from '../requirements/types.js';
import { clausesOf, itemSpans } from './intentEvidence.js';
import type { PossibleItem } from './targetedReply.js';

export type Mention = { before: string; noun: string; after: string };
export const furniture = ['bed', 'wardrobe', 'dresser', 'refrigerator', 'sofa', 'chair', 'table'] as const;

const counts = new Map<string, number>([
  ['אחד', 1], ['אחת', 1], ['שני', 2], ['שתי', 2], ['שניים', 2], ['שתיים', 2],
  ['שלושה', 3], ['שלוש', 3], ['שלש', 3], ['ארבע', 4], ['ארבעה', 4],
  ['חמש', 5], ['חמישה', 5], ['שש', 6], ['שישה', 6], ['שבע', 7], ['שבעה', 7],
  ['שמונה', 8], ['תשע', 9], ['תשעה', 9], ['עשר', 10], ['עשרה', 10],
]);
export function count(word: string) {
  return /^(?:[1-9]|1\d|20)$/u.test(word) ? Number(word) : counts.get(word);
}

// Attach a number only to its unit. No inference from a singular noun, ranges, or additions.
export function explicitQuantity({ before, noun, after }: Mention) {
  if (!noun) return;
  if (/(?:^|\s)(?:ועוד|עוד|לפחות|עד|תוספת|בערך|כמעט|בין|או|קומה|מספר|רחוב)(?:\s|$)/u.test(before) ||
      /(?:^|\s)(?:נוספ|וחצי|או |עד )/u.test(after)) return;
  const word = before.split(' ').at(-1)!.replace(/^ו[־-]?/u, '');
  const prefix = /^[1-9]\d{0,5}$/u.test(word) ? Number(word) : count(word);
  if (prefix && (prefix === 1 || plural.test(noun))) return prefix;
  if (!plural.test(noun) && /^(?:(?:זוגית|יחיד|ילדים|קטן|רגיל|גדול) )?(?:אחד|אחת)(?: |$)/u.test(after)) return 1;
}

const plural = /(?:ים|ות)$/u;

// The unit marker must qualify this noun, not another item or service in the message.
export function additionKind({ before, noun, after }: Mention) {
  if (!noun) return;
  if (plural.test(noun)) {
    if (/(?:^| )ו?עוד(?: \S+)?$/u.test(before) || /^(?:(?:קטנים|רגילים|גדולים) )?נוספ(?:ים|ות)(?: |$)/u.test(after)) return 'group';
  } else if (/(?:^| )ו?עוד(?: אחת| אחד| 1)?$/u.test(before)
    || /^(?:(?:אחד|אחת|קטן|רגיל|גדול) )?נוס(?:ף|פת)(?: |$)/u.test(after)) return 'single';
}

// An unrelated edit (e.g. a floor change) does not account for an extra item.
export function hasUnappliedAddition(text: string, previous: Lead, current: Lead) {
  const units = (lead: Lead, type: PossibleItem) => lead.moveDetails.items.reduce((total, item) =>
    total + (item.type === type ? item.quantity ?? 1 : 0), 0);
  return clausesOf(text).some(clause => itemSpans(clause.replace(/\s+/gu, ' ')).some(part => {
    if (!additionKind(part) || /(?:^| )אין(?: לי| לנו)?(?: עוד)?$/u.test(part.before)
      || current.conversation?.possibleItems.includes(part.type)) return false;
    const before = units(previous, part.type);
    return before > 0 && units(current, part.type) <= before;
  }));
}

type Color = NonNullable<ItemCharacteristics['color']>;
const colors = new Map<string, { masculine: Color; feminine: Color }>();
for (const masculine of itemColorSchema.options.filter(c => !c.endsWith('ה'))) {
  const stem = masculine.replace(/ם$/u, 'מ').replace(/ן$/u, 'נ');
  const feminine = itemColorSchema.parse(stem + 'ה');
  for (const word of [masculine, feminine, stem + 'ים', stem + 'ות']) colors.set(word, { masculine, feminine });
}

export function colorOf(text: string, type: PossibleItem): Color | undefined {
  const gender = feminine(type) ? 'feminine' : 'masculine';
  const found = new Set<Color>();
  for (const word of text.split(/\s+/u)) {
    const color = colors.get(word.replace(/^ה/u, '')) ?? colors.get(word.replace(/^וה?/u, ''));
    if (color) found.add(color[gender]);
  }
  if (found.size === 1) return [...found][0];
}

const marker = /^(?:אחד|אחת|ה?ראשו(?:ן|נה)|השני(?:י?ה)?|ה?שלישי(?:ת)?|1) /u;
function variantStart(part: string) {
  const [first, second] = part.split(' ');
  if (count(first) && second && colorOf(second, 'dresser')) return true;
  return marker.test(part.replace(/^ו/u, '')) || /^(?:ה?(?:קטן|גדול|רגיל|יחיד|זוגית)|בצבע|(?:עם |של )?\S+ דלתות)(?: |$)/u.test(part)
    || !!colorOf(part.split(' ')[0], 'dresser');
}

// Work on item-local spans rather than applying the last descriptor to every item.
// A neighbouring noun closes the span even if that item has no characteristics of its own.
export function byItem(text: string, lastQuestion?: NextQuestion, previous?: Lead) {
  const groups = new Map<PossibleItem, Mention[]>();
  const clauses = clausesOf(text).map(s => s.replace(/\s+/gu, ' '));
  let last: Mention | undefined;
  for (const clause of clauses) {
    const found = itemSpans(clause);
    // "I have another fridge, but it stays here" is not a confirmed extra unit.
    if (!found.length && last && additionKind(last) && /^(?:הוא|היא) נשאר(?:ת)?(?: |$)/u.test(clause)) {
      last.after = (last.after + ' ' + clause).trim();
      continue;
    }
    // Lists can be split by commas or a colon. Only continue a plural heading
    // when the next fragment starts with a unit or a distinguishing attribute.
    const prefix = found[0]?.before ?? clause;
    if (last && ((plural.test(last.noun) && variantStart(prefix)) || marker.test(prefix.replace(/^ו/u, '')))) {
      last.after = last.after ? last.after + ', ' + prefix : prefix;
      if (!found.length) continue;
    }
    // A detached numerical qualifier can still describe the preceding unique object.
    if (!found.length && last && /^(?:עם |של )?\S+ (?:דלתות|מושבים|מקומות)$/u.test(clause)) {
      last.after = (last.after + ' ' + clause).trim();
    }
    last = undefined;
    found.forEach(({ type, ...span }, i) => {
      const spans = groups.get(type) ?? [];
      if (i === found.length - 1) last = span;
      spans.push(span);
      groups.set(type, spans);
    });
  }
  const target = lastQuestion?.requirements.find(r => r.id === 'item.size')?.itemIndex;
  if (!groups.size && previous?.moveDetails.items.length === 1 && !previous.conversation?.pendingChange &&
    marker.test(clauses[0] ?? '') && (previous.moveDetails.items[0].quantity ?? 0) > 1) {
    const type = furniture.find(t => t === previous.moveDetails.items[0].type);
    if (type) groups.set(type, [{ before: '', noun: plurals[type], after: clauses.join(', ') }]);
  }
  if (previous && target !== undefined && !groups.size && clauses.length === 1) {
    const type = furniture.find(t => t === previous.moveDetails.items[target]?.type);
    if (type) groups.set(type, [{ before: '', noun: '', after: clauses[0] }]);
  }
  return groups;
}

type Unit = { after: string; quantity: number };

// A heading is a total, never another unit. Require complete coverage before
// attaching different variants to individual rows. Singular repetitions alone
// are not evidence of another unit of the same description.
export function listUnits(parts: Mention[]): { units: Unit[]; total?: number } | undefined {
  if (!parts.length || parts.some(p => !p.noun)) return;
  const heading = plural.test(parts[0].noun) ? parts[0] : undefined;
  const total = heading && explicitQuantity(heading);
  if (parts.length > 1) {
    const entries = heading ? parts.slice(1) : parts;
    if (entries.length < 2 || (total && total !== entries.length) || entries.some(p => plural.test(p.noun))) return;
    // A second definite reference may describe the first unit again.
    if (!heading && entries.slice(1).some(p => /^ו?ה/u.test(p.noun))) return;
    if (heading && heading.after) return;
    return { units: entries.map(p => ({ after: p.after.replace(marker, ''), quantity: 1 })), total };
  }
  const fragments = parts[0].after.split(/\s*[,;＋+]\s*ו?|\s+ו(?:עוד |גם )?/u);
  if (!heading && !marker.test(fragments[1] ?? '')) return;
  const units: Unit[] = [];
  for (const fragment of fragments) {
    const after = fragment.replace(marker, '').replace(/^היא |^הוא /u, '');
    const [prefix, second] = after.split(' ');
    const amount = second && !['דלתות', 'מושבים', 'מקומות'].includes(second) && count(prefix);
    const descriptor = amount ? after.slice(prefix.length + 1) : after;
    if (!variantStart(descriptor)) break;
    units.push({ after: descriptor, quantity: amount || 1 });
  }
  if (units.length > 1 && (!total || total === units.reduce((sum, unit) => sum + unit.quantity, 0))) return { units, total };
  if (!heading || !total) return;
  // Keep a stated group total even if only part of the group was described.
  const partial = units.length > 1 || marker.test(heading.after);
  return { total, units: [{ after: partial ? '' : heading.after, quantity: total }] };
}
