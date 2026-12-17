import { createHash, randomUUID } from 'node:crypto';
import type { Lead, MoveItem } from '../lead.js';
import { definiteItem, distinguishingLabel, feminine, names, plural, singular } from '../itemDisplay.js';
import { clausesOf, mentions } from './intentEvidence.js';
import { colorOf, count } from './furnitureList.js';
import type { PossibleItem } from './targetedReply.js';

// Indexes are meaningful only within one immutable ordered inventory revision.
// No identifier from a model, a customer or a price component can select a row.
type Target = { index: number; units: number };
export type RemovalScope = {
  inventoryKey: string;
  confirmationId: string;
  types: PossibleItem[];
  targets: Target[];
};

function inventoryKey(lead: Lead) {
  return createHash('sha256').update(JSON.stringify([lead.id, lead.moveDetails.items])).digest('hex');
}
function indices(lead: Lead, type: PossibleItem) {
  return lead.moveDetails.items.flatMap((item, i) => item.type === type ? [i] : []);
}
function total(row: MoveItem) { return row.quantity ?? 1; }
function whole(lead: Lead, index: number): Target {
  return { index, units: total(lead.moveDetails.items[index]) };
}
export function currentScope(lead: Lead, scope: RemovalScope) {
  return scope.inventoryKey === inventoryKey(lead);
}

const ordinal = /(?:^|\s)ה(ראשו(?:ן|נה)|שני(?:יה|ה)?|שלישי(?:ת)?|רביעי(?:ת)?)(?!\p{L})/gu;
const sizes: Record<string, string> = { קטן: 'SMALL', רגיל: 'REGULAR', גדול: 'LARGE' };
const quantity = (word: string) => /^[1-9]\d{0,5}$/u.test(word) ? Number(word) : count(word);
const all = /^(?:כולן|כולם|הכול|הכל|כל ה?כמות)$/u;
const both = /^(?:שתיהן|שתיהן יחד|שניהם|שתיהן גם יחד|שתיהן ביחד|שניהם יחד)$/u;
const instruction = /^(?:(?:רגע|בעצם|בבקשה|אז|רק) )*(?:(?:להסיר|להוריד|להוציא|תורידו?|תוציאו?|תסירו?|בלי|ללא|להשאיר בבית|לא להעביר|לא צריך להעביר) )?(?:מהרשימה )?(?:רק )?(?:את )?/u;
const keep = /^(?:(?:בעצם|רגע|אז|בבקשה) )*(?:תשאירו?|להשאיר|אל תורידו?|אל תוציאו?|אל תסירו?|לא להסיר|לא להוריד) (?:את )?/u;
const undecided = /[?？]|(?:^|\s)(?:או|אולי|אם|בתנאי|כנראה|לא בטוח|בין|עד|בערך)(?:\s|$)/u;

function reference(text: string) {
  return text.trim().replace(instruction, '').replace(/(?: (?:רק|בלבד|בבקשה|מהרשימה))+$/u, '')
    .replace(/ (?:בסוף )?(?:נשאר(?:ת|ים|ות)?|לא עובר(?:ת|ים|ות)?)(?: (?:בבית|בדירה|כאן|פה|אצל ההורים))?$/u, '').trim();
}

