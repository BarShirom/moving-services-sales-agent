import type { ConversationIntent } from '../extraction/types.js';
import { ITEM_PATTERNS } from '../extraction/patterns.js';
import type { PossibleItem } from './targetedReply.js';

// Never act on a model-selected item index or render model-generated instructions.
// Resolve the subject of each clause to a type. "It" is deliberately not a type.
const nouns: Record<PossibleItem, string> = {
  ...ITEM_PATTERNS,
  washing_machine: 'מכונת\\s+ה?כביסה|מכונה',
  television: 'טל(?:וויה|ויזיה|וויזיה|ביזיה)|מסך(?!\\s+מחשב)(?:\\s+טלוויזיה)?',
};
const patterns = Object.entries(nouns).map(([type, noun]) =>
  [type as PossibleItem, new RegExp('(?<!\\p{L})ו?[בלה]?ה?(?:' + noun + ')(?!\\p{L})', 'u')] as const);

const hesitation = /(?:אולי|מתלבט|(?:לא|אינני) בטוח|ייתכן|יתכן|כנראה|יכול להיות|לא החלט|בספק|תלוי אם)/u;
const conditional = /(?:^|\s)אם(?! אפשר| ניתן| תוכ[לו])(?: |$)|בתנאי/u;
const negation = /(?:^|\s)(?:ו?לא|אל|בלי|ללא|אין (?:צורך|טעם)|איני|אינני)(?:\s|$)/u;
const serviceTopic = /ניתוק|לנתק|מנתק|חיבור|לחבר|מחבר|אריזה|לארוז|אורז|אחסון|לאחסן|מאחסנ|מנוף|פסנתר|ניקוי|ניקיון|קידוח|התקנה|מתקינ|פירוק|הרכבה|לפרק|להרכיב|מפרק|מרכיב|ביטוח|שירות נוסף/u;
const price = /כמה (?:בערך |זה )*(?:יעלה|עולה|תעלה|עולים|תיקחו|המחיר|זה יוצא)|מה (?:המחיר|העלות|התעריף)|(?:אפשר|רוצה|תנו|אשמח) (?:לי )?(?:לקבל )?(?:הצעת |הערכ[תה] |טווח )?מחיר|סדר גודל של מחיר|מה יעלה/u;
const question = /[?？]|(?:^| )ו?(?:האם|אפשר|אתם|מציעים|יש לכם|תוכלו|ניתן|כמה|מה העלות)(?: |$)/u;
const postpone = /(?:לא (?:זוכר|יודע|בטוח)[ת]? (?:כרגע|עדיין|עכשיו)|אין לי מושג|לא ידוע|אעדכן (?:מחר|אחר כך|בהמשך)|(?:נדלג|נחזור לזה|נדחה|אשלים אחר כך))/u;
const correction = /(?:תיקון|לתקן|תקנו|התבלבלתי|התכוונתי|טעיתי|בעצם|ספרתי שוב)/u;
const contact = /(?:יחזור|תחזור|חזרו|לחזור|תתקשר|יתקשר|להתקשר|צלצל|טלפנו|ליצור קשר|יצרו קשר|צרו קשר|חזרה טלפונית|שיחה חוזרת)/u;
const recipient = /(?:אלי+|אלינו|איתי|אתי|איתנו|עימי|טלפוני[ת]?|שיחה חוזרת|תתקשרו|תחזרו|צרו קשר)(?!\p{L})/u;
const human = /^(?:(?:אני |אנחנו )?(?:אפשר|רוצה|אשמח|מבקש[ת]?|צריך|תוכלו) (?:בבקשה )?|בבקשה )?(?:(?:לדבר|לשוחח|שיחה) עם (?:ה?נציג|מישהו|אדם|בעל העסק|המוביל|אנוש)|(?:תעבירו|להעביר|תחברו|חברו) אותי ל(?:נציג|בעל העסק|מישהו|אדם)|נציג(?: אנושי)?)(?:$|[?？ ]+)/u;
const cancel = /(?:לבטל|מבטל(?:ת|ים)?|בטל(?:ו)?|תבטלו|ויתרת[י] על|מוותר[ת]? על) (?:לי )?(?:בבקשה )?(?:את )?(?:כל )?(?:ההובלה|הובלה|המעבר|ההזמנה|הפנייה|הפניה|הבקשה|הכול|הכל)|^(?:בבקשה |אני )?(?:רוצה |מבקש(?:ת)? )?(?:לבטל|תבטלו|ביטול)[?？]?$/u;
const remove = /(?:^|\s)(?:בלי|ללא|אין צורך|מוותר(?:ת|ים)? על|לא (?:צריך|צריכה|רוצה|נרצה|להעביר|להוביל|לקחת|לכלול|להוסיף|ניקח|עובר|מוביל)|אל (?:תקחו|תיקחו|תעבירו|תובילו|תכללו|תוסיפו)|להוריד|תורידו|להסיר|תסירו|תוציאו|להוציא|תשאירו|להשאיר|למחוק|תמחקו|לגרוע|תבטלו|לבטל)(?: |$)/u;
const include = /(?:להוסיף|נוסיף|תוסיף|תוסיפו|לצרף|צרפו|לכלול|תכללו|קחו|תקחו|תיקחו|תעבירו|תובילו|(?:כן|בטוח) (?:גם |ש)?(?:עובר|מגיע|נכנס|לקחת|להעביר|להוביל)|החלטתי (?:לקחת|להעביר|להוביל))/u;
const veto = /(?:לא|אל|אין צורך) (?:רוצה |צריך |רוצים )?(?:להסיר|לבטל|להוריד|להוציא|להשאיר|תסירו|תוציאו|תורידו|נשאר)/u;
const pronoun = /(?:אותו|אותה|את זה|אחד|אחת|אותם|אותן)(?:\s|$)/u;

