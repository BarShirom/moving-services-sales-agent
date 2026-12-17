import { createMoveItem } from '../createMoveItem.js';
import { formatCharacteristics } from '../formatCharacteristics.js';
import { itemCharacteristicsSchema, type ItemCharacteristics } from '../furnitureTypes.js';
import type { Lead, MoveItem } from '../lead.js';
import type { NextQuestion } from '../requirements/types.js';
import { clausesOf, mentions } from './intentEvidence.js';
import type { PossibleItem } from './targetedReply.js';
import type { TurnSignals } from './turnSignals.js';

type Mention = { before: string; noun: string; after: string };
const furniture = ['bed', 'wardrobe', 'dresser', 'refrigerator', 'sofa'] as const;

const counts = new Map<string, number>([
  ['אחד', 1], ['אחת', 1], ['שני', 2], ['שתי', 2], ['שניים', 2], ['שתיים', 2],
  ['שלושה', 3], ['שלוש', 3], ['שלש', 3], ['ארבע', 4], ['ארבעה', 4],
  ['חמש', 5], ['חמישה', 5], ['שש', 6], ['שישה', 6], ['שבע', 7], ['שבעה', 7],
  ['שמונה', 8], ['תשע', 9], ['תשעה', 9], ['עשר', 10], ['עשרה', 10],
]);
function count(word: string) {
  return /^(?:[1-9]|1\d|20)$/u.test(word) ? Number(word) : counts.get(word);
}

// Attach a number only to its unit. No inference from a singular noun, ranges, or additions.
function explicitQuantity({ before, noun, after }: Mention) {
  if (!noun) return;
  if (/(?:^|\s)(?:ועוד|עוד|לפחות|עד|תוספת|בערך|כמעט|בין|או|קומה|מספר|רחוב)(?:\s|$)/u.test(before) ||
      /(?:^|\s)(?:נוספ|וחצי|או |עד )/u.test(after)) return;
  const prefix = count(before.split(' ').at(-1)!.replace(/^ו-?/u, ''));
  if (prefix && (prefix === 1 || /ים$|ות$/u.test(noun))) return prefix;
  if (/^(?:(?:זוגית|יחיד|ילדים|קטן|רגיל|גדול) )?(?:אחד|אחת)(?: |$)/u.test(after)) return 1;
}

function reconcileCount(item: MoveItem, prior: MoveItem | undefined, part: Mention, extra: ItemCharacteristics) {
  const total = explicitQuantity(part);
  const countFromDescriptor = item.quantity !== null && (item.quantity === extra.doorCount ||
    item.quantity === extra.seatingCapacity || (extra.bedType === 'DOUBLE' && item.quantity === 2) ||
    extra.notes?.some(note => /[×xX*]/u.test(note) && note.split(/[×xX*]/u).map(Number).includes(item.quantity!)));
  const incremental = /(?:^| )ו?עוד(?: \S+)?$/u.test(part.before) || /^נוספ/u.test(part.after);
  if (incremental || (countFromDescriptor && total !== item.quantity)) item.quantity = prior?.quantity ?? null;
  if (total && item.quantity === null && prior?.quantity == null) item.quantity = total;
}

const unsafe = /(?:^|\s)(?:לא|אל|בלי|ללא|אם|אין|או|במקום|האם|להשאיר|להוציא|להסיר|תוציאו|תסירו)(?:\s|$)|[?？]/u;
const correction = /(?:תיקון|מתקן|טעיתי|בעצם|התכוונתי|לא נכון|מעדכ[נת])/u;

