import type { Lead, Location } from '../lead.js';
import type { ExtractionResult } from '../extraction/types.js';
import type { NextQuestion, RequirementEvaluation } from '../requirements/types.js';
import { numberWithoutStreet } from '../requirements/evaluateRequirements.js';
import { clausesOf, evidenceByClause, mentions } from './intentEvidence.js';

type Ref = NextQuestion['requirements'][number];

const labels: Record<Ref['id'], string> = {
  'pickup.houseNumber': 'מספר הבית באיסוף', 'dropoff.houseNumber': 'מספר הבית בפריקה',
  'pickup.city': 'עיר האיסוף', 'pickup.address': 'כתובת האיסוף', 'pickup.floor': 'קומת האיסוף',
  'pickup.elevator': 'פרטי המעלית באיסוף', 'dropoff.city': 'עיר הפריקה', 'dropoff.address': 'כתובת הפריקה',
  'dropoff.floor': 'קומת הפריקה', 'dropoff.elevator': 'פרטי המעלית בפריקה', requestedDate: 'תאריך ההובלה',
  items: 'רשימת הפריטים', specialAccessNotes: 'פרטי הגישה', 'item.inclusion': 'רשימת הפריטים',
  'item.type': 'סוג הפריט', 'item.support': 'בירור הפריט', 'item.quantity': 'הכמות', 'item.size': 'הגודל',
  'item.width': 'המידות', 'item.height': 'המידות', 'item.depth': 'המידות', 'item.photo': 'התמונה',
  'item.disassembly': 'הצורך בפירוק', 'item.assembly': 'הצורך בהרכבה',
};

export function outstandingLabel(refs: Ref[]): string {
  const names = [...new Set(refs.map(ref => labels[ref.id]))];
  return names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' ו' + names.at(-1);
}

type Side = 'pickup' | 'dropoff';
const sides: Side[] = ['pickup', 'dropoff'];

const later = /מאוחר יותר|יותר מאוחר|בהמשך|אחר כך|אח״כ|אח"כ|בערב|הלילה|מחר|כשא(?:גיע|חזור|דע|קבל)|אחרי ש|כשיהיה/u;
const consultation = /(?:^|\s)ו?(?:אבדוק|אברר|אשאל|אמדוד|(?:צריך|צריכה|חייב|חייבת|עלי|עליי) ל(?:בדוק|ברר|שאול|מדוד))(?!\p{L})/u;
const send = /(?:^|\s)ו?(?:אשלח|אעדכן|אודיע|אמסור|אשלים|אצלם)(?!\p{L})/u;
const unavailable = /(?:לא (?:זוכר(?:ת)?|יודע(?:ת)?|בטוח(?:ה)?|סגור(?:ה)?|ידוע(?:ה)?|ברור(?:ה)?|קיבלתי|החלטתי|זמין|סופי)|אין (?:לי|לנו|אצלי)|טרם (?:קיבלתי|נקבע|החלטתי))/u;
const skip = /(?:בואו? |אפשר )?(?:נדלג|נדחה|לדלג|נחזור לזה|(?:להמשיך|נתקדם) (?:בינתיים|הלאה|לשאלה הבאה))|מעדיף(?:ה)? לא לענות|לא רוצה לענות/u;
const negated = /(?:לא|אל|אין (?:צורך|סיבה)) (?:רוצה |צריך |צריכה )?(?:נדלג|נדחה|נחזור|אשלח|אברר|אבדוק|אעדכן|לדלג|לדחות|לברר|לבדוק)/u;

// Only complete, context-only replies can bypass fact extraction. Compound turns
// still run the ordinary extractor, then defer the unresolved parts separately.
export function isStandaloneDeferral(text: string): boolean {
  const value = text.trim().replace(/[.!]+$/u, '').replace(/\s+/gu, ' ');
  return /^(?:אני )?(?:כרגע |עדיין |עוד )?(?:לא (?:זוכר(?:ת)?|יודע(?:ת)?|בטוח(?:ה)?|סגור(?:ה)?)|אין (?:לי|לנו)(?: מושג| את (?:זה|המידע|הפרטים|התשובה))?)(?: כרגע| עדיין| עכשיו)?$/u.test(value)
    || /^(?:אני )?(?:צריך|צריכה|חייב|חייבת) לשאול (?:מישהו|מישהי|את (?:בעל הדירה|בעלת הדירה|השותף|השותפה))$/u.test(value)
    || /^(?:אני )?(?:אבדוק|אברר|אשאל|אמדוד|אעדכן|אשלח)(?: בערב| הלילה| מחר| מאוחר יותר| אחר כך| בהמשך| כשאגיע הביתה)?$/u.test(value)
    || /^(?:אני )?(?:אשלח|אעדכן|אבדוק|אברר) (?:את )?ה?(?:כתובת|תאריך|תמונה|קומה)(?: ה?(?:איסוף|פריקה|הובלה))? (?:בערב|בהמשך|מחר|אחר כך|כשאגיע הביתה)$/u.test(value);
}

