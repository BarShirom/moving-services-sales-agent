import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptCustomerResult, applyOwnerAction, freshOwnerState, generatePricing, handleQuoteReply,
  ownerSnapshot, sampleOwnerState } from '../src/demo/ownerWorkflow.js';
import { createMoveItem } from '../src/domain/createMoveItem.js';
import { evaluateRequirements } from '../src/domain/requirements/evaluateRequirements.js';
import { processCustomerMessageWithExtractor } from '../src/domain/conversation/processCustomerMessage.js';
import { buildConversationResponse } from '../src/domain/conversation/buildConversationResponse.js';
import { quoteAcceptanceQuestion } from '../src/domain/quote/quoteScope.js';
import type { OwnerDemoState } from '../src/demo/ownerTypes.js';
import { createAIExtractor } from '../src/integrations/openai/extractMessageWithAI.js';
import { AIExtractionError } from '../src/integrations/openai/errors.js';
import type { AIExtraction } from '../src/integrations/openai/schema.js';

const now = new Date('2026-10-07T10:00:00.000Z');
const acceptedAt = new Date('2026-10-07T11:00:00.000Z');
const token = (state: OwnerDemoState) => ({ leadId: state.customer.lead.id, revision: state.revision });
const approve = (state: OwnerDemoState) => ({ ...token(state), action: 'APPROVE' as const,
  pricingEvaluationId: state.pricingEvaluation!.id, reviewedPhotoItemIndices: ownerSnapshot(state).pendingPhotoItemIndices });
const finalize = (state: OwnerDemoState, amount: number) => ({ ...token(state), action: 'ADJUST_PRICE' as const,
  pricingEvaluationId: state.pricingEvaluation!.id, amount, scopeConfirmed: true, omittedCostsAcknowledged: true,
  reviewedPhotoItemIndices: ownerSnapshot(state).pendingPhotoItemIndices });
function partialFixture() {
  const state = sampleOwnerState();
  state.customer.lead.moveDetails.items.push(createMoveItem('dresser'));
  state.customer.lead.moveDetails.pickup.address = 'כתובת הדגמה לא רשומה 10';
  state.customer.lead.moveDetails.dropoff.floor = 1;
  state.customer.lead.moveDetails.dropoff.elevator = false;
  state.customer.requirements = evaluateRequirements(state.customer.lead);
  return generatePricing(state, now);
}

test('complete quote approval records scope and explicit missing-photo decision without changing evidence', () => {
  const state = sampleOwnerState();
  const before = structuredClone(state);
  const action = approve(state);
  assert.deepEqual(ownerSnapshot(state).pendingPhotoItemIndices, [0]);
  assert.throws(() => applyOwnerAction(state, { ...action, reviewedPhotoItemIndices: [] }, now), /תמונה/);
  const sent = applyOwnerAction(state, action, now);
  assert.deepEqual(state, before);
  assert.deepEqual(sent.pricingEvaluation, before.pricingEvaluation);
  assert.equal(sent.customer.lead.moveDetails.items[0].photoStatus, 'NOT_AVAILABLE');
  assert.equal(sent.customer.requirements.pendingReview.some(requirement => requirement.id === 'item.photo'), true);
  assert.equal(sent.quotes.length, 1);
  assert.equal(sent.quotes[0].approvedAmount, 900);
  assert.equal(sent.quotes[0].sentAt, now.toISOString());
  assert.equal(sent.quotes[0].scopeFingerprint, sent.reviews[0].scopeFingerprint);
  assert.deepEqual(sent.quotes[0].scope, state.customer.lead.moveDetails);
  assert.equal(sent.reviews[0].scopeVersion, 1);
  assert.deepEqual(sent.reviews[0].reviewedPhotoItemIndices, [0]);
  assert.equal(sent.customer.nextQuestion?.text, quoteAcceptanceQuestion);
  assert.equal(sent.customer.lead.status, 'QUOTE_SENT');
  assert.equal(ownerSnapshot(sent).actions.approve, false);
  assert.match(sent.customer.responseText, /900 ₪/);
  assert.match(sent.customer.responseText, /עדיין לא שוריין/);
  assert.doesNotMatch(JSON.stringify(sent.customer), /pricingEvaluationId|ownerReviewId|scopeFingerprint|confidence|internalReason|unresolvedDetails/);
});

