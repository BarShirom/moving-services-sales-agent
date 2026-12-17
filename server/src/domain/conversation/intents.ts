import type { ConversationIntent } from '../extraction/types.js';
import { colorOf } from './furnitureList.js';
import { isDeferralClause } from './deferral.js';
import { evidenceByClause, itemSpans, mentions } from './intentEvidence.js';
import { serviceTopicsIn, type ServiceTopic } from './services.js';
import type { PossibleItem } from './targetedReply.js';

export { clausesOf, mentions } from './intentEvidence.js';

const hesitation = /(?:אולי|מתלבט|(?:לא|אינני) (?:בטוח|סגור|ברור)|ייתכן|יתכן|כנראה|יכול להיות|לא (?:החלט|הוחלט)|בספק|תלוי אם)/u;
const tentativeItem = /יש (?:מצב|סיכוי) ש|(?:שוקל|חושב)(?:ת|ים|ות)? (?:גם )?(?:ל|על )|טרם החלט/u;
// Adjacent qualifiers can scope a single named subject. Do not pass a qualifier
// about an address, access, date or another item across the boundary.
const qualifier = /^(?:(?:אני|אנחנו|על זה|לגביו|לגביה|עדיין|עוד|זה) )*(?:אולי|ייתכן|יתכן|יש מצב|יכול להיות|בספק|לא (?:החלטתי|החלטנו|הוחלט|סגור(?:ה|ים|ות)?|בטוח(?:ה|ים|ות)?|ברור))(?: (?:על זה|עליו|עליה|לגביו|לגביה|עדיין|כרגע|סופית|בזה))*$/u;
const conditional = /(?:^|\s)אם(?! אפשר| ניתן| תוכ[לו])(?: |$)|בתנאי/u;
const negation = /(?:^|\s)(?:ו?לא|אל|בלי|ללא|אין (?:צורך|טעם)|איני|אינני)(?:\s|$)/u;
const serviceTopic = (value: string) => serviceTopicsIn(value).length > 0 || value.includes('שירות נוסף');
const price = /כמה (?:בערך |זה )*(?:יעלה|עולה|תעלה|עולים|תיקחו|המחיר|זה יוצא)|מה (?:המחיר|העלות|התעריף)|(?:אפשר|רוצה|תנו|אשמח) (?:לי )?(?:לקבל )?(?:הצעת |הערכ[תה] |טווח )?מחיר|סדר גודל של מחיר|מה יעלה/u;
const question = /[?？]|(?:^| )ו?(?:האם|אפשר|אתם|מציעים|יש לכם|תוכלו|ניתן|כמה|מה העלות)(?: |$)/u;
const correction = /(?:תיקון|לתקן|תקנו|הי?תבלבלתי|התכוונתי|טעיתי|בעצם|ספרתי שוב)/u;
const contact = /(?:יחזור|תחזור|חזרו|לחזור|תתקשר|יתקשר|להתקשר|צלצל|טלפנו|ליצור קשר|יצרו קשר|צרו קשר|חזרה טלפונית|שיחה חוזרת)/u;
const recipient = /(?:אלי+|אלינו|איתי|אתי|איתנו|עימי|טלפוני[ת]?|שיחה חוזרת|תתקשרו|תחזרו|צרו קשר)(?!\p{L})/u;
const human = /^(?:(?:אני |אנחנו )?(?:אפשר|רוצה|אשמח|מבקש[ת]?|צריך|תוכלו) (?:בבקשה )?|בבקשה )?(?:(?:לדבר|לשוחח|שיחה) עם (?:ה?נציג|מישהו|אדם|בעל העסק|המוביל|אנוש)|(?:תעבירו|להעביר|תחברו|חברו) אותי ל(?:נציג|בעל העסק|מישהו|אדם)|נציג(?: אנושי)?)(?:$|[?？ ]+)/u;
const cancel = /(?:לבטל|מבטל(?:ת|ים)?|בטל(?:ו)?|תבטלו|ויתרת[י] על|מוותר[ת]? על) (?:לי )?(?:בבקשה )?(?:את )?(?:כל )?(?:ההובלה|הובלה|המעבר|ההזמנה|הפנייה|הפניה|הבקשה|הכול|הכל)|^(?:בבקשה |אני )?(?:רוצה |מבקש(?:ת)? )?(?:לבטל|תבטלו|ביטול)[?？]?$/u;
const remove = /(?:^|\s)(?:בלי|ללא|אין צורך|מוותר(?:ת|ים)? על|ויתר(?:תי|נו) על|לא (?:צריך|צריכה|רוצה|נרצה|להעביר|להוביל|לקחת|לכלול|להוסיף|ניקח|מוביל)|אל (?:תקחו|תיקחו|תעבירו|תובילו|תכללו|תוסיפו|תצרפו)|להוריד|תורידו|להסיר|תסירו|תוציאו|להוציא|תשאירו|להשאיר|למחוק|תמחקו|לגרוע|תבטלו|לבטל)(?: |$)/u;
const include = /(?:^| )(?:להוסיף|נוסיף|תוסיף|תוסיפו|לצרף|ת?צרפו|לכלול|תכללו|קחו|תקחו|תיקחו|תעבירו|תובילו|להעביר|להוביל|נעביר|נוביל|ניקח|(?:כן|בטוח) (?:גם |ש)?(?:עובר|מגיע|נכנס|לקחת)|החלטתי לקחת)(?: |$)/u;
const veto = /(?:לא|אל|אין צורך) (?:(?:רוצה|צריך|רוצים|צריכה) )?(?:להסיר|לבטל|להוריד|להוציא|להשאיר|תסירו|תוציאו|תורידו|תשאירו|נשאר)/u;
const pronoun = /(?:אותו|אותה|את זה|אחד|אחת|אותם|אותן)(?:\s|$)/u;