// Work on item-local spans rather than applying the last descriptor to every item.
// A neighbouring noun closes the span even if that item has no characteristics of its own.
function byItem(text: string, lastQuestion: NextQuestion | undefined, previous: Lead) {
  const groups = new Map<PossibleItem, Mention[]>();
  const clauses = clausesOf(text).map(s => s.replace(/\s+/gu, ' '));
  let last: Mention | undefined;
  for (const clause of clauses) {
    const found = mentions(clause);
    // A detached numerical qualifier can still describe the preceding unique object.
    if (!found.length && last && /^(?:עם |של )?\S+ (?:דלתות|מושבים|מקומות)$/u.test(clause)) {
      last.after = (last.after + ' ' + clause).trim();
    }
    last = undefined;
    found.forEach(({ type, start, end }, i) => {
      const before = clause.slice(found[i - 1]?.end ?? 0, start).trim();
      const after = clause.slice(end, found[i + 1]?.start).trim();
      const spans = groups.get(type) ?? [];
      const span = { before, noun: clause.slice(start, end), after };
      if (found.length === 1) last = span;
      spans.push(span);
      groups.set(type, spans);
    });
  }
  const target = lastQuestion?.requirements.find(r => r.id === 'item.size')?.itemIndex;
  if (target !== undefined && !groups.size && clauses.length === 1) {
    const type = furniture.find(t => t === previous.moveDetails.items[target]?.type);
    if (type) groups.set(type, [{ before: '', noun: '', after: clauses[0] }]);
  }
  return groups;
}

// Keep owner-only descriptors from a finite vocabulary. Never copy a whole message or
// assume the orientation/units of an unlabelled pair such as a bed's 160×190.
function characteristics(type: PossibleItem, after: string): ItemCharacteristics {
  const result: ItemCharacteristics = {};
  if (type === 'bed') {
    if (/^(?:ה?זוגית|זוגיות)(?: |$)/u.test(after)) result.bedType = 'DOUBLE';
    if (/^(?:ה?יחיד|בודדת)(?: |$)/u.test(after)) result.bedType = 'SINGLE';
    if (/^ל?(?:ילדים|ילד|ילדה|ילדות)(?: |$)/u.test(after)) result.bedType = 'CHILDREN';
  }
  if (type === 'wardrobe' || type === 'refrigerator') {
    const doors = count(after.match(/(?:^| )(\S+) דלתות(?: |$)/u)?.[1] ?? '');
    if (doors) result.doorCount = doors;
    else if (/דלת אחת/u.test(after)) result.doorCount = 1;
  }
  if (type === 'sofa') {
    if (/פינתית|פינה|בצורת [רL]/iu.test(after)) result.sofaShape = 'CORNER';
    else if (/ישרה/u.test(after)) result.sofaShape = 'STRAIGHT';
    else if (/בצורת [חU]/iu.test(after)) result.sofaShape = 'U_SHAPED';
    const seats = count(after.match(/(?:^| )(\S+) (?:מושבים|מקומות)(?: |$)/u)?.[1] ?? '');
    if (seats) result.seatingCapacity = seats;
    else if (/(?:דו|תלת)[ ־-]מושבית/u.test(after)) result.seatingCapacity = /תלת/u.test(after) ? 3 : 2;
  }
  if (type !== 'refrigerator') {
    if (/(?:^| )מפורק(?:ת|ות|ים)?(?: |$)/u.test(after)) result.assemblyState = 'DISASSEMBLED';
    else if (/(?:^| )מורכב(?:ת|ות|ים)?(?: |$)/u.test(after)) result.assemblyState = 'ASSEMBLED';
  }
  const notes = after.match(/(?<![\p{L}\d.])(?:קומתיים|תינוק|נוער|אחת וחצי|עם ארגז מצעים|הזזה|זכוכית|עץ מלא|מתכת|שזלונג|נפתחת|עם מזרן|מגירות|\d{2,3}\s?[×xX*]\s?\d{2,3}(?:\s?[×xX*]\s?\d{2,3})?)(?![\p{L}\d.])/gu);
  if (notes) result.notes = [...new Set(notes)].slice(0, 4);
  return result;
}

function combine(previous: ItemCharacteristics = {}, extra: ItemCharacteristics, replace: boolean) {
  const values = replace ? { ...previous, ...extra } : { ...extra, ...previous };
  const notes = [...new Set([...(previous.notes ?? []), ...(extra.notes ?? [])])];
  if (notes.length) values.notes = notes.slice(0, 4);
  return itemCharacteristicsSchema.parse(values);
}

