import type { Lead } from '../lead.js';
import type { NextQuestion } from '../requirements/types.js';
import type { ExtractionResult } from '../extraction/types.js';
import { REFRIGERATOR_SIZES } from '../extraction/patterns.js';
import { extractDateReply } from './dateReply.js';
import { applyUnavailablePhotoReply } from './photoReply.js';
import { contextualSelection, currentScope, type RemovalScope } from './removal.js';
import { namedTarget } from './intents.js';
import type { ItemType } from '../itemTypes.js';

type Ref = NextQuestion['requirements'][number];
export type PossibleItem = ItemType | 'television' | 'sofa' | 'chair' | 'table';
export type Reply = {
  extraction: ExtractionResult;
  declinedCategory?: boolean;
  changeAnswer?: boolean;
  removalTarget?: PossibleItem;
  removalSelection?: RemovalScope['targets'];
  unavailablePhoto?: number;
  inclusion?: { type: PossibleItem; confirmed: boolean };
};

export function oneFridge(lead: Lead, ref: Ref) {
  if (ref.id !== 'item.size' || ref.itemIndex === undefined) return false;
  const items = lead.moveDetails.items;
  const item = items[ref.itemIndex];
  return item?.type === 'refrigerator' && item.sizeCategory === null && (item.quantity ?? 1) === 1
    && items.filter(other => other.type === item.type).length === 1;
}

function booleanAnswer(value: string) {
  if (/^(?:כן|נכון|בדיוק|כן,? (?:נכון|בדיוק))$/u.test(value)) return true;
  if (/^(?:לא|לא נכון)$/u.test(value)) return false;
  return undefined;
}

// Only complete, single-purpose replies qualify. Any extra clause takes the ordinary
// validated extraction path, including corrections alongside an answer.
export function targetedReply(
  lead: Lead, text: string, question?: NextQuestion, referenceDate?: string,
): Reply | undefined {
  if (!question) return;
  const value = text.trim().replace(/[.!]+$/u, '').trim().replace(/\s+/gu, ' ');
  const answer = booleanAnswer(value);
  const pending = lead.conversation?.followUp;
  if (question.requirements.length !== 1) return;
  const ref = question.requirements[0];
  if (pending?.kind === 'change' && question.text === pending.text && ref.id === 'item.inclusion'
    && lead.conversation?.pendingChange) {
    const { pendingChange: change, removalScope: scope } = lead.conversation;
    if (change.kind === 'clarify' || change.kind === 'remove') {
      if (!scope || scope.confirmationId !== question.confirmationId || !currentScope(lead, scope)) {
        return answer === undefined ? undefined : { extraction: {} };
      }
      if (answer === true && change.kind === 'clarify') return { extraction: {} };
      const selection = contextualSelection(lead, scope, value);
      if (selection === 'keep') return { extraction: {}, changeAnswer: false };
      if (selection) return { extraction: {}, removalSelection: selection };
      const target = namedTarget(value);
      if (target && change.kind === 'clarify' && !scope.types.length) return { extraction: {}, removalTarget: target };
    }
    if (answer !== undefined) return { extraction: {}, changeAnswer: answer };
  }
  if (!['READY_FOR_PRICING', 'COLLECTING_INFORMATION', 'AWAITING_REVIEW'].includes(lead.status)) return;
  if (pending?.kind === 'inclusion' && question.text === pending.text && ref.id === 'item.inclusion'
    && lead.conversation?.possibleItems.includes(pending.type) && answer !== undefined) {
    return { extraction: {}, inclusion: { type: pending.type, confirmed: answer } };
  }
  const date = extractDateReply(lead, text, question, referenceDate);
  if (date) return { extraction: date };
  const photo = applyUnavailablePhotoReply(lead, text, question);
  if (photo) {
    return { extraction: {}, unavailablePhoto: ref.itemIndex };
  }
  for (const side of ['pickup', 'dropoff'] as const) {
    const location = lead.moveDetails[side];
    if (ref.id === side + '.elevator' && location.elevator === null && answer !== undefined) {
      return { extraction: { moveDetails: { [side]: { elevator: answer } } } };
    }
    if (ref.id === side + '.floor' && location.floor === null && /^(?:קומה )?-?\d{1,2}$/u.test(value)) {
      return { extraction: { moveDetails: { [side]: { floor: Number(value.replace('קומה ', '')) } } } };
    }
  }
  if (ref.id !== 'item.size' || ref.itemIndex === undefined) return;
  const item = lead.moveDetails.items[ref.itemIndex];
  if (item?.type !== 'refrigerator' || item.sizeCategory !== null) return;
  const size = /^(?:מקרר |(?:ב?גודל) )?(קטן|רגיל|גדול|(?:4|ארבע) דלתות|בינוני|סטנדרטי)$/u.exec(value)?.[1];
  const confirming = pending?.kind === 'regular' && pending.itemIndex === ref.itemIndex && pending.text === question.text;
  if (!size && answer === undefined) return;
  if (answer !== undefined && !confirming) return { extraction: {} };
  if (answer === false) return { extraction: {}, declinedCategory: true };
  if (!oneFridge(lead, ref)) return { extraction: {} };
  const category = size ? REFRIGERATOR_SIZES[size] : answer ? 'REGULAR' : undefined;
  return category
    ? { extraction: { moveDetails: { items: [{ type: 'refrigerator', sizeCategory: category }] } } }
    : { extraction: {} };
}
