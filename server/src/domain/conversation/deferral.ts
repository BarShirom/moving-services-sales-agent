import type { Lead, Location } from '../lead.js';
import type { ExtractionResult } from '../extraction/types.js';
import type { NextQuestion, RequirementEvaluation } from '../requirements/types.js';
import { evidenceByClause, mentions } from './intentEvidence.js';

type Ref = NextQuestion['requirements'][number];

const labels: Record<Ref['id'], string> = {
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

const later = /מאוחר יותר|בהמשך|אחר כך|אח״כ|אח"כ|בערב|הלילה|מחר|כשא(?:גיע|חזור|דע|קבל)|אחרי ש|כשיהיה/u;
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

const endpointFields: [keyof Location, RegExp][] = [
  ['address', /כתובת|כתובות|רחוב|מספר (?:ה)?בית/u], ['city', /(?:^|\s)[ובהל]?עיר(?!\p{L})/u],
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

function deferrals(lead: Lead, text: string, previous?: NextQuestion, intents?: ExtractionResult['intents']) {
  const refs: Ref[] = [];
  const parts = evidenceByClause(text, intents ?? []);
  let named = false, contextual = false, followUpDate = false, moveDate = false, photoPromise = false;
  for (const [index, part] of parts.entries()) {
    const prior = parts[index - 1]?.text;
    // A topic fragment may precede a pause. Bind the reply to that topic
    // instead of guessing the last requested location or all its fields.
    const subject = prior && /^(?:לגבי |בקשר ל|בנוגע ל|(?:את )?ה?(?:כתובת|קומת|תאריך|מועד|תמונה|מידות)(?: ה?(?:איסוף|פריקה|יעד|הובלה))?\??$)/u.test(prior)
      && !/\d/u.test(prior) ? prior + ' ' : '';
    const clause = (subject + part.text).replace(/\s+/gu, ' ');
    const kind = delayKind(clause, part.proposals.some(p => p.kind === 'defer'));
    if (!kind) {
      moveDate ||= dateValue.test(clause);
      continue;
    }
    followUpDate ||= kind === 'promise' && dateValue.test(clause);
    const fields = endpointFields.filter(([, re]) => re.test(clause.replace(noElevator, '')));
    const itemFacts = itemFields.filter(([, re]) => re.test(clause));
    const date = dateField.test(clause);
    photoPromise ||= kind === 'promise' && (itemFacts.some(([id]) => id === 'item.photo') ||
      (!date && !fields.length && !itemFacts.length && !!previous?.requirements.some(r => r.id === 'item.photo')));
    named ||= date || !!fields.length || !!itemFacts.length;
    if (date) refs.push({ id: 'requestedDate' });
    for (const [field] of fields) {
      const side = endpoint(lead, clause, previous);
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
  return { refs: named ? refs : contextual ? previous?.requirements ?? [] : [], followUpDate, moveDate, photoPromise };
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

// A promised photo is neither a refusal nor a received image. A date of
// follow-up is not a move date. Protect those distinctions before merging.
export function protectDeferrals(lead: Lead, extraction: ExtractionResult, text: string, previous?: NextQuestion): ExtractionResult {
  if (!extraction.moveDetails) return extraction;
  const { refs, followUpDate, moveDate, photoPromise } = deferrals(lead, text, previous, extraction.intents);
  if (!followUpDate && !refs.length) return extraction;
  const result = structuredClone(extraction);
  const move = result.moveDetails!;
  if (!moveDate && (refs.some(r => r.id === 'requestedDate') || followUpDate)) {
    delete move.requestedDate;
    delete move.requestedTime;
  }
  for (const side of sides) {
    const patch = move[side];
    if (patch?.address && refs.some(r => r.id === side + '.address') && !text.includes(patch.address)) {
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
