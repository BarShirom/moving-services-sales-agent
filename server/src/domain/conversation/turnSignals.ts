import type { Lead } from '../lead.js';
import type { ExtractionResult } from '../extraction/types.js';
import { mentions, recognizeIntents } from './intents.js';
import { topicList } from './services.js';

// Bounded dialogue signals, never prices, customer-facing model prose or authorizations.
export function observeTurn(text: string, proposals?: ExtractionResult['intents']) {
  const value = text.trim().replace(/\s+/gu, ' ');
  const intents = recognizeIntents(text, proposals);
  const { inventory, requests } = intents;
  const possible = inventory.filter(i => i.action === 'possible').map(i => i.type);
  const removal = /(?:פינוי|לפנות|מפנים|לוקחים|תקחו|לקחת)/u.test(value) && /ישן|ישנה|פינוי|לזרוק/u.test(value);
  const photoWhy = /למה|מדוע|בשביל מה|חייבים|חובה/u.test(value) && /תמונ|צילום/u.test(value);
  const price = requests.has('price');
  const choices = /(?:יום|ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת|מחר|היום|\d[/.]\d).{0,40} או .{0,30}(?:יום|ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת|מחר|היום|\d[/.]\d)/u.test(value);
  const clauses = value.split(/[,;.!?]+/u).map(clause => clause.trim()).filter(Boolean);
  const directHuman = clauses.some(clause =>
    /^(?:אפשר |אני רוצה |רוצה |אשמח |מבקש(?:ת)? |בבקשה )?(?:לדבר עם |לשוחח עם |תעבירו אותי ל|להעביר אותי ל)(?:ה?נציג|מישהו|אדם|בעל העסק|המוביל)(?: אנושי)?$/u.test(clause));
  const standalone = clauses.length === 1 && (directHuman ||
    /^(?:למה|מדוע|בשביל מה) (?:צריך|צריכים|חייבים)(?: לשלוח)? (?:תמונה|צילום)$/u.test(clauses[0]) ||
    /^(?:אתם |אפשר )?(?:לוקחים|מפנים|לפנות|לקחת) (?:גם )?(?:את )?ה?מקרר ה?ישן$/u.test(clauses[0]));
  const human = directHuman || requests.has('human');
  const defer = requests.has('defer');
  const sizeClauses = clauses.filter(clause => /מקרר/u.test(clause) || !/ארון|שידה|מכונ[הת]|מיטה|ארגז/u.test(clause));
  const informalSize = sizeClauses.map(clause =>
    /^(?:מקרר |ב?גודל )?(בינוני|סטנדרטי)$/u.exec(clause)?.[1]).find(Boolean);
  const uncertainSize = sizeClauses.some(clause =>
    /בינוני|סטנדרטי|(?:לא |אולי |או )(?:מקרר )?(?:גדול|קטן|רגיל|(?:ארבע|4) דלתות)/u.test(clause))
    && !/(?:אלא|התכוונתי ל|בעצם)\s*(?:מקרר )?(?:גדול|קטן|רגיל|(?:ארבע|4) דלתות)/u.test(value);
  return { ...intents, possible, removal, photoWhy, price, choices, human, standalone, defer, uncertainSize, informalSize };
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
    move.items = move.items.flatMap(item => {
      // A number in an answer to "how many to remove?" is not a replacement
      // total. Only the scoped decision can change these rows. Other facts
      // (e.g. a floor correction in the same turn) still pass through.
      const scope = lead.conversation?.removalScope;
      if (scope && (scope.types.includes(item.type) || !scope.types.length)
        && lead.moveDetails.items.some(known => known.type === item.type)) return [];
      // A literal span can still be tagged with the wrong type. It cannot
      // justify a correction to an unrelated row (or create that row).
      const conflicting = result.intents?.some(intent => {
        if (intent.item !== item.type) return false;
        const named = mentions(intent.evidence);
        return named.length && named.every(m => m.type !== item.type);
      });
      const action = signals.inventory.find(i => i.type === item.type)?.action;
      if (conflicting && action !== 'include') return [];
      if (lead.conversation?.possibleItems.includes(item.type) && action !== 'include') return [];
      if (signals.ambiguousRemoval && !action) return [];
      // A service question cannot add work. An explicit refusal of work on a
      // known item can update only that flag, even when inventory is protected.
      const refusal: typeof item = { type: item.type };
      for (const [topic, flag] of [['פירוק', 'requiresDisassembly'], ['הרכבה', 'requiresAssembly']] as const) {
        const statements = signals.serviceStatements.filter(s => s.topics.includes(topic) && s.subjects.includes(item.type));
        if (signals.serviceTopics.includes(topic) && !statements.length) delete item[flag];
        if (item[flag] === false && statements.some(s => s.negative)) refusal[flag] = false;
      }
      if (action && action !== 'include') {
        return action === 'protect' && Object.keys(refusal).length > 1 && lead.moveDetails.items.some(i => i.type === item.type)
          ? [refusal] : [];
      }
      if (item.type === 'refrigerator' && (signals.uncertainSize || (fridge?.quantity ?? 1) > 1)) {
        delete item.sizeCategory;
      }
      return [item];
    });
  }
  return result;
}

export function answerQuestion(signals: TurnSignals) {
  const answers: string[] = [];
  if (signals.photoWhy) answers.push('תמונה עוזרת לבדוק את הגודל ואת אופן הנשיאה. בהדגמה אין העלאת תמונות. אפשר למסור מידות או להמשיך בלי תמונה.');
  if (signals.removal) answers.push('פינוי פריט ישן דורש בדיקה של בעל העסק. סימנתי את הבקשה לבדיקה בהדגמה.');
  const callback = signals.requests.has('callback') && !signals.declineCallback;
  const topics = topicList(signals.serviceTopics);
  if (signals.requests.has('service') && !callback) {
    answers.push('לגבי ' + (topics || 'השירות הנוסף') + ', צריך לבדוק עם בעל העסק מה אפשרי ומה העלות.');
  }
  if (signals.price) answers.push('המחיר תלוי בפריטים, במסלול ובתנאי הגישה. רק בעל העסק יכול לאשר הצעת מחיר.');
  if (callback) {
    const topic = topics ? ' לגבי ' + topics : signals.requests.has('service') ? ' לגבי השירות הנוסף' : '';
    answers.push('סימנתי בהדגמה את בקשתך לחזרה' + topic + '. לא נשלחה פנייה ואין הבטחה לשיחה.');
  }
  return answers.join(' ') || undefined;
}