// Match every supported part of a description against the same row. A conflict,
// an absent description or an unrecognized residue cannot name a different unit.
export function byDescriptor(lead: Lead, type: PossibleItem, value: string, candidates: number[]) {
  const parts = mentions(value);
  if (parts.length > 1 || parts.some(m => m.type !== type)) return;
  const noun = parts[0];
  let rest = noun ? (value.slice(0, noun.start) + ' ' + value.slice(noun.end)).trim() : value;
  const predicates: ((row: MoveItem, position: number) => boolean)[] = [];
  rest = rest.replace(ordinal, (_, order: string) => {
    const index = order.startsWith('ראשו') ? 0 : order.startsWith('שני') ? 1 : order.startsWith('שלישי') ? 2 : 3;
    // Row ordinals and unit ordinals disagree for mixed groups.
    const singles = candidates.every(i => total(lead.moveDetails.items[i]) === 1);
    predicates.push((_, i) => singles && i === index);
    return ' ';
  });
  rest = rest.replace(/(?:^|\s)(?:עם )?דלת אחת(?!\p{L})/gu, () => {
    predicates.push(item => item.characteristics?.doorCount === 1);
    return ' ';
  });
  rest = rest.replace(/(?:^|\s)(?:עם |בעל(?:ת)? )?(\S+) דלתות(?!\p{L})/gu, (_, word: string) => {
    const doors = count(word);
    predicates.push(item => !!doors && (item.characteristics?.doorCount ?? (item.sizeCategory === 'FOUR_DOOR' ? 4 : null)) === doors);
    return ' ';
  });
  for (const word of rest.split(/\s+/u).filter(Boolean)) {
    const bare = word.replace(/^ה/u, '');
    const color = colorOf(bare, type);
    if (color) predicates.push(item => item.characteristics?.color === color);
    else if (type === 'table' && bare === 'אוכל') predicates.push(item => item.characteristics?.notes?.includes('אוכל') === true);
    else if (type === 'bed' && ['יחיד', 'זוגית', 'ילדים'].includes(bare)) {
      predicates.push(item => item.characteristics?.bedType === (bare === 'יחיד' ? 'SINGLE' : bare === 'זוגית' ? 'DOUBLE' : 'CHILDREN'));
    } else if (type === 'refrigerator' && sizes[bare]) predicates.push(item => item.sizeCategory === sizes[bare]);
    else if (word !== 'בצבע') return;
  }
  if (!predicates.length) return;
  const matches = candidates.filter((index, position) => predicates.every(p => p(lead.moveDetails.items[index], position)));
  return matches.length === 1 ? matches[0] : undefined;
}

function select(lead: Lead, type: PossibleItem, text: string): Target[] | undefined {
  const candidates = indices(lead, type);
  if (!candidates.length || undecided.test(text)) return;
  const value = reference(text);
  const units = candidates.reduce((n, i) => n + total(lead.moveDetails.items[i]), 0);
  const subjects = mentions(value);
  const noun = subjects.length === 1 && subjects[0].type === type ? subjects[0] : undefined;
  const prefix = noun ? value.slice(0, noun.start).trim() : '';
  const plain = noun && noun.end === value.length;
  if (all.test(value) || (both.test(value) && units === 2)
    || (plain && (prefix === 'כל' || units === 2 && (prefix === 'שתי' || prefix === 'שני')))) {
    return candidates.map(i => whole(lead, i));
  }
  const group = /^(\S+) מ(ה\S+(?: .*)?)$/u.exec(value);
  const index = byDescriptor(lead, type, group?.[2] ?? value, candidates);
  if (index !== undefined) {
    const available = total(lead.moveDetails.items[index]);
    if (!group && available === 1) return [whole(lead, index)];
    const requested = group && quantity(group[1]);
    if (requested && requested <= available) return [{ index, units: requested }];
  }
  if (candidates.length !== 1) return;
  const [only] = candidates;
  const item = lead.moveDetails.items[only];
  const amount = plain ? prefix : value;
  const part = /^(\S+) מתוך (\S+)$/u.exec(amount);
  if (part && quantity(part[2]) !== item.quantity) return;
  const requested = quantity(part?.[1] ?? amount);
  if (requested && item.quantity && requested <= item.quantity) return [{ index: only, units: requested }];
  return plain && !prefix && units === 1 && !(type === 'box' && !item.quantity) ? [whole(lead, only)] : undefined;
}

export function removalScope(lead: Lead, types: PossibleItem[], targets: Target[] = []): RemovalScope {
  return { inventoryKey: inventoryKey(lead), confirmationId: randomUUID(), types, targets };
}

// A single item can also appear in a coordinated list or before a verb.
// Never fall back to it if a requested attribute or amount did not match.
function unqualified(clause: string, type: PossibleItem) {
  if (undecided.test(clause)) return false;
  const subjects = mentions(clause);
  if (subjects.filter(m => m.type === type).length !== 1) return false;
  const rest = subjects.map((m, i) => clause.slice(m.end, subjects[i + 1]?.start).trim()).filter(Boolean).join(' ');
  const before = clause.slice(0, subjects[0].start).trim();
  return !/(?:^| )(?:\d+|אחת|אחד|שתי|שני|כל|חלק)$/u.test(before)
    && /^(?:ואת|את|תורידו|תסירו|תוציאו|תשאירו|נשאר(?:ת)?|נשאיר|לא עובר(?:ת)?|לא צריך|לא להוביל|לא להעביר)?(?: (?:בבית|בדירה|אצל ההורים|מהרשימה))?$/u.test(rest);
}

