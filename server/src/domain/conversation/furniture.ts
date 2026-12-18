import { isDeepStrictEqual } from 'node:util';
import { isItemType } from '../itemTypes.js';
import { createMoveItem } from '../createMoveItem.js';
import { formatCharacteristics } from '../formatCharacteristics.js';
import { itemCharacteristicsSchema, type ItemCharacteristics } from '../furnitureTypes.js';
import type { Lead, MoveItem } from '../lead.js';
import type { NextQuestion } from '../requirements/types.js';
import { REFRIGERATOR_SIZES } from '../extraction/patterns.js';
import { additionKind, byItem, colorOf, count, explicitQuantity, furniture, listUnits, type Mention } from './furnitureList.js';
import { clausesOf, mentions } from './intentEvidence.js';
import { byDescriptor } from './removal.js';
import type { PossibleItem } from './targetedReply.js';
import type { TurnSignals } from './turnSignals.js';

export { count, colorOf } from './furnitureList.js';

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

// Keep owner-only descriptors from a finite vocabulary. Never copy a whole message or
// assume the orientation/units of an unlabelled pair such as a bed's 160×190.
function characteristics(type: PossibleItem, after: string): ItemCharacteristics {
  const result: ItemCharacteristics = {};
  // A location or a street name later in this span is not a color qualifier.
  const descriptors = after.split(/(?:^| )ו?(?:להעביר|להוביל|בכתובת|ברחוב|ברח׳|מבית|מקומה|קומה|באיסוף|בפריקה)(?: |$)/u)[0];
  const color = colorOf(descriptors, type);
  if (color) result.color = color;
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
  if (type === 'table' && /^ה?אוכל(?: |$)/u.test(after)) result.notes = ['אוכל'];
  if (notes) result.notes = [...new Set([...(result.notes ?? []), ...notes])].slice(0, 4);
  return result;
}

function combine(previous: ItemCharacteristics = {}, extra: ItemCharacteristics, replace: boolean) {
  const values = replace ? { ...previous, ...extra } : { ...extra, ...previous };
  const notes = [...new Set([...(previous.notes ?? []), ...(extra.notes ?? [])])];
  if (notes.length) values.notes = notes.slice(0, 4);
  return itemCharacteristicsSchema.parse(values);
}

export function describe(item: MoveItem, details: ItemCharacteristics) {
  const description = formatCharacteristics(details);
  if (!description) return;
  // The existing four-door size band already records this exact fact. Duplicating
  // it in the free-text field disables the established singular pricing assumption.
  if (item.type === 'refrigerator' && item.sizeCategory === 'FOUR_DOOR' &&
    details.doorCount === 4 && !details.notes && !details.color && !item.description) {
    item.characteristics = details;
    return;
  }
  const prior = item.characteristics && formatCharacteristics(item.characteristics);
  const original = item.description ?? '';
  const prefix = prior && original.endsWith(prior) ? original.slice(0, -prior.length) : original && original + ' · ';
  item.characteristics = details;
  item.description = prefix + description;
}

function fridgeSize(text: string) {
  const size = text.match(/^ה?(קטנים|קטן|גדול(?:ים)?|רגיל(?:ים)?)(?: |$)/u)?.[1];
  return size ? REFRIGERATOR_SIZES[size === 'קטנים' ? 'קטן' : size.replace(/ים$/u, '')] : undefined;
}

function variant(type: PossibleItem, after: string, quantity: number) {
  const item = createMoveItem(type);
  item.quantity = quantity;
  const details = characteristics(type, after);
  if (type === 'refrigerator') {
    item.sizeCategory = details.doorCount === 4 ? 'FOUR_DOOR' : fridgeSize(after) ?? null;
  }
  describe(item, details);
  return item;
}