type Action = 'possible' | 'include' | 'exclude' | 'protect';
type Subject = { type: PossibleItem; action: Action };

// Read instructions on either side of the noun. "Leave it on the list" and
// "carry it down the stairs" are not removals. A reference to part of a group
// must never resolve to an operation on the entire inventory row.
function itemInstruction(type: PossibleItem, before: string, noun: string, after: string) {
  // Skip a bounded identifying attribute only for reading the predicate.
  // Removal still resolves the complete, unmodified reference against the rows.
  if (type === 'table') after = after.replace(/^ה?אוכל /u, '');
  if (colorOf(after.split(' ')[0], type)) after = after.replace(/^\S+ /u, '');
  after = after.replace(/^(?:(?:בסוף|בסופו של דבר|בכל זאת|הפעם|עכשיו|כבר) )+/u, '');
  const affirmative = /^(?:כן|בטוח|בוודאות)$/u.test(after)
    || (/^(?:כן |בוודאות |בטוח )?(?:עובר|תעבור|יעבור|נכנס להובלה|מגיע(?:ה|ים|ות)? איתנו|לקחת|לוקחים|תיקחו|תכללו|תוסיפו)/u.test(after)
      && !/(?:דרך|בדלת|במעלית|במדרגות)/u.test(after));
  const explicit = include.test(before) || affirmative;
  const carry = /(?:להוריד|תורידו|להוציא|תוציאו)/u.test(before)
    && /דרך|מהחלון|במדרגות|קומות|קומה|מנוף|לרכב/u.test(after);
  const stay = /(?:^| )(?:נשאר(?:ת|ים|ות)?|[ית]י?שאר|נשאיר|תשאירו|להשאיר)(?: |$)/u;
  const retaining = (stay.test(before) || stay.test(after)) && /(?:^| )(?:ב(?:הובלה|רשימה|הצעה)|על המשאית|איתנו)(?: |$)/u.test(before + ' ' + after);
  const withdrawal = !carry && !retaining && (remove.test(before) || /(?:^| )נשאיר(?: |$)/u.test(before)
    || /(?:^| )אין(?: לי| לנו)?$/u.test(before)
    || /^(?:נשאר|נשאיר|[ית]י?שאר|לא$|לא (?:עובר|תעבור|יעבור|לוקחים|לקחת|להעביר|נכלל|צריך)|תורידו|תוציאו|תסירו|תשאירו|אל ת(?:עבירו|יקחו|קחו))/u.test(after));
  const partial = /(?:אחד|אחת|חלק|[0-9]+) מ(?:תוך|ה|ש|בין)/u.test(before + ' ' + noun + ' ' + after)
    || (/(?:אחד|אחת)$/u.test(before) && /(?:ים|ות)$/u.test(noun));
  return { affirmative, explicit, retaining, withdrawal, partial };
}