const houseNumber = /מספר ה?בית(?!\p{L})/u;
const endpointFields: [keyof Location | 'houseNumber', RegExp][] = [
  ['houseNumber', houseNumber],
  ['address', /כתובת|כתובות|רחוב/u], ['city', /(?:^|\s)[ובהל]?עיר(?!\p{L})/u],
  ['floor', /קומ(?:ה|ת|ות)/u], ['elevator', /מעלית/u],
];
const itemFields: [Ref['id'], RegExp][] = [
  ['item.photo', /תמונ|צילום|אצלם/u], ['item.size', /גודל|מיד(?:ה|ות)/u],
  ['item.width', /רוחב/u], ['item.height', /גובה/u], ['item.depth', /עומק/u],
  ['item.quantity', /כמות|כמה (?:ארגז|קרטו)/u],
  ['item.assembly', /הרכבה|להרכיב/u], ['item.disassembly', /פירוק|לפרק/u],
];
const dateField = /תאריך|מועד|יום ההובלה/u;
const dateValue = /מחר|היום|יום (?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)|\d{1,2}[./-]\d{1,2}/u;
const noElevator = /אין (?:לי|לנו|אצלי) (?:שם )?מעלית/u;

function delayKind(clause: string, hinted: boolean) {
  if (negated.test(clause)) return;
  if (consultation.test(clause) || (send.test(clause) && (later.test(clause) || /אשלח|אצלם/u.test(clause)))) return 'promise';
  if (isStandaloneDeferral(clause) || skip.test(clause) || /אין לי מושג|לא ידוע/u.test(clause)) return 'context';
  if (noElevator.test(clause)) return;
  if (hinted) return 'proposal';
  if (unavailable.test(clause) && (dateField.test(clause) || endpointFields.some(([, re]) => re.test(clause))
    || itemFields.some(([, re]) => re.test(clause)))) return 'named';
}

export function isDeferralClause(clause: string, hinted = false): boolean {
  return delayKind(clause, hinted) !== undefined;
}

function endpoint(lead: Lead, clause: string, previous?: NextQuestion): Side | undefined {
  const pickup = /איסוף|איסופ|מוצא|מאיפה/u.test(clause);
  const dropoff = /פריקה|יעד|הורדה|מסירה/u.test(clause);
  if (pickup || dropoff) return pickup && dropoff ? undefined : pickup ? 'pickup' : 'dropoff';
  const locations = sides.filter(side => {
    const city = lead.moveDetails[side].city;
    return city && clause.includes(city);
  });
  if (locations.length === 1) return locations[0];
  return sides.find(side => previous?.requirements.some(ref => ref.id.startsWith(side + '.')));
}

// The location attached to the noun takes precedence over a second stop
// mentioned later without punctuation. Never guess between two named stops.
function numberSide(lead: Lead, clause: string, previous?: NextQuestion) {
  const attached = clause.match(/מספר ה?בית (?:של )?[בל]?ה?(איסוף|מוצא|פריקה|יעד)(?!\p{L})/u)
    ?? clause.match(/(איסוף|מוצא|פריקה|יעד) (?:את )?ה?מספר ה?בית(?!\p{L})/u);
  return endpoint(lead, attached?.[1] ?? clause, previous);
}

