import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OwnerDemoState } from '../src/demo/ownerTypes.js';
import { acceptCustomerResult, applyOwnerAction, generatePricing, handleQuoteReply,
  ownerSnapshot, sampleOwnerState } from '../src/demo/ownerWorkflow.js';
import { processCustomerMessageWithExtractor } from '../src/domain/conversation/processCustomerMessage.js';
import type { ExtractionResult } from '../src/domain/extraction/types.js';
import { quoteAcceptanceQuestion } from '../src/domain/quote/quoteScope.js';

function approval(state: OwnerDemoState) {
  return { action: 'APPROVE' as const, leadId: state.customer.lead.id, revision: state.revision,
    pricingEvaluationId: state.pricingEvaluation!.id, reviewedPhotoItemIndices: ownerSnapshot(state).pendingPhotoItemIndices };
}

function offer() {
  const state = sampleOwnerState();
  return applyOwnerAction(state, approval(state));
}

async function request(state: OwnerDemoState, text: string, facts: ExtractionResult = {}) {
  assert.equal(handleQuoteReply(state, text), null, 'Use the actual conversation path for this request');
  const result = await processCustomerMessageWithExtractor(state.customer.lead, text, {
    lastQuestion: state.customer.nextQuestion ?? undefined, extractor: () => facts,
  });
  const next = acceptCustomerResult(state, result);
  assert.equal(next.customer.lead.messages.at(-1)?.text, next.customer.responseText);
  assert.equal(next.customer.lead.messages.at(-2)?.text, text);
  if (result.acknowledgement) assert.ok(next.customer.responseText.includes(result.acknowledgement));
  return next;
}

const remove = 'לא צריך להעביר את המקרר';
const cancel = 'אני רוצה לבטל את ההובלה';

test('a tentative manual item blocks pricing and invalidates a sent quote even after exclusion', async () => {
  const held = await request(sampleOwnerState(), 'אולי נוסיף שולחן אוכל');
  assert.equal(ownerSnapshot(held).actions.approve, false);
  assert.equal(ownerSnapshot(held).actions.adjust, false);
  assert.throws(() => generatePricing(held));
  const sent = offer();
  const pending = await request(sent, 'אולי נוסיף שולחן אוכל');
  assert.equal(pending.customer.quote?.status, 'INVALIDATED');
  assert.equal(pending.pricingStale, true);
  const excluded = await request(pending, 'השולחן נשאר בבית');
  assert.deepEqual(excluded.customer.lead.moveDetails, sent.customer.lead.moveDetails);
  assert.equal(excluded.activeQuoteQuestionId, null);
  assert.equal(handleQuoteReply(excluded, 'כן'), null);
  assert.equal(ownerSnapshot(excluded).actions.approve, false);
});

test('pending removal blocks owner approval, adjustment and recalculation before a quote', async () => {
  const state = sampleOwnerState();
  const held = await request(state, remove);
  assert.ok(held.customer.lead.conversation?.pendingChange);
  assert.deepEqual(held.customer.lead.moveDetails, state.customer.lead.moveDetails);
  const actions = ownerSnapshot(held).actions;
  assert.equal(actions.approve, false);
  assert.equal(actions.adjust, false);
  assert.equal(actions.recalculate, false);
  assert.equal(actions.requestMoreInfo, false, 'Another question would displace the pending confirmation');
  assert.equal(actions.takeOver, true);
  assert.throws(() => applyOwnerAction(held, approval(held)));
  assert.throws(() => generatePricing(held));
  const declined = await request(held, 'לא');
  assert.equal(ownerSnapshot(declined).actions.approve, true);
  assert.throws(() => applyOwnerAction(declined, approval(state)), /השתנתה/);
  assert.deepEqual(declined.quotes, []);
});

test('only a fresh answer to the resumed question may accept the unchanged quote', async () => {
  const sent = offer();
  const held = await request(sent, cancel);
  assert.equal(held.activeQuoteQuestionId, null);
  assert.equal(held.customer.lead.conversation?.followUp?.kind, 'change');
  assert.match(held.customer.nextQuestion!.text, /לבטל|ביטול/);
  assert.deepEqual(held.quotes, sent.quotes);
  const expected = { quoteId: sent.currentQuoteId!, quoteVersion: sent.quotes[0].version };
  assert.throws(() => handleQuoteReply(held, 'כן', undefined, expected), /השתנתה/);
  const declined = await request(held, 'לא');
  assert.equal(declined.customer.lead.status, 'QUOTE_SENT');
  assert.equal(declined.activeQuoteQuestionId, sent.currentQuoteId);
  assert.equal(declined.customer.nextQuestion?.text, quoteAcceptanceQuestion);
  assert.match(declined.customer.responseText, /השארתי|נשאר/);
  assert.deepEqual(declined.quotes, sent.quotes);
  assert.equal(declined.coordinationSummary, null);
  assert.equal(handleQuoteReply(declined, 'כן', undefined, expected)?.customer.lead.status, 'WON');
});

test('yes to removal changes inventory only, preserving the original quote and price as history', async () => {
  const sent = offer();
  const held = await request(sent, remove);
  const revised = await request(held, 'כן');
  assert.deepEqual(revised.customer.lead.moveDetails.items, [sent.quotes[0].scope.items[1]]);
  assert.equal(revised.customer.quote?.status, 'INVALIDATED');
  assert.deepEqual(revised.quotes, [{ ...sent.quotes[0], status: 'INVALIDATED' }]);
  assert.deepEqual(revised.pricingHistory, sent.pricingHistory);
  assert.deepEqual(revised.reviews, sent.reviews);
  assert.equal(revised.pricingStale, true);
  assert.equal(revised.activeQuoteQuestionId, null);
  assert.equal(revised.coordinationSummary, null);
  assert.equal(handleQuoteReply(revised, 'כן'), null);
  assert.equal(ownerSnapshot(revised).actions.approve, false);
  const priced = generatePricing(revised);
  assert.equal(priced.pricingEvaluation!.humanApprovalRequired, true);
  assert.deepEqual(priced.quotes, revised.quotes);
});