// Resolve a bare answer only when the previous server question asks for a target.
export function namedTarget(answer: string) {
  const subject = mentions(answer);
  if (subject.length !== 1) return;
  const [{ start, end, type }] = subject;
  if (/^(?:את )?$/u.test(answer.slice(0, start)) && end === answer.length) return type;
}

export function recognizeIntents(text: string, proposals: readonly ConversationIntent[] = []) {
  const subjects = new Map<PossibleItem, Action>();
  const stated = new Set<PossibleItem>();
  const inquiries = new Set<PossibleItem>();
  const opposing = new Set<PossibleItem>();
  const affirmed = new Set<PossibleItem>();
  const keepItems = new Set<PossibleItem>();
  const topics = new Set<ServiceTopic>();
  const serviceStatements: { topics: ServiceTopic[]; subjects: PossibleItem[]; negative: boolean }[] = [];
  const requests = new Set<ConversationIntent['kind']>();
  let ambiguousRemoval = false;
  let declineCallback = false;
  let confirmHuman = false;
  function note(type: PossibleItem, action: Action) {
    const prior = subjects.get(type);
    if ((prior === 'include' && action === 'exclude') || (prior === 'exclude' && action === 'include')) opposing.add(type);
    subjects.set(type, !prior || prior === action ? action : 'possible');
  }

  const clauses = evidenceByClause(text, proposals);
  for (const [index, { text: part, proposals: suggested }] of clauses.entries()) {
    const suggests = (kind: ConversationIntent['kind']) => suggested.some(p => p.kind === kind);
    const clause = part.replace(/\s+/gu, ' ');
    const matches = itemSpans(clause);
    const uncertain = hesitation.test(clause) || conditional.test(clause);
    const negative = negation.test(clause);
    const asking = question.test(clause);
    const contactRequest = contact.test(clause) && recipient.test(clause);
    const aboutService = ((asking || contactRequest || suggests('callback') || (uncertain && !matches.length)) && serviceTopic(clause)) || suggests('service');
    if (aboutService && !negative) {
      requests.add('service');
      for (const topic of serviceTopicsIn(clause)) topics.add(topic);
    } else if (!asking && !contactRequest && !uncertain && matches.length) {
      const statedTopics = serviceTopicsIn(clause);
      if (statedTopics.length) serviceStatements.push({ topics: statedTopics, subjects: matches.map(m => m.type), negative });
    }
    if (price.test(clause) || (!negative && suggests('price'))) requests.add('price');
    if (isDeferralClause(clause, suggests('defer'))) requests.add('defer');
    if (correction.test(clause) || suggests('correct')) requests.add('correct');

    const thirdParty = /^(?!אל |לא |נא |בבקשה )\p{L}+ (?:יחזור|תחזור|יתקשר|תתקשר|תיצור קשר|יצור קשר)(?!\p{L})/u.test(clause)
      && !/(?:בעל העסק|נציג|מישהו|מוביל|אפשר|בבקשה|אשמח)/u.test(clause);
    if (!uncertain && !thirdParty && contactRequest && negative) declineCallback = true;
    if (!negative && !uncertain) {
      if (!thirdParty && (contactRequest || suggests('callback'))) requests.add('callback');
      if (human.test(clause) && !/^נציג (?:אמר|כתב|חזר|התקשר)/u.test(clause)) requests.add('human');
      else if (suggests('human')) confirmHuman = true;
      if ((cancel.test(clause) || (!matches.length && suggests('cancel')))
        && !/מדיניות|איך |מה קורה|עלות|דמי /u.test(clause)) requests.add('cancel');
    }
    if (!matches.length && !uncertain && !veto.test(clause) && !requests.has('cancel')
      && ((remove.test(clause) && pronoun.test(clause)) || (!negative && suggests('remove')))) ambiguousRemoval = true;

    // A qualifier between two named items belongs to the preceding item only.
    // Also preserve conditional scope when the condition is separated by a comma.
    const previous = clauses[index - 1]?.text ?? '';
    const next = clauses[index + 1]?.text ?? '';
    const detached = matches.length === 1 && (qualifier.test(next)
      || (qualifier.test(previous) && !mentions(clauses[index - 2]?.text ?? '').length));
    const linkedCondition = (other: string) => /^(?:(?:רק|גם|זה|תלוי) )*(?:אם|בתנאי) /u.test(other)
      && conditional.test(other) && !mentions(other).length && !serviceTopic(other);
    const adjacentCondition = (linkedCondition(previous) && !/[.!?？\n]/u.test(text.slice(clauses[index - 1].end, clauses[index].start)))
      || (linkedCondition(next) && !/[.!?？\n]/u.test(text.slice(clauses[index].end, clauses[index + 1].start)));
    const alternatives = matches.some((m, i) => i > 0 && /(?:^| )או(?: |$)/u.test(m.before));
    let listAction: Action | undefined;
    matches.forEach(({ type, noun, before, after }, i) => {
      const hint = (kind: ConversationIntent['kind']) => suggested.some(p => p.item === type && p.kind === kind);
      const { affirmative, explicit, retaining, withdrawal, partial } = itemInstruction(type, before, noun, after);
      const serviceOnly = (aboutService && !explicit)
        || (negative && (serviceTopic(before) || (/^לא צרי/u.test(after) && serviceTopic(after))));
      if (serviceOnly) {
        inquiries.add(type);
        return;
      }
      stated.add(type);
      const qualifies = hesitation.test(before) || tentativeItem.test(before)
        || hesitation.test(after) || tentativeItem.test(after) || detached;
      const hypothetical = conditional.test(before) || conditional.test(after) || adjacentCondition;
      if (listAction && /^(?:ו?גם )?(?:ואת|את|וגם|גם)?$/u.test(before) && !explicit && !withdrawal
        && !qualifies && !hypothetical && !alternatives && !negation.test(after) && !veto.test(after)) {
        const action = hint('possible') ? 'possible' : listAction;
        if (action === 'include') keepItems.add(type);
        note(type, action);
        return;
      }
      listAction = undefined;
      if (hypothetical || qualifies || alternatives || ((explicit || retaining || withdrawal) && asking)) {
        listAction = 'possible';
        note(type, 'possible');
      } else if (veto.test(before) || veto.test(after)) {
        if (!retaining) keepItems.add(type);
        note(type, 'protect');
      } else if (withdrawal && partial && !/(?:^| )\S+ מתוך \S+$/u.test(before)) {
        ambiguousRemoval = true;
        note(type, 'protect');
      } else if (withdrawal && !/מעלית|תמונה/u.test(before)) {
        listAction = 'exclude';
        note(type, listAction);
      } else if (hint('possible')) {
        note(type, 'possible');
      } else if (explicit || retaining) {
        if (!negation.test(before) || (i > 0 && affirmative)) {
          if (affirmative) affirmed.add(type);
          keepItems.add(type);
          listAction = 'include';
          note(type, 'include');
        } else note(type, 'protect');
      } else if (hint('exclude') || hint('remove')) {
        // Without clear local evidence, request clarification, never delete.
        if (!negative) ambiguousRemoval = true;
        note(type, 'protect');
      } else if (type === 'television' || hint('confirm')) note(type, 'possible');
      if (!withdrawal && !negative && !uncertain && (explicit || hint('add'))) requests.add('add');
    });
  }
  for (const type of inquiries) if (!stated.has(type)) note(type, 'protect');
  const inventory: Subject[] = Array.from(subjects, ([type, action]) => ({ type, action }));
  for (const { type, action } of inventory) if (action === 'possible') keepItems.delete(type);
  return { inventory, requests, opposing, affirmed, keepItems, serviceTopics: [...topics], serviceStatements, ambiguousRemoval, declineCallback, confirmHuman };
}

export function hasConversationRequest(text: string): boolean {
  const { inventory, requests, ambiguousRemoval } = recognizeIntents(text);
  // Leave questions solely about the contents of a sent quote to its review flow.
  const quoteContents = /^(?:האם )?(?:זה|המחיר|הסכום|הצעת המחיר) כולל(?:ת)? [^,.!?]+[?？]?$/u;
  if (!inventory.length && requests.size === 1 && requests.has('service') && quoteContents.test(text.trim())) return false;
  return !!(inventory.length || requests.size || ambiguousRemoval);
}
