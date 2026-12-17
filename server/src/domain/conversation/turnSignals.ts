import type { Lead } from '../lead.js';
import type { ExtractionResult } from '../extraction/types.js';
import type { PossibleItem } from './targetedReply.js';

// Bounded dialogue signals, never prices, customer-facing model prose or authorizations.
export function observeTurn(text: string) {
  const value = text.trim().replace(/\s+/gu, ' ');
  const possible: PossibleItem[] = [];
  const tv = /(?<!\p{L})ו?ה?טל(?:וויה|ויזיה|וויזיה|ביזיה)(?!\p{L})/u.test(value);
  const excludeTV = tv && /(?:בלי|ללא|אין|לא צריך|לא להעביר|לא לקחת)\s+(?:את )?ה?טל/u.test(value);
  if (tv && !excludeTV) possible.push('television');
  if (/(?:אולי|ייתכן|יתכן|לא בטוח|מתלבט)[^.,!?]{0,32}(?<!\p{L})ה?ארון(?!\p{L})/u.test(value)) possible.push('wardrobe');

  const removal = /(?:פינוי|לפנות|מפנים|לוקחים|תקחו|לקחת)/u.test(value) && /ישן|ישנה|פינוי|לזרוק/u.test(value);
  const photoWhy = /למה|מדוע|בשביל מה|חייבים|חובה/u.test(value) && /תמונ|צילום/u.test(value);
  const price = /כמה (?:בערך |זה )*(?:יעלה|עולה|תעלה|המחיר)|מה (?:המחיר|העלות)|אפשר (?:לקבל )?הערכ[הת] מחיר/u.test(value);
  const choices = /(?:יום|ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת|מחר|היום|\d[/.]\d).{0,40} או .{0,30}(?:יום|ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת|מחר|היום|\d[/.]\d)/u.test(value);
  const clauses = value.split(/[,;.!?]+/u).map(clause => clause.trim()).filter(Boolean);
  const human = clauses.some(clause =>
    /^(?:אפשר |אני רוצה |רוצה |אשמח |מבקש(?:ת)? |בבקשה )?(?:לדבר עם |לשוחח עם |תעבירו אותי ל|להעביר אותי ל)(?:ה?נציג|מישהו|אדם|בעל העסק|המוביל)(?: אנושי)?$/u.test(clause));
  const standalone = clauses.length === 1 && (human ||
    /^(?:למה|מדוע|בשביל מה) (?:צריך|צריכים|חייבים)(?: לשלוח)? (?:תמונה|צילום)$/u.test(clauses[0]) ||
    /^(?:אתם |אפשר )?(?:לוקחים|מפנים|לפנות|לקחת) (?:גם )?(?:את )?ה?מקרר ה?ישן$/u.test(clauses[0]));
  const defer = /(?:אפשר |בואו? )?(?:להמשיך|נתקדם|נדלג|לדלג) (?:בינתיים|הלאה|לשאלה הבאה)|^(?:אני )?(?:לא (?:זוכר|זוכרת|יודע|יודעת|בטוח|בטוחה)|אין לי מושג|מעדיף לא לענות|לא רוצה לענות)(?: כרגע)?[.!]?$/u.test(value);
  const sizeClauses = clauses.filter(clause => /מקרר/u.test(clause) || !/ארון|שידה|מכונ[הת]|מיטה|ארגז/u.test(clause));
  const informalSize = sizeClauses.map(clause =>
    /^(?:מקרר |ב?גודל )?(בינוני|סטנדרטי)$/u.exec(clause)?.[1]).find(Boolean);
  const uncertainSize = sizeClauses.some(clause =>
    /בינוני|סטנדרטי|(?:לא |אולי |או )(?:מקרר )?(?:גדול|קטן|רגיל|(?:ארבע|4) דלתות)/u.test(clause))
    && !/(?:אלא|התכוונתי ל|בעצם)\s*(?:מקרר )?(?:גדול|קטן|רגיל|(?:ארבע|4) דלתות)/u.test(value);
  return { possible, excludeTV, removal, photoWhy, price, choices, human, standalone, defer, uncertainSize, informalSize };
}

export type TurnSignals = ReturnType<typeof observeTurn>;

// Preserve independent facts even when a supplied update tries to resolve an
// uncertain alternative. This guard runs only after successful extraction.
export function protectUncertainty(lead: Lead, extraction: ExtractionResult, signals: TurnSignals): ExtractionResult {
  const result = structuredClone(extraction);
  const move = result.moveDetails;
  if (!move) return result;
  if (signals.choices) {
    delete move.requestedDate;
    delete move.requestedTime;
  }
  const fridge = lead.moveDetails.items.find(item => item.type === 'refrigerator');
  if (move.items) {
    move.items = move.items.filter(item => !signals.possible.includes('wardrobe') || item.type !== 'wardrobe');
    for (const item of move.items) {
      if (item.type === 'refrigerator' && (signals.uncertainSize || (fridge?.quantity ?? 1) > 1)) {
        delete item.sizeCategory;
      }
    }
  }
  return result;
}

export function answerQuestion(signals: TurnSignals) {
  if (signals.photoWhy) return 'תמונה עוזרת לבדוק את הגודל ואת אופן הנשיאה. בהדגמה אין העלאת תמונות. אפשר למסור מידות או להמשיך בלי תמונה.';
  if (signals.removal) return 'פינוי פריט ישן דורש בדיקה של בעל העסק. סימנתי את הבקשה לבדיקה בהדגמה.';
  if (signals.price) return 'המחיר תלוי בפריטים, במסלול ובתנאי הגישה. רק בעל העסק יכול לאשר הצעת מחיר.';
}
