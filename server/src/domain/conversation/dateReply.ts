import type { Lead } from '../lead.js';
import type { NextQuestion } from '../requirements/types.js';
import type { ExtractionResult } from '../extraction/types.js';
import { normalizeRequestedDate } from '../extraction/normalizeRequestedDate.js';

/** A narrow date-only answer to the active question needs no external extraction. */
export function extractDateReply(
  lead: Lead, text: string, lastQuestion?: NextQuestion, referenceDate?: string,
): ExtractionResult | undefined {
  if (lead.moveDetails.requestedDate !== null || lastQuestion?.requirements.length !== 1
    || lastQuestion.requirements[0].id !== 'requestedDate') return undefined;
  const reply = text.trim().replace(/\s+/gu, ' ');
  // These exact replies contain no other facts to lose. Keep the date missing and
  // let the response layer clarify or acknowledge a promise to check later.
  if (/^(?:לא\s+)?(?:היום|מחרתיים|מחר)(?:\s+או\s+(?:היום|מחרתיים|מחר))*[?!.]?$/u.test(reply)
    && !/^(?:היום|מחר|מחרתיים)[.!]?$/u.test(reply)) return {};
  if (/^(?:ב?יום\s+(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)|ב?שבוע הבא)[.!?]?$/u.test(reply)
    || /^(?:היום|מחר|מחרתיים)\s+(?:אבדוק|אברר)\s+ו?(?:אעדכן|אודיע)[.!]?$/u.test(reply)) return {};
  // Corrections and compound messages keep the full extraction/validation path.
  const relative = /^(היום|מחר|מחרתיים)[.!]?$/u.exec(reply)?.[1];
  if (!relative && !/^(?:\d{4}-\d{2}-\d{2}|\d{1,2}([/.])\d{1,2}(?:\1\d{4})?)$/.test(reply)) return undefined;
  // Calendar/reference validation errors propagate; do not accept or hide invalid dates.
  const requestedDate = normalizeRequestedDate(relative ?? reply, referenceDate);
  return requestedDate === undefined ? {} : { moveDetails: { requestedDate } };
}