test('partial subtotal requires explicit finalization even when owner deliberately chooses the same amount', () => {
  const state = partialFixture();
  assert.equal(state.pricingEvaluation!.suggestedAmount, 950);
  assert.equal(state.pricingEvaluation!.completeness, 'PARTIAL_RECOMMENDATION');
  assert.equal(ownerSnapshot(state).actions.approve, false);
  assert.equal(ownerSnapshot(state).actions.adjust, true);
  assert.throws(() => applyOwnerAction(state, approve(state), now));
  const action = finalize(state, 950);
  assert.throws(() => applyOwnerAction(state, { ...action, omittedCostsAcknowledged: false }, now));
  assert.throws(() => applyOwnerAction(state, { ...action, scopeConfirmed: false }, now));
  for (const amount of [950, 1300]) {
    const sent = applyOwnerAction(state, { ...action, amount, internalReason: 'PRIVATE owner calculation' }, now);
    assert.equal(sent.reviews[0].suggestedAmount, 950);
    assert.equal(sent.reviews[0].approvedAmount, amount);
    assert.equal(sent.reviews[0].omittedCostsAcknowledged, true);
    assert.equal(sent.reviews[0].scopeConfirmed, true);
    assert.equal(sent.pricingEvaluation!.completeness, 'PARTIAL_RECOMMENDATION');
    assert.equal(sent.customer.quote!.approvedAmount, amount);
    assert.doesNotMatch(JSON.stringify(sent.customer), /PRIVATE|omittedComponents|reviewReasons|confidence/);
  }
});

test('manual quote with no engine amount requires a valid entered total and omitted-cost acknowledgement', () => {
  const state = partialFixture();
  state.customer.lead.moveDetails.items = [createMoveItem('dresser')];
  state.customer.requirements = evaluateRequirements(state.customer.lead);
  const manual = generatePricing(state, now);
  assert.equal(manual.pricingEvaluation!.suggestedAmount, null);
  assert.equal(manual.pricingEvaluation!.completeness, 'CANNOT_PRICE');
  assert.throws(() => applyOwnerAction(manual, approve(manual), now));
  for (const amount of [0, -1, NaN, Infinity, 12.345]) assert.throws(() => applyOwnerAction(manual, finalize(manual, amount), now));
  const sent = applyOwnerAction(manual, finalize(manual, 700), now);
  assert.equal(sent.reviews[0].suggestedAmount, null);
  assert.equal(sent.quotes[0].approvedAmount, 700);
});

test('duplicate clicks and stale evaluation/scope reject without creating quote records', () => {
  const state = partialFixture();
  const action = finalize(state, 1100);
  const sent = applyOwnerAction(state, action, now);
  assert.throws(() => applyOwnerAction(sent, action, now), /השתנתה/);
  assert.equal(sent.quotes.length, 1);
  assert.equal(sent.reviews.length, 1);
  const changed = structuredClone(state);
  changed.customer.lead.moveDetails.pickup.floor = 3;
  assert.throws(() => applyOwnerAction(changed, action, now));
  assert.equal(changed.quotes.length, 0);
  assert.throws(() => applyOwnerAction(state, { ...action, pricingEvaluationId: 'old-evaluation' }, now));
});

for (const reply of ['כן', 'מאשר', 'מאשרת', 'סגור', 'אני מאשר', 'אני מאשרת', 'מאשר את ההצעה', 'מאשרת את ההצעה',
  'אני מאשר את ההצעה', 'אני מאשרת את ההצעה!']) {
  test(`contextual ${reply} accepts one current quote and creates one pending-coordination summary`, () => {
    const state = partialFixture();
    const sent = applyOwnerAction(state, finalize(state, 1100), now);
    const accepted = handleQuoteReply(sent, reply, acceptedAt)!;
    assert.equal(sent.customer.lead.status, 'QUOTE_SENT');
    assert.equal(accepted.customer.lead.status, 'WON');
    assert.equal(accepted.quotes[0].acceptance!.amount, 1100);
    assert.equal(accepted.quotes[0].acceptance!.quoteId, accepted.currentQuoteId);
    assert.equal(accepted.quotes[0].acceptance!.quoteVersion, 1);
    assert.equal(accepted.quotes[0].acceptance!.acceptedAt, acceptedAt.toISOString());
    assert.equal(accepted.coordinationSummary!.status, 'PENDING');
    assert.equal(accepted.coordinationSummary!.acceptedAmount, 1100);
    assert.deepEqual(accepted.coordinationSummary!.scope, sent.quotes[0].scope);
    assert.ok(accepted.coordinationSummary!.unresolvedDetails.some(detail => detail.includes('תמונה')));
    assert.equal(accepted.customer.nextQuestion, null);
    assert.match(accepted.customer.responseText, /1,100 ₪/);
    assert.match(accepted.customer.responseText, /מועד ההובלה עדיין לא שוריין/);
    assert.match(accepted.customer.responseText, /תיאום ידני מחוץ להדגמה/);
    assert.match(accepted.customer.responseText, /לא הוקצה צוות/);
    const again = handleQuoteReply(accepted, reply, new Date('2026-10-08T10:00:00Z'));
    assert.strictEqual(again, accepted);
  });
}