// Called only for types the intent layer has already identified for removal.
export function requestedScope(lead: Lead, types: PossibleItem[], text: string): RemovalScope {
  const targets: Target[] = [];
  const parts = clausesOf(text);
  for (const type of types) {
    const rows = indices(lead, type);
    const clauses = parts.filter(part => mentions(part).some(m => m.type === type));
    const scoped = clauses.length === 1 ? select(lead, type, clauses[0])
      : clauses.length === 2 && rows.length > 1 ? contrastingTarget(lead, type, clauses) : undefined;
    if (scoped) targets.push(...scoped);
    else if (rows.length === 1 && total(lead.moveDetails.items[rows[0]]) === 1 && type !== 'box'
      && (!clauses.length || (clauses.length === 1 && unqualified(clauses[0], type)))) {
      targets.push(whole(lead, rows[0]));
    } else return removalScope(lead, [type]);
  }
  return removalScope(lead, types, targets);
}

function contrastingTarget(lead: Lead, type: PossibleItem, clauses: string[]) {
  for (const [i, clause] of clauses.entries()) {
    const selected = select(lead, type, clause);
    if (selected && keptClause(lead, clauses[1 - i], type, selected)) return selected;
  }
}

function keptClause(lead: Lead, text: string, type: PossibleItem, targets: Target[]) {
  const match = /^(.+?) (?:כן )?(?:עובר(?:ת|ים|ות)?|מגיע(?:ה|ים|ות)? איתנו|נשאר(?:ת|ים|ות)? (?:ברשימה|בהובלה))$/u.exec(text);
  if (!match) return false;
  return match[1].split(/\s+ו/u).every(subject => {
    const name = reference(subject);
    const named = mentions(name);
    if (named.length === 1 && named[0].start === 0 && named[0].end === name.length) {
      return indices(lead, named[0].type).length > 0 && !targets.some(t => lead.moveDetails.items[t.index].type === named[0].type);
    }
    const other = byDescriptor(lead, type, name, indices(lead, type));
    return other !== undefined && !targets.some(t => t.index === other);
  });
}

// Only a complete answer to the question actually presented can take the local
// path. A selection creates a new confirmation, never an immediate removal.
export function contextualSelection(lead: Lead, scope: RemovalScope, text: string) {
  if (scope.types.length !== 1 || !currentScope(lead, scope) || undecided.test(text)) return;
  const [type] = scope.types;
  const [first, ...more] = clausesOf(text);
  if (!first) return;
  if (keep.test(first) && !more.length) {
    const object = first.replace(keep, '').replace(/ (?:ברשימה|בהובלה)$/u, '');
    if (select(lead, type, object)) return 'keep';
    return;
  }
  const targets = select(lead, type, first);
  if (targets && more.every(part => keptClause(lead, part, type, targets))) return targets;
}

function groupName(item: MoveItem, type: PossibleItem) {
  const color = item.characteristics?.color;
  const suffix = !color ? '' : ' ' + color.replace(/ה$/u, '').replace(/ם$/u, 'מ').replace(/ן$/u, 'נ')
    + (feminine(type) ? 'ות' : 'ים');
  return total(item) + ' ' + plural[type] + suffix;
}

function targetName(lead: Lead, target: Target) {
  const item = lead.moveDetails.items[target.index];
  const type = item.type as PossibleItem;
  if (total(item) > 1) {
    const amount = target.units === 1 ? singular[type] + (feminine(type) ? ' אחת' : ' אחד') : target.units + ' ' + plural[type];
    if (target.units === total(item)) return groupName(item, type);
    if (indices(lead, type).length > 1) return amount + ' מתוך ' + groupName(item, type);
    return amount + ' מתוך ' + total(item);
  }
  const label = definiteItem(item, names[type]);
  const rows = indices(lead, type);
  if (rows.filter(i => definiteItem(lead.moveDetails.items[i], names[type]) === label).length > 1) {
    return label + ' מספר ' + (rows.indexOf(target.index) + 1);
  }
  return label;
}