test('a separate scope correction during confirmation cannot resurrect the original offer', async () => {
  const held = await request(offer(), cancel);
  const corrected = await request(held, 'תיקון, קומת האיסוף היא 4', { moveDetails: { pickup: { floor: 4 } } });
  assert.equal(corrected.customer.lead.moveDetails.pickup.floor, 4);
  assert.equal(corrected.customer.quote?.status, 'INVALIDATED');
  assert.equal(corrected.pricingStale, true);
  assert.equal(corrected.activeQuoteQuestionId, null);
  const after = corrected.customer.lead.conversation?.pendingChange ? await request(corrected, 'לא') : corrected;
  assert.equal(after.customer.quote?.status, 'INVALIDATED');
  assert.equal(handleQuoteReply(after, 'כן'), null);
});

test('declining cancellation cannot dismiss other conditions or revive a superseded request', async () => {
  for (const messages of [
    [cancel, 'כן, אבל רק אחרי 18:00'],
    [remove, cancel],
    [cancel + ', לא צריך להעביר את המקרר'],
    [cancel + ', אפשר שתחזרו אליי?'],
  ]) {
    const sent = offer();
    let held = sent;
    for (const text of messages) held = await request(held, text);
    assert.equal(held.activeQuoteQuestionId, null);
    assert.equal(held.customer.quote?.status, 'INVALIDATED');
    assert.ok(held.customer.lead.conversation?.pendingChange);
    const declined = await request(held, 'לא');
    assert.equal(declined.pricingStale, true);
    assert.equal(declined.customer.quote?.status, 'INVALIDATED');
    assert.equal(handleQuoteReply(declined, 'כן'), null);
    assert.deepEqual(declined.customer.lead.moveDetails, sent.customer.lead.moveDetails);
    assert.deepEqual(declined.reviews, sent.reviews);
    assert.equal(declined.coordinationSummary, null);
  }
});

test('confirmed cancellation is a manual request, never a sale or a reversal of an acceptance', async () => {
  const sent = offer();
  for (const state of [sent, handleQuoteReply(sent, 'כן')!]) {
    const held = await request(state, cancel);
    assert.ok(held.customer.lead.conversation?.pendingChange);
    assert.ok(!held.customer.lead.conversation?.cancellationRequested);
    const stopped = await request(held, 'כן');
    assert.equal(stopped.customer.lead.status, 'HUMAN_HANDOFF');
    assert.equal(stopped.customer.lead.conversation?.cancellationRequested, true);
    assert.match(stopped.customer.responseText, /ביטול/);
    assert.equal(stopped.customer.nextQuestion, null);
    assert.deepEqual(stopped.customer.lead.moveDetails, state.customer.lead.moveDetails);
    assert.deepEqual(stopped.reviews, state.reviews);
    assert.equal(stopped.pricingStale, true);
    if (state.coordinationSummary) {
      assert.deepEqual(stopped.quotes, state.quotes);
      assert.deepEqual(stopped.coordinationSummary, { ...state.coordinationSummary, status: 'REVIEW_REQUIRED' });
    } else {
      assert.equal(stopped.customer.quote?.status, 'INVALIDATED');
      assert.equal(stopped.coordinationSummary, null);
    }
  }
});

test('service and callback questions reach the conversation after owner review and acceptance', async () => {
  const sent = offer();
  for (const state of [sent, handleQuoteReply(sent, 'כן')!]) {
    const callback = await request(state, 'אפשר שתחזרו אליי?');
    assert.equal(callback.customer.lead.conversation?.callbackRequested, true);
    assert.match(callback.customer.responseText, /חזר|חזרה|טלפו/);
    assert.doesNotMatch(callback.customer.responseText, /נחזור אל|ניצור קשר|העברתי את/);
    const service = await request(state, 'אתם גם מנתקים מכונת כביסה?');
    assert.equal(service.customer.lead.conversation?.serviceAsked, true);
    assert.match(service.customer.responseText, /ניתוק|שירות/);
    for (const next of [callback, service]) {
      assert.equal(next.activeQuoteQuestionId, null);
      assert.deepEqual(next.customer.lead.moveDetails, state.customer.lead.moveDetails);
      assert.deepEqual(next.quotes[0].acceptance, state.quotes[0].acceptance);
      assert.equal(next.customer.lead.status, 'HUMAN_HANDOFF');
    }
  }
});

test('a correction alongside an explicit handoff marks accepted scope for review without losing its history', async () => {
  const accepted = handleQuoteReply(offer(), 'מאשר')!;
  const next = await request(accepted, 'קומת האיסוף היא 4, אפשר לדבר עם נציג?', { moveDetails: { pickup: { floor: 4 } } });
  assert.equal(next.customer.lead.status, 'HUMAN_HANDOFF');
  assert.equal(next.customer.lead.moveDetails.pickup.floor, 4);
  assert.equal(next.customer.nextQuestion, null);
  assert.equal(next.pricingStale, true);
  assert.deepEqual(next.quotes, accepted.quotes);
  assert.deepEqual(next.coordinationSummary, { ...accepted.coordinationSummary, status: 'REVIEW_REQUIRED' });
  assert.match(next.customer.responseText, /אינם נשלחים לנציג/);
});