test('affirmatives to another active question cannot accept a quote even with an old displayed quote token', () => {
  assert.equal(handleQuoteReply(freshOwnerState(), 'כן', acceptedAt), null);
  const state = sampleOwnerState();
  const sent = applyOwnerAction(state, approve(state), now);
  const requested = applyOwnerAction(sent, { ...token(sent), action: 'REQUEST_MORE_INFO', question: 'האם יש מעלית בפריקה?' }, now);
  const quoted = requested.customer.quote!;
  assert.equal(quoted.status, 'INVALIDATED');
  assert.equal(handleQuoteReply(requested, 'כן', acceptedAt, { quoteId: quoted.id, quoteVersion: quoted.version }), null);
  assert.equal(requested.quotes[0].acceptance, null);
  const anotherQuestion = structuredClone(sent);
  anotherQuestion.customer.nextQuestion = { text: 'האם יש מעלית?', requirements: [{ id: 'dropoff.elevator' }] };
  assert.equal(handleQuoteReply(anotherQuestion, 'כן', acceptedAt), null);
});

test('questions, negation and objections never accept or automatically mark the lead lost', () => {
  for (const message of ['זה כולל פירוק?', 'כן?', 'אני מאשר את ההצעה?', 'יקר לי', 'לא']) {
    const state = sampleOwnerState();
    const sent = applyOwnerAction(state, approve(state), now);
    const result = handleQuoteReply(sent, message, acceptedAt)!;
    assert.equal(result.customer.lead.status, 'HUMAN_HANDOFF');
    assert.equal(result.quotes[0].acceptance, null);
    assert.equal(result.coordinationSummary, null);
    assert.equal(result.activeQuoteQuestionId, null);
  }
});

test('conditional acceptance falls through extraction and unextracted conditions invalidate rather than silently close', async () => {
  for (const text of ['כן, אבל יש גם עוד ארון', 'כן, אבל רק אחרי 18:00', 'סגור, רק שהפריקה עכשיו בקומה 4',
    'כן. אבל רק בתנאי שנציג יבדוק את התנאי החדש', 'סגור! רק אחרי 18:00', 'מאשרת; בתנאי שהשינוי אושר',
    'אני מאשר, אבל רק אחרי 18:00', 'מאשר את ההצעה אם תוסיפו ארון', 'אני מאשרת את ההצעה. הפריקה בקומה 4',
    'אפשר רק אחרי 18:00?', 'זה כולל פריקה בקומה 4?']) {
    const state = sampleOwnerState();
    const sent = applyOwnerAction(state, approve(state), now);
    assert.equal(handleQuoteReply(sent, text, acceptedAt), null);
    const result = await processCustomerMessageWithExtractor(sent.customer.lead, text, {
      lastQuestion: sent.customer.nextQuestion!, referenceDate: '2026-10-07', extractor: () => ({}),
    });
    const changed = acceptCustomerResult(sent, result, acceptedAt);
    assert.equal(changed.quotes[0].status, 'INVALIDATED');
    assert.equal(changed.quotes[0].acceptance, null);
    assert.equal(changed.customer.lead.status, 'HUMAN_HANDOFF');
    assert.match(changed.customer.responseText, /האוטומציה בהדגמה נעצרה/);
    assert.match(changed.customer.responseText, /בשיחת ההדגמה הזמנית/);
  }
});