type Action = 'possible' | 'include' | 'exclude' | 'protect';
type Subject = { type: PossibleItem; action: Action };

function mentions(clause: string) {
  return patterns.flatMap(([type, re]) => {
    const match = re.exec(clause);
    return match ? [{ type, start: match.index, end: match.index + match[0].length }] : [];
  }).sort((a, b) => a.start - b.start);
}

// Resolve a bare answer only when the previous server question asks for a target.
export function namedTarget(answer: string) {
  const subject = mentions(answer);
  if (subject.length !== 1) return;
  const [{ start, end, type }] = subject;
  if (/^(?:את )?$/u.test(answer.slice(0, start)) && end === answer.length) return type;
}

// Keep the question mark with its clause. Never transfer an evidence span across clauses.
function clausesOf(text: string) {
  return text.split(/[,;.!]+|(?<=[?？])\s*|\s+(?:אבל|אלא|אך|ולכן)\s+|\s+ו(?=(?:אל |לא |ת(?:חז|תקשר|וסיפ|וריד|סיר|עביר)|קחו |אשמח |אפשר |כמה |האם |בבקשה ))/u)
    .map(part => part.trim()).filter(Boolean);
}

export function recognizeIntents(text: string, proposals: readonly ConversationIntent[] = []) {
  const subjects = new Map<PossibleItem, Action>();
  const stated = new Set<PossibleItem>();
  const inquiries = new Set<PossibleItem>();
  const requests = new Set<ConversationIntent['kind']>();
  let ambiguousRemoval = false;
  let disconnection = false;
  let declineCallback = false;
  let confirmHuman = false;
  function note(type: PossibleItem, action: Action) {
    const prior = subjects.get(type);
    subjects.set(type, !prior || prior === action ? action : 'possible');
  }

  const clauses = clausesOf(text);
  for (const part of clauses) {
    const suggested = proposals.filter(p => p.evidence && part.includes(p.evidence)
      && clauses.filter(c => c.includes(p.evidence)).length === 1);
    const suggests = (kind: ConversationIntent['kind']) => suggested.some(p => p.kind === kind);
    const clause = part.replace(/\s+/gu, ' ');
    const matches = mentions(clause);
    const uncertain = hesitation.test(clause) || conditional.test(clause);
    const negative = negation.test(clause);
    const asking = question.test(clause);
    const aboutService = (asking && serviceTopic.test(clause)) || suggests('service');
    if (aboutService && !negative) {
      requests.add('service');
    }
    if (/ניתוק|מנתק|לנתק/u.test(clause) && !negative) disconnection = true;
    if (price.test(clause) || (!negative && suggests('price'))) requests.add('price');
    if (postpone.test(clause) || suggests('defer')) requests.add('defer');
    if (correction.test(clause) || suggests('correct')) requests.add('correct');

    const contactRequest = contact.test(clause) && recipient.test(clause);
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

    let listAction: Action | undefined;
    matches.forEach(({ type, start, end }, i) => {
      const before = clause.slice(matches[i - 1]?.end ?? 0, start).trim();
      const after = clause.slice(end, matches[i + 1]?.start ?? clause.length).trim();
      const hint = (kind: ConversationIntent['kind']) => suggested.some(p => p.item === type && p.kind === kind);
      const explicit = include.test(before) || /^(?:כן |בוודאות |בטוח )?(?:עובר|נכנס להובלה|מגיע איתנו|לקחת)/u.test(after);
      const carryInstruction = /(?:להוריד|תורידו|להוציא|תוציאו)/u.test(before)
        && /דרך|מהחלון|במדרגות|קומות|קומה|מנוף|לרכב/u.test(after);
      const retaining = /^נשאר(?:ת|ים)? (?:ב(?:הובלה|רשימה|הצעה)|על המשאית|איתנו)/u.test(after);
      const withdrawal = !carryInstruction && !retaining && (remove.test(before) || /^(?:נשאר|לא (?:עובר|נכלל|צריך)|תורידו|תוציאו)/u.test(after));
      const serviceOnly = (aboutService && !explicit) || (negative && serviceTopic.test(before));
      if (serviceOnly) {
        inquiries.add(type);
        return;
      }
      stated.add(type);
      if (listAction && /^(?:ואת|את)?$/u.test(before) && !after && !explicit) {
        note(type, listAction);
        return;
      }
      listAction = undefined;
      if (veto.test(before + ' ' + after)) note(type, 'protect');
      else if (conditional.test(clause) || hesitation.test(before) || (!matches[i + 1] && hesitation.test(after)) || hint('possible') ||
        ((explicit || withdrawal) && asking)) note(type, 'possible');
      else if (withdrawal && !/מעלית|תמונה/u.test(before)) {
        listAction = 'exclude';
        note(type, listAction);
      }
      else if (!negative && (explicit || retaining)) note(type, 'include');
      else if (hint('exclude') || hint('remove')) {
        // Without clear local evidence, request clarification, never delete.
        if (!negative) ambiguousRemoval = true;
        note(type, 'protect');
      } else if (type === 'television' || hint('confirm')) note(type, 'possible');
      if (!withdrawal && !negative && !uncertain && (explicit || hint('add'))) requests.add('add');
    });
  }
  for (const type of inquiries) if (!stated.has(type)) note(type, 'protect');
  const inventory: Subject[] = Array.from(subjects, ([type, action]) => ({ type, action }));
  return { inventory, requests, ambiguousRemoval, disconnection, declineCallback, confirmHuman };
}

export function hasConversationRequest(text: string): boolean {
  const { inventory, requests, ambiguousRemoval } = recognizeIntents(text);
  // Leave questions solely about the contents of a sent quote to its review flow.
  const quoteContents = /^(?:האם )?(?:זה|המחיר|הסכום|הצעת המחיר) כולל(?:ת)? [^,.!?]+[?？]?$/u;
  if (!inventory.length && requests.size === 1 && requests.has('service') && quoteContents.test(text.trim())) return false;
  return !!(inventory.length || requests.size || ambiguousRemoval);
}