function parseList(type: PossibleItem, parts: Mention[]) {
  if (parts.some(({ before, after }) => unsafe.test(before + ' ' + after)
    || /אולי|יתכן|בספק|כנראה|נשאר|נמכר|מכרתי|למסירה|במקום|תיקון|בעצם|התכוונתי/u.test(before + ' ' + after))) return;
  const list = listUnits(parts);
  if (!list) return;
  const result = new Map<string, MoveItem>();
  for (const { after, quantity } of list.units) {
    const item = variant(type, after, quantity);
    const key = JSON.stringify([item.sizeCategory, item.characteristics]);
    if (list.units.length > 1 && !item.sizeCategory && !item.characteristics) return;
    const same = result.get(key);
    if (same) {
      if (!list.total) return; // A repeated descriptor could be a restatement.
      same.quantity = same.quantity! + quantity;
    } else result.set(key, item);
  }
  return [...result.values()];
}

/** Resolve explicit list structure only. The caller owns inclusion and change decisions. */
export function explicitInventory(text: string, type: PossibleItem): MoveItem[] | undefined {
  return parseList(type, byItem(text).get(type) ?? []);
}

// An aggregate patch cannot describe a particular new unit. Restore the
// pre-turn facts first, then accept only a clearly identified extra unit or
// a complete allocation of a previously bare, known quantity.
function refineExisting(current: Lead, type: PossibleItem, old: MoveItem, merged: MoveItem, parts: Mention[], include: boolean) {
  const items = current.moveDetails.items;
  const at = items.indexOf(merged);
  const part = parts[0];
  const addition = parts.length === 1 && additionKind(part);
  if (addition) {
    items[at] = structuredClone(old);
    if (addition === 'group') return true;
    const declared = /^(?:יש (?:לי |לנו )?(?:גם )?)?עוד(?: אחד| אחת| 1)?$/u.test(part.before);
    if (!affirmativeManual(part, include || declared)) return true;
    const extra = variant(type, part.after.replace(/^נוס(?:ף|פת) /u, ''), 1);
    const distinct = (['color', 'bedType', 'doorCount', 'sofaShape', 'seatingCapacity'] as const)
      .some(key => old.characteristics?.[key] && extra.characteristics?.[key] &&
        old.characteristics[key] !== extra.characteristics[key]);
    // An explicit additional appliance can have the same size band. Keep separate
    // photo, dimensions and service requirements even if the model supplied a total.
    if (distinct || (type === 'refrigerator' && extra.sizeCategory)) items.push(extra);
    return true;
  }
  if (!old.quantity || old.quantity < 2) return false;
  const group = parseList(type, parts);
  if (!group || group.length < 2) return false;
  items[at] = structuredClone(old);
  if (group.reduce((sum, row) => sum + row.quantity!, 0) !== old.quantity ||
    !isDeepStrictEqual(old, { ...createMoveItem(type), quantity: old.quantity })) return true;
  // Append the remaining units so unrelated deferred item indices stay stable.
  const firstNew = items.length;
  items[at] = group[0];
  items.push(...group.slice(1));
  const memory = current.conversation;
  if (memory) memory.deferred = memory.deferred.flatMap(ref => ref.itemIndex === at
    ? group.map((_, i) => i === 0 ? ref : { ...ref, itemIndex: firstNew + i - 1 }) : [ref]);
  return true;
}