test('later accepted-scope changes preserve the accepted record and hand off coordination for review', async () => {
  const state = sampleOwnerState();
  const accepted = handleQuoteReply(applyOwnerAction(state, approve(state), now), 'כן', acceptedAt)!;
  const originalQuote = structuredClone(accepted.quotes[0]);
  const result = await processCustomerMessageWithExtractor(accepted.customer.lead, 'הפריקה בקומה 4', {
    referenceDate: '2026-10-07', extractor: () => ({ moveDetails: { dropoff: { floor: 4 } } }),
  });
  const changed = acceptCustomerResult(accepted, result, acceptedAt);
  assert.deepEqual(changed.quotes[0], originalQuote);
  assert.equal(changed.customer.lead.moveDetails.dropoff.floor, 4);
  assert.equal(changed.coordinationSummary!.scope.dropoff.floor, originalQuote.scope.dropoff.floor);
  assert.equal(changed.coordinationSummary!.status, 'REVIEW_REQUIRED');
  assert.equal(changed.customer.lead.status, 'HUMAN_HANDOFF');
  assert.equal(changed.customer.nextQuestion, null);
  assert.match(changed.customer.responseText, /האישור הקודם נשמר/);
  assert.match(changed.customer.responseText, /מחוץ להדגמה/);
  assert.doesNotMatch(changed.customer.responseText, /נציג יבדוק|ימשיך איתך|יחזור אליך/);
  const conditionText = 'אפשר רק אחרי 18:00?';
  assert.equal(handleQuoteReply(accepted, conditionText, acceptedAt), null);
  const unresolved = await processCustomerMessageWithExtractor(accepted.customer.lead, conditionText, {
    referenceDate: '2026-10-07', extractor: () => ({}),
  });
  const pendingReview = acceptCustomerResult(accepted, unresolved, acceptedAt);
  assert.deepEqual(pendingReview.quotes[0], originalQuote);
  assert.equal(pendingReview.coordinationSummary!.status, 'REVIEW_REQUIRED');
  assert.equal(pendingReview.customer.lead.status, 'HUMAN_HANDOFF');
});

test('outdated quote tokens and incompatible scope cannot be accepted', () => {
  const state = sampleOwnerState();
  const sent = applyOwnerAction(state, approve(state), now);
  assert.throws(() => handleQuoteReply(sent, 'כן', acceptedAt, { quoteId: 'superseded-id', quoteVersion: 1 }), /השתנתה/);
  assert.throws(() => handleQuoteReply(sent, 'כן', acceptedAt, { quoteId: sent.currentQuoteId!, quoteVersion: 0 }), /השתנתה/);
  const changed = structuredClone(sent);
  changed.customer.lead.moveDetails.requestedDate = '2026-11-08';
  const refused = handleQuoteReply(changed, 'כן', acceptedAt)!;
  assert.equal(refused.quotes[0].status, 'INVALIDATED');
  assert.equal(refused.quotes[0].acceptance, null);
  const unapproved = structuredClone(sent);
  unapproved.reviews = [];
  const refusedUnapproved = handleQuoteReply(unapproved, 'כן', acceptedAt)!;
  assert.equal(refusedUnapproved.quotes[0].status, 'INVALIDATED');
  assert.equal(refusedUnapproved.quotes[0].acceptance, null);
});

test('natural approval phrases keep quote identity and version protection', () => {
  const state = sampleOwnerState();
  const sent = applyOwnerAction(state, approve(state), now);
  for (const reply of ['אני מאשר', 'מאשר את ההצעה', 'אני מאשרת את ההצעה']) {
    assert.throws(() => handleQuoteReply(sent, reply, acceptedAt, { quoteId: 'old-quote', quoteVersion: 1 }), /השתנתה/);
    assert.throws(() => handleQuoteReply(sent, reply, acceptedAt, { quoteId: sent.currentQuoteId!, quoteVersion: 2 }), /השתנתה/);
    assert.equal(sent.quotes[0].acceptance, null);
  }
});

test('generic response for a stopped conversation promises only temporary demo storage', () => {
  const state = sampleOwnerState();
  state.customer.lead.status = 'HUMAN_HANDOFF';
  const response = buildConversationResponse(state.customer.lead, { ...state.customer.requirements, nextQuestion: null });
  assert.match(response.responseText, /בשיחת ההדגמה הזמנית בלבד/);
  assert.match(response.responseText, /מחוץ להדגמה/);
  assert.doesNotMatch(response.responseText, /הצוות ימשיך|נציג יבדוק|ימשיך איתך|יחזור אליך/);
});

test('new session clears quote, acceptance, owner review and coordination state', () => {
  const fresh = freshOwnerState();
  assert.deepEqual(fresh.quotes, []);
  assert.deepEqual(fresh.reviews, []);
  assert.equal(fresh.currentQuoteId, null);
  assert.equal(fresh.activeQuoteQuestionId, null);
  assert.equal(fresh.coordinationSummary, null);
  assert.equal(fresh.customer.quote, undefined);
});


function relativeDateOutput(action: 'set' | 'correct'): AIExtraction {
  const keep = () => ({ action: 'keep' as const });
  const location = () => ({ city: keep(), address: keep(), floor: keep(), elevator: keep() });
  return { items: [], pickup: location(), dropoff: location(), requestedDate: { action, value: 'מחר' },
    requestedTime: keep(), specialAccessNotes: keep(), intents: [] };
}