function deferrals(lead: Lead, text: string, previous?: NextQuestion, intents?: ExtractionResult['intents']) {
  const refs: Ref[] = [];
  const parts = evidenceByClause(text, intents ?? []);
  let named = false, contextual = false, followUpDate = false, moveDate = false, photoPromise = false;
  for (const [index, part] of parts.entries()) {
    const prior = parts[index - 1]?.text;
    // A topic fragment may precede a pause. Bind the reply to that topic
    // instead of guessing the last requested location or all its fields.
    const subject = prior && /^(?:לגבי |בקשר ל|בנוגע ל|(?:את )?ה?(?:כתובת|מספר ה?בית|קומת|תאריך|מועד|תמונה|מידות)(?: [ב]?ה?(?:איסוף|פריקה|יעד|הובלה))?\??$)/u.test(prior)
      && !/\d/u.test(prior) ? prior + ' ' : '';
    const clause = (subject + part.text).replace(/\s+/gu, ' ');
    const kind = delayKind(clause, part.proposals.some(p => p.kind === 'defer'));
    if (!kind) {
      moveDate ||= dateValue.test(clause);
      continue;
    }
    followUpDate ||= kind === 'promise' && dateValue.test(clause);
    const delayed = clause.replace(noElevator, '');
    // Adjacent facts stay independent unless explicitly joined as subjects
    // of the same delay (e.g. "את מספר הבית ואת הקומה").
    const numberAlone = houseNumber.test(delayed) && !/ ו(?:את )?ה?(?:קומה|קומת|מעלית|עיר|רחוב|כתובת|מספר ה?בית)(?!\p{L})/u.test(delayed);
    const fields = endpointFields.filter(([field, re]) => numberAlone ? field === 'houseNumber' : re.test(delayed));
    const itemFacts = itemFields.filter(([, re]) => re.test(clause));
    const date = dateField.test(clause);
    photoPromise ||= kind === 'promise' && (itemFacts.some(([id]) => id === 'item.photo') ||
      (!date && !fields.length && !itemFacts.length && !!previous?.requirements.some(r => r.id === 'item.photo')));
    named ||= date || !!fields.length || !!itemFacts.length;
    if (date) refs.push({ id: 'requestedDate' });
    for (const [field] of fields) {
      const side = field === 'houseNumber' ? numberSide(lead, clause, previous) : endpoint(lead, clause, previous);
      if (side) refs.push({ id: (side + '.' + field) as Ref['id'] });
    }
    const subjects = mentions(clause);
    for (const [id] of itemFacts) {
      const indices = lead.moveDetails.items.flatMap(({ type, photoStatus }, index) =>
        type && (!subjects.length || subjects.some(m => m.type === type)) && (id !== 'item.photo' || photoStatus === 'REQUIRED') ? [index] : []);
      const active = previous?.requirements.find(r => r.itemIndex !== undefined && indices.includes(r.itemIndex));
      const itemIndex = indices.length === 1 ? indices[0] : active?.itemIndex;
      if (itemIndex !== undefined) {
        refs.push({ id, itemIndex });
        if (id === 'item.size') for (const axis of ['width', 'height', 'depth'] as const) {
          refs.push({ id: ('item.' + axis) as Ref['id'], itemIndex });
        }
      }
    }
    // A comment about a possible item or some other matter cannot silently
    // postpone the previous address question.
    if (!subjects.length && !(prior && mentions(prior).length) && kind !== 'named') contextual = true;
  }
  return { refs: named ? refs : contextual ? previous?.requirements ?? [] : [], named, followUpDate, moveDate, photoPromise };
}

// Even a named delay on a field already satisfied is unrelated to a pending
// inclusion question. It generates no missing-requirement event.
export function hasNamedDeferral(lead: Lead, text: string, previous?: NextQuestion, intents?: ExtractionResult['intents']) {
  return deferrals(lead, text, previous, intents).named;
}

// Facts applied in the same message take priority. A delay never satisfies or
// changes availability of a requirement, and is forgotten once it is supplied.
export function deferredRequirements(lead: Lead, text: string, evaluation: RequirementEvaluation,
  previous?: NextQuestion, intents?: ExtractionResult['intents']): Ref[] {
  const { refs } = deferrals(lead, text, previous, intents);
  return evaluation.requirements.flatMap(({ id, itemIndex, status, question }) =>
    status === 'MISSING' && question && refs.some(ref => ref.id === id && ref.itemIndex === itemIndex)
      ? [itemIndex === undefined ? { id } : { id, itemIndex }] : []);
}

const numbered = /^(.*\p{L})\s+([1-9]\d{0,4}[א-ת]?)$/u;

// A partial street is still a useful, visible fact. Remember the narrower
// missing component independently of whether its question is currently paused.
export function trackHouseNumbers(lead: Lead, text: string, previous?: NextQuestion, intents?: ExtractionResult['intents']) {
  const memory = lead.conversation;
  if (!memory || (!memory.pendingHouseNumbers && !houseNumber.test(text))) return;
  const { refs } = deferrals(lead, text, previous, intents);
  const pending = sides.filter(side => {
    const address = lead.moveDetails[side].address;
    return (memory.pendingHouseNumbers?.includes(side) || refs.some(r => r.id === side + '.houseNumber'))
      && !numbered.test(address ?? '') && !numberWithoutStreet(address);
  });
  if (pending.length) memory.pendingHouseNumbers = pending;
  else delete memory.pendingHouseNumbers;
}