// Resolve a correction against the pre-turn rows. A pair of color swaps must
// not match the result of the first edit. Reject conflicting or stale targets
// before changing any row. Only bounded physical descriptors can be edited.
function correctVariants(previous: Lead, rows: MoveItem[], type: PossibleItem, text: string) {
  if (!correction.test(text) || unsafe.test(text) || /אולי|יתכן|כנראה|בספק/u.test(text)) return;
  const indices = previous.moveDetails.items.flatMap((item, i) => item.type === type ? [i] : []);
  if (indices.length !== rows.length) return;
  const updates = new Map<MoveItem, { details: ItemCharacteristics; size?: string }>();
  const fragments = clausesOf(text).flatMap(c => c.split(/\s+ו(?=ה|שידה|ארון|מקרר|מיט[הת])/u));
  let subject: PossibleItem | undefined;
  for (const fragment of fragments) {
    const value = fragment.replace(/\s+/gu, ' ').replace(/^(?:ו?(?:תיקון|בעצם|טעיתי|רק|מתקן|מעדכן) )+/u, '').replace(/^ו/u, '');
    const nouns = mentions(value);
    if (nouns.length) subject = nouns[0].type;
    if (subject !== type || (!nouns.length && !value.startsWith('ה'))) continue;
    const match = /^(.+?) (?:(?:היא|הוא|בעצם|עכשיו|בצבע|בגודל|עם|של) )*(\S+ דלתות|דלת אחת|\S+)$/u.exec(value);
    if (!match || nouns.length > 1) return;
    const [, reference, replacement] = match;
    const index = byDescriptor(previous, type, reference, indices);
    if (index === undefined) return;
    const item = rows[indices.indexOf(index)];
    const details = characteristics(type, replacement);
    const size = type === 'refrigerator' ? fridgeSize(replacement) : undefined;
    if (!details.color && !details.doorCount && !details.bedType && !size) return;
    if (updates.has(item) || (size && item.characteristics?.doorCount === 4)) return;
    updates.set(item, { details, size });
  }
  for (const [item, { details, size }] of updates) {
    if (size) item.sizeCategory = size;
    if (item.type === 'refrigerator' && details.doorCount) {
      if (details.doorCount === 4) item.sizeCategory = 'FOUR_DOOR';
      else if (item.sizeCategory === 'FOUR_DOOR') item.sizeCategory = null;
    }
    describe(item, combine(item.characteristics, details, true));
  }
}

function affirmativeManual({ before, noun, after }: Mention, included: boolean) {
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
    if (action === 'protect' || action === 'exclude' || signals.ambiguousRemoval) continue;
    const decision = previous.conversation?.removalScope;
    if (decision && old && (!decision.types.length || decision.types.includes(type))) continue;
    if (rows.length > 1) {
      if (!tentative && action !== 'possible' && parts.length) correctVariants(previous, rows, type, text);
      continue;
    }
    if (old && rows[0] && !tentative && action !== 'possible'
      && refineExisting(current, type, old, rows[0], parts, action === 'include')) continue;
    // Only a new inventory group can be expanded here. Never clone a model's
    // group-level size, dimensions, photo or service claims onto individual units.
    if (!old && !tentative && !saved && action !== 'possible' && !previous.conversation?.possibleItems.includes(type)) {
      const group = parseList(type, parts);
      if (group) {
        const items = current.moveDetails.items;
        if (!rows.length) items.push(...group);
        else if (group.length > 1) items.splice(items.indexOf(rows[0]), 1, ...group);
        else {
          const [total] = group;
          rows[0].quantity = total.quantity;
          // A proposed band for a partly described group cannot apply to all units.
          if (type === 'refrigerator') rows[0].sizeCategory = total.sizeCategory;
          if (total.characteristics) describe(rows[0], total.characteristics);
        }
        continue;
      }
    }
    const part = parts[0];
    // Schema-backed types normally require an extracted row. A direct
    // affirmative predicate about this subject is independent evidence.
    const localItem = !isItemType(type) || signals.affirmed.has(type);
    if (localItem && !rows.length && !tentative && !old && parts.length === 1 && action !== 'possible'
      && affirmativeManual(part, action === 'include') && !previous.conversation?.possibleItems.includes(type)) {
      const manual = createMoveItem(type);
      current.moveDetails.items.push(manual);
      rows.push(manual);
    }
    const item = rows[0];
    if (saved && item && !old) describe(item, saved);
    if (!part || (!item && !tentative)) continue;
    // Descriptors before a condition still describe a tentative item.
    const local = tentative ? parts.map(p => ({ ...p, after: p.after.split(/ (?:תלוי אם|אם|בתנאי|אולי) /u)[0] })) : parts;
    const readable = local.filter(p => !unsafe.test(p.before + ' ' + p.after) &&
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