test('an explicit relative-date correction invalidates a sent quote and requires a fresh owner approval', async () => {
  const state = sampleOwnerState();
  const sent = applyOwnerAction(state, approve(state), now);
  const before = structuredClone(sent);
  let providerCalls = 0;
  const result = await processCustomerMessageWithExtractor(sent.customer.lead, 'בעצם תאריך ההובלה השתנה למחר', {
    lastQuestion: sent.customer.nextQuestion!, referenceDate: '2026-10-23',
    extractor: createAIExtractor({ request: async () => {
      providerCalls++;
      return { status: 'completed', output: [], output_parsed: relativeDateOutput('correct') };
    } }),
  });
  const changed = acceptCustomerResult(sent, result, acceptedAt);
  assert.equal(providerCalls, 1);
  assert.deepEqual(sent, before, 'Extraction and workflow preserve the original approved state');
  assert.equal(changed.customer.lead.moveDetails.requestedDate, '2026-10-24');
  assert.deepEqual(changed.customer.lead.moveDetails, { ...before.customer.lead.moveDetails, requestedDate: '2026-10-24' });
  assert.equal(changed.quotes[0].status, 'INVALIDATED');
  assert.equal(changed.customer.quote?.status, 'INVALIDATED');
  assert.equal(changed.quotes[0].scope.requestedDate, before.customer.lead.moveDetails.requestedDate);
  assert.equal(changed.quotes[0].approvedAmount, before.quotes[0].approvedAmount);
  assert.equal(changed.quotes[0].acceptance, null);
  assert.equal(changed.activeQuoteQuestionId, null);
  assert.equal(changed.coordinationSummary, null);
  assert.equal(changed.pricingStale, true);
  assert.deepEqual(changed.pricingEvaluation, before.pricingEvaluation, 'Keep the prior pricing evidence as history');
  assert.deepEqual(changed.reviews, before.reviews, 'Preserve the prior decision without applying it to a changed scope');
  assert.equal(changed.customer.lead.status, 'READY_FOR_PRICING');
  assert.equal(ownerSnapshot(changed).actions.approve, false);
  assert.equal(ownerSnapshot(changed).actions.adjust, false);
  assert.equal(ownerSnapshot(changed).actions.recalculate, true);
  assert.match(changed.customer.responseText, /24\/10\/2026/u);
  assert.match(changed.customer.responseText, /דורשת אישור מחדש/u);
  assert.equal(handleQuoteReply(changed, 'כן', acceptedAt), null, 'An old affirmative cannot accept the invalidated quote');
  assert.throws(() => applyOwnerAction(changed, approve(sent), acceptedAt));
  const repriced = generatePricing(changed, acceptedAt);
  assert.equal(repriced.pricingEvaluation!.humanApprovalRequired, true);
  assert.equal(repriced.pricingEvaluation!.inputSnapshot.moveDetails.requestedDate, '2026-10-24');
  assert.equal(repriced.reviews.length, before.reviews.length, 'Recalculation does not approve the revised scope');
  assert.equal(repriced.quotes.length, 1);
  const resent = applyOwnerAction(repriced, approve(repriced), acceptedAt);
  assert.equal(resent.quotes.length, 2);
  assert.equal(resent.quotes[1].status, 'SENT');
  assert.equal(resent.quotes[1].scope.requestedDate, '2026-10-24');
  assert.equal(resent.reviews.length, before.reviews.length + 1);
  assert.notEqual(resent.quotes[1].ownerReviewId, before.quotes[0].ownerReviewId);
});

test('an unauthorized relative-date overwrite rejects and preserves the sent quote and owner approval', async () => {
  const state = sampleOwnerState();
  const sent = applyOwnerAction(state, approve(state), now);
  const before = structuredClone(sent);
  let providerCalls = 0;
  await assert.rejects(processCustomerMessageWithExtractor(sent.customer.lead, 'מחר', {
    lastQuestion: sent.customer.nextQuestion!, referenceDate: '2026-10-23',
    extractor: createAIExtractor({ request: async () => {
      providerCalls++;
      return { status: 'completed', output: [], output_parsed: relativeDateOutput('set') };
    } }),
  }), (error: unknown) => error instanceof AIExtractionError && error.code === 'INVALID_EXTRACTION');
  assert.equal(providerCalls, 1);
  assert.deepEqual(sent, before);
  assert.equal(sent.quotes[0].status, 'SENT');
  assert.equal(sent.customer.quote?.status, 'SENT');
  assert.equal(sent.activeQuoteQuestionId, before.currentQuoteId);
  assert.equal(sent.pricingStale, false);
  assert.equal(handleQuoteReply(sent, 'כן', acceptedAt)?.customer.lead.status, 'WON', 'The unchanged approved quote remains acceptable');
});