function describe(item: MoveItem, details: ItemCharacteristics) {
  const description = formatCharacteristics(details);
  if (!description) return;
  // The existing four-door size band already records this exact fact. Duplicating
  // it in the free-text field disables the established singular pricing assumption.
  if (item.type === 'refrigerator' && item.sizeCategory === 'FOUR_DOOR' &&
    details.doorCount === 4 && !details.notes && !item.description) {
    item.characteristics = details;
    return;
  }
  const prior = item.characteristics && formatCharacteristics(item.characteristics);
  const original = item.description ?? '';
  const prefix = prior && original.endsWith(prior) ? original.slice(0, -prior.length) : original && original + ' · ';
  item.characteristics = details;
  item.description = prefix + description;
}

function affirmativeSofa({ before, noun, after }: Mention, included: boolean) {
  if (!noun || unsafe.test(before + ' ' + after) ||
    /אולי|ייתכן|כנראה|יש מצב|מתלבט|בספק|לזרוק|לפנות|נמכר|מכרתי|נשאר|למסירה|חושב/u.test(before + ' ' + after)) return false;
  return included || !before || /(?:לוקחים|יש לי|יש גם|כולל|הובלת|הובלה של)/u.test(before)
    || /^(?:עוברת|עוברות|להובלה)(?: |$)/u.test(after) || noun.startsWith('ו');
}

/** Enrich only the current detached lead after inventory resolution. No new pricing categories.
 * Ambiguous rows never receive an arbitrary item's attributes. Service flags and validated
 * dimension axes remain separate from the current physical state and descriptive notes. */
export function enrichFurniture(previous: Lead, current: Lead, text: string, signals: TurnSignals, lastQuestion?: NextQuestion): void {
  const groups = byItem(text, lastQuestion, previous);
  const memory = current.conversation;
  for (const type of furniture) {
    const parts = groups.get(type) ?? [];
    const action = signals.inventory.find(i => i.type === type)?.action;
    const old = previous.moveDetails.items.find(i => i.type === type);
    const rows = current.moveDetails.items.filter(item => item.type === type);
    const tentative = memory?.possibleItems.includes(type);
    const saved = previous.conversation?.possibleCharacteristics?.[type];
    if (!tentative && memory?.possibleCharacteristics) {
      delete memory.possibleCharacteristics[type];
      if (!Object.keys(memory.possibleCharacteristics).length) delete memory.possibleCharacteristics;
    }
    if (rows.length > 1 || action === 'protect' || action === 'exclude' || signals.ambiguousRemoval) continue;
    const part = parts[0];
    if (!rows.length && !tentative && type === 'sofa' && !old && parts.length === 1 && action !== 'possible'
      && affirmativeSofa(part, action === 'include') && !previous.conversation?.possibleItems.includes(type)) {
      const sofa = createMoveItem(type);
      current.moveDetails.items.push(sofa);
      rows.push(sofa);
    }
    const item = rows[0];
    if (saved && item && !old) describe(item, saved);
    if (!part || (!item && !tentative)) continue;
    const readable = parts.filter(p => !unsafe.test(p.before + ' ' + p.after) &&
      !/(?:אולי|יתכן|בספק|כנראה)/u.test(p.after));
    if (!readable.length) continue;
    const details = readable.map(p => characteristics(type, p.after));
    if (readable.length > 1) {
      // A single supported type can correspond to distinct units. Keep descriptions for
      // review without assigning a shared type, count or size to the whole group.
      const alternatives = [...new Set(details.map(formatCharacteristics).filter(Boolean))];
      if (item && alternatives.length > 1) {
        const note = ('לבדיקה ידנית · ' + alternatives.join(' / ')).slice(0, 64);
        describe(item, combine(item.characteristics, { notes: [note] }, false));
      }
      continue;
    }
    const extra = details[0];
    if (tentative && memory) {
      if (formatCharacteristics(extra)) (memory.possibleCharacteristics ??= {})[type] = combine(saved, extra, correction.test(text));
      continue;
    }
    if (!item) continue;
    reconcileCount(item, old, readable[0], extra);
    if ((item.quantity ?? 1) > 1 && !/ים$|ות$/u.test(readable[0].noun)) continue;
    const updated = combine(item.characteristics, extra, correction.test(text));
    if (item.sizeCategory === 'FOUR_DOOR' && updated.doorCount && updated.doorCount !== 4) {
      // A corrected door count must not leave an obsolete priceable four-door band.
      item.sizeCategory = null;
    }
    describe(item, updated);
  }
}
