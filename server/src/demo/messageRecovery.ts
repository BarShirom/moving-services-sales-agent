import type { DemoSnapshot } from './types.js';

export function pendingRemovalQuestion({ lead, nextQuestion }: DemoSnapshot): string | undefined {
  const { pendingChange, followUp, removalScope } = lead.conversation ?? {};
  if (lead.status !== 'HUMAN_HANDOFF' && lead.status !== 'LOST'
    && (pendingChange?.kind === 'remove' || pendingChange?.kind === 'clarify')
    && nextQuestion?.requirements[0]?.id === 'item.inclusion'
    && removalScope && nextQuestion.confirmationId === removalScope.confirmationId
    && followUp?.kind === 'change' && nextQuestion.text === followUp.text) return nextQuestion.text;
}

// A direct human request is handled locally. It records a handoff in the
// demonstration only, even when provider admission is closed.
const manual = 'אפשר לכתוב ״לדבר עם נציג״ כדי לסמן טיפול ידני בהדגמה. אין שליחה לנציג.';
const unchanged = 'לא שיניתי את הפרטים בשיחה.';
const invalid = 'לא הצלחתי לוודא שהבנתי את ההודעה נכון.';
const closed = 'עיבוד ה-AI סגור כרגע.';
const unavailable = 'ההודעה לא עובדה והמידע הקודם נשמר.';
export const exhaustedMessage = 'מכסת ה-AI בהדגמה מוצתה. ' + unavailable + ' ' + manual;

// The client reconstructs these same messages using its last confirmed
// snapshot. Never derive a clarification from a rejected patch or the draft.
export function messageRecovery(state?: DemoSnapshot) {
  const question = state?.nextQuestion;
  const current = state && pendingRemovalQuestion(state);
  const resume = current ?? manual;
  const clarify = current ?? (question?.requirements[0]?.id === 'requestedDate'
    ? 'אפשר לכתוב בנפרד את תאריך ההובלה המלא, כולל השנה.'
    : 'אפשר לכתוב כל פרט בהודעה קצרה ונפרדת. ' + manual);
  return {
    EXTRACTION_FAILED: {
      invalid: invalid + ' ' + unchanged + ' ' + clarify,
      transport: 'שירות עיבוד ההודעות לא הגיב כראוי. ' + unchanged + ' אפשר לנסות מאוחר יותר או לכתוב ״לדבר עם נציג״ לטיפול ידני בהדגמה.',
      tooLong: 'אין אפשרות לעבד את כל הפרטים בהודעה אחת. ' + unchanged + ' ' + manual,
      unknown: 'לא הצלחנו לעבד את ההודעה כרגע. המידע הקודם נשמר. ' + manual,
    },
    AI_WINDOW_CLOSED: {
      invalid: invalid + ' ' + unchanged + ' ' + closed + ' ' + resume,
      transport: 'הייתה תקלה בעיבוד ההודעה. ' + unchanged + ' ' + closed + ' ' + resume,
      closed: closed + ' ' + unavailable + ' ' + resume,
      busy: 'השירות עמוס כרגע. ' + unavailable + ' אפשר להמתין או לכתוב ״לדבר עם נציג״ לטיפול ידני בהדגמה.',
      exhausted: exhaustedMessage,
    },
    AI_NOT_CONFIGURED: { disabled: 'עיבוד ההודעות בעזרת AI אינו זמין כרגע. ' + unavailable + ' ' + manual },
    AI_BUDGET_EXHAUSTED: { exhausted: exhaustedMessage },
  };
}