function removalLabel(lead: Lead, scope: RemovalScope) {
  return scope.targets.map(target => targetName(lead, target)).join(' ואת ');
}

export function removalQuestion(lead: Lead, scope: RemovalScope): string {
  if (scope.targets.length) {
    const [target] = scope.targets;
    const partial = scope.targets.length === 1 && target.units < total(lead.moveDetails.items[target.index]);
    if (partial) return 'רק לוודא, להסיר ' + removalLabel(lead, scope) + ' ולהשאיר ' +
      (total(lead.moveDetails.items[target.index]) - target.units) + ' ברשימה?';
    return 'רק לוודא, להסיר את ' + removalLabel(lead, scope) + ' מהרשימה?';
  }
  if (scope.types.length === 1) {
    const [type] = scope.types;
    const rows = indices(lead, type);
    if (rows.length > 1) {
      if (rows.some(i => total(lead.moveDetails.items[i]) > 1)) {
        const groups = rows.map(i => lead.moveDetails.items[i]).map(item =>
          total(item) > 1 ? groupName(item, type) : definiteItem(item, names[type]));
        return 'ברשימה יש ' + groups.join(', ') + '. מאיזו קבוצה להסיר וכמה?';
      }
      const options = rows.map(index => {
        const item = lead.moveDetails.items[index];
        const label = distinguishingLabel(item);
        return label.startsWith('עם ') ? definiteItem(item, names[type]) : label;
      });
      const ask = (feminine(type) ? 'איזו ' : 'איזה ') + singular[type] + ' להוריד';
      if (options.every(Boolean) && new Set(options).size === rows.length && rows.length <= 4) {
        return ask + ', את ' + options.join(' או את ') + '?';
      }
      return ask + '? יש ' + rows.length + ' ' + plural[type] + '. אפשר לציין מיקום ברשימה או פרט מזהה.';
    }
    if (rows.length === 1 && type !== 'box' && total(lead.moveDetails.items[rows[0]]) === 1) {
      return 'ברשימה מופיע רק פריט אחד מהסוג הזה (' + definiteItem(lead.moveDetails.items[rows[0]], names[type])
        + '). אפשר לציין במפורש מה להסיר, או לענות לא ולהשאיר את הרשימה כפי שהיא.';
    }
    if (rows.length === 1 && (type === 'box' || total(lead.moveDetails.items[rows[0]]) > 1)) {
      return 'כמה ' + plural[type] + ' להסיר מהרשימה?';
    }
  }
  return 'איזה פריט להסיר? אפשר לציין את שם הפריט, או לענות לא כדי להשאיר את הרשימה כמו שהיא.';
}

export function commitRemoval(lead: Lead, scope: RemovalScope): string | undefined {
  if (!currentScope(lead, scope) || !scope.targets.length) return;
  const targets = new Map(scope.targets.map(t => [t.index, t.units]));
  const items = lead.moveDetails.items;
  if (targets.size !== scope.targets.length || scope.targets.some(t => !items[t.index]
    || !scope.types.some(type => type === items[t.index].type)
    || !Number.isSafeInteger(t.units) || t.units < 1 || t.units > total(items[t.index]))) return;
  const label = removalLabel(lead, scope);
  const kept: MoveItem[] = [];
  const remap = new Map<number, number>();
  items.forEach((item, index) => {
    const remove = targets.get(index) ?? 0;
    if (remove === total(item)) return;
    remap.set(index, kept.length);
    kept.push(remove ? { ...item, quantity: total(item) - remove } : item);
  });
  lead.moveDetails.items = kept;
  const memory = lead.conversation!;
  memory.deferred = memory.deferred.flatMap(ref => {
    if (ref.itemIndex === undefined) return [ref];
    const index = remap.get(ref.itemIndex);
    return index === undefined ? [] : [{ ...ref, itemIndex: index }];
  });
  const [first] = scope.targets;
  const remaining = total(items[first.index]) - first.units;
  if (scope.targets.length === 1 && remaining > 0) {
    return 'הסרתי ' + label + '. ברשימה ' + (remaining === 1 ? 'נשאר פריט אחד מהקבוצה.' : 'נשארו ' + remaining + '.');
  }
  return 'הסרתי מהרשימה את ' + label + '.';
}