// A number in a message is not evidence for each endpoint. Bind the proposed
// address to its own clause, the known street or a sole active number question.
function groundedAddress(lead: Lead, side: Side, address: string, text: string, previous?: NextQuestion) {
  const current = lead.moveDetails[side].address;
  const priorNumber = numberWithoutStreet(current) ? current : null;
  const street = priorNumber ? null : current;
  const other = side === 'pickup' ? 'dropoff' : 'pickup';
  const opposite = lead.moveDetails[other].address;
  const otherStreet = numbered.exec(opposite ?? '')?.[1] ?? opposite;
  const complete = numbered.exec(address);
  const askedStreet = previous?.requirements.some(ref => ref.id === side + '.address');
  const only = previous?.requirements.length === 1 && previous.requirements[0].id === side + '.houseNumber';
  const number = complete?.[2] ?? address;
  for (const part of clausesOf(text)) {
    const clause = part.replace(/\s+/gu, ' ');
    if (/[?？]|(?:^| )(?:לא|אולי|או|כנראה|אם)(?: |$)/u.test(clause)) continue;
    if (!numbered.test(street ?? '') && numberWithoutStreet(number)) {
      // Explicit endpoint followed by a number, even after the other location
      // in an unpunctuated sentence. A floor or date cannot fill this slot.
      const stated = clause.match(/(?:^(?:ה?מספר ה?בית )?| ו)ב(איסוף|פריקה|יעד|מוצא) (?:(?:ה?מספר(?: ה?בית)?|זה|הוא) )*([1-9]\d{0,4}[א-ת]?)$/u);
      if ((only && text.trim() === number) || (stated && endpoint(lead, stated[1]) === side && stated[2] === number)) {
        return street ? street + ' ' + number : number;
      }
    }
    const named = endpoint(lead, clause);
    if (named === other || (!named && /איסוף|מוצא|פריקה|יעד/u.test(clause))) continue;
    const literal = (value: string) => clause.endsWith(value) || clause.includes(value + ' ');
    if (!named && otherStreet && !numberWithoutStreet(otherStreet) && literal(otherStreet)) continue;
    if (priorNumber) {
      if (!askedStreet && named !== side) continue;
      const proposedStreet = complete?.[2] === priorNumber ? complete[1] : address;
      if (!/\d/u.test(proposedStreet) && literal(proposedStreet)) return proposedStreet + ' ' + priorNumber;
    }
    if (!literal(address)) continue;
    if (!/\d/u.test(address) && (!street || street === address || named === side)) return address;
    if (complete && !/קומה|דירה|מעלית/u.test(complete[1]) && (named === side ||
      (!street && askedStreet) || complete[1] === street)) return address;
  }
}

// A promised photo is neither a refusal nor a received image. A date of
// follow-up is not a move date. Protect those distinctions before merging.
export function protectDeferrals(lead: Lead, extraction: ExtractionResult, text: string, previous?: NextQuestion): ExtractionResult {
  if (!extraction.moveDetails) return extraction;
  const { refs, followUpDate, moveDate, photoPromise } = deferrals(lead, text, previous, extraction.intents);
  const needsStreet = sides.filter(side => numberWithoutStreet(lead.moveDetails[side].address));
  if (!followUpDate && !refs.length && !lead.conversation?.pendingHouseNumbers && !needsStreet.length) return extraction;
  const result = structuredClone(extraction);
  const move = result.moveDetails!;
  if (!moveDate && (refs.some(r => r.id === 'requestedDate') || followUpDate)) {
    delete move.requestedDate;
    delete move.requestedTime;
  }
  const pending = sides.filter(side => lead.conversation?.pendingHouseNumbers?.includes(side) || refs.some(r => r.id === side + '.houseNumber'));
  for (const side of sides) {
    const patch = move[side];
    if (patch?.address && (pending.includes(side) || needsStreet.includes(side) || (pending.length && numberWithoutStreet(patch.address)))) {
      const supported = groundedAddress(lead, side, patch.address, text, previous);
      if (supported) patch.address = supported;
      else delete patch.address;
    } else if (patch?.address && refs.some(r => r.id === side + '.address') && !text.includes(patch.address)) {
      delete patch.address;
    }
  }
  for (const ref of refs) {
    if (ref.id === 'item.photo' && photoPromise && ref.itemIndex !== undefined) {
      const type = lead.moveDetails.items[ref.itemIndex]?.type;
      const item = move.items?.find(i => i.type === type);
      if (item) delete item.photoStatus;
    }
  }
  return result;
}
