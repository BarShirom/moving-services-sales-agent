import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OwnerDemoState } from '../src/demo/ownerTypes.js';
import { acceptCustomerResult, applyOwnerAction, freshOwnerState, generatePricing, handleQuoteReply,
  ownerSnapshot, sampleOwnerState } from '../src/demo/ownerWorkflow.js';
import { processCustomerMessageWithExtractor } from '../src/domain/conversation/processCustomerMessage.js';
import type { ExtractionResult } from '../src/domain/extraction/types.js';
import { createMoveItem } from '../src/domain/createMoveItem.js';

// Synthetic development turns. Keep historical measurement records out of the suite.
async function turn(state: OwnerDemoState, text: string, facts: ExtractionResult = {}) {
  const { lead, nextQuestion } = state.customer;
  const result = await processCustomerMessageWithExtractor(lead, text, {
    lastQuestion: nextQuestion ?? undefined, extractor: () => structuredClone(facts),
  });
  const next = acceptCustomerResult(state, result);
  assert.equal(next.customer.lead.messages.at(-1)?.text, next.customer.responseText);
  return next;
}
function approve(state: OwnerDemoState) {
  return applyOwnerAction(state, { action: 'APPROVE', leadId: state.customer.lead.id, revision: state.revision,
    pricingEvaluationId: state.pricingEvaluation!.id, reviewedPhotoItemIndices: ownerSnapshot(state).pendingPhotoItemIndices });
}

test('acknowledgement combines the verified correction and addition, and asks before the removal', async () => {
  const initial = await turn(freshOwnerState(), 'מאשדוד, קומה 8. מיטת ילדים ושידה אחת', {
    moveDetails: { pickup: { city: 'אשדוד', floor: 8 }, items: [{ type: 'bed' }, { type: 'dresser' }] },
  });
  const revised = await turn(initial, 'תיקון, האיסוף בקומה 4. יש גם 12 קרטונים, את השידה תשאירו בבית.', {
    moveDetails: { pickup: { floor: 4 }, items: [{ type: 'box', quantity: 12 }, { type: 'dresser', quantity: 9 }] },
  });
  assert.match(revised.customer.responseText, /קומת האיסוף.*4.*הוספתי 12 ארגזים.*להסיר את השידה.*\?/u);
  assert.doesNotMatch(revised.customer.responseText, /הסרתי|9|ילדים/u);
  assert.equal(revised.customer.lead.moveDetails.items[1].quantity, 1);
  const done = await turn(revised, 'כן, נכון!');
  assert.deepEqual(done.customer.lead.moveDetails.items.map(i => i.type), ['bed', 'box']);
  assert.match(done.customer.responseText, /הסרתי.*השידה/u);
  assert.doesNotMatch(done.customer.responseText, /עדכנתי|הוספתי/u);
  const repeated = await turn(done, 'אכן 12 ארגזים', { moveDetails: { items: [{ type: 'box', quantity: 12 }] } });
  assert.doesNotMatch(repeated.customer.responseText, /הוספתי|עדכנתי/u);
});

test('a rejected patch for indistinguishable items never becomes an acknowledgement', async () => {
  const state = freshOwnerState();
  state.customer.lead.moveDetails.items = [createMoveItem('dresser'), createMoveItem('dresser')];
  const after = await turn(state, 'טעיתי בכמות השידות', { moveDetails: { items: [{ type: 'dresser', quantity: 7 }] } });
  assert.equal(after.customer.unappliedItems.length, 1);
  assert.deepEqual(after.customer.lead.moveDetails.items, state.customer.lead.moveDetails.items);
  assert.doesNotMatch(after.customer.responseText, /עדכנתי|הוספתי|7/u);
});

test('a deferred photo stays with the same object after confirmed removal of an earlier row', async () => {
  const state = freshOwnerState();
  state.customer.lead.moveDetails.items = [createMoveItem('dresser'), createMoveItem('refrigerator')];
  const wait = await turn(state, 'תמונה של המקרר אשלח אחר כך');
  assert.deepEqual(wait.customer.lead.conversation?.deferred, [{ id: 'item.photo', itemIndex: 1 }]);
  const remove = await turn(wait, 'תוציאו את השידה');
  const confirmed = await turn(remove, 'כן');
  assert.deepEqual(confirmed.customer.lead.conversation?.deferred, [{ id: 'item.photo', itemIndex: 0 }]);
  assert.equal(confirmed.customer.lead.moveDetails.items[0].type, 'refrigerator');
});

for (const [text, topics] of [
  ['האם אפשר לקבל אריזה ופריקת ארגזים?', ['אריזה', 'פריקת ארגזים']],
  ['אתם מנתקים ומחברים את מכונת הכביסה?', ['ניתוק', 'חיבור']],
  ['אתם מספקים פירוק והרכבה של מיטה?', ['פירוק', 'הרכבה']],
  ['האם יש לכם מנוף?', ['מנוף']],
  ['אפשר גם קידוח והתקנה?', ['התקנה', 'קידוח']],
] as const) {
  test('specific service inquiry remains unpriced in both views – ' + text, async () => {
    const result = await turn(freshOwnerState(), text);
    assert.deepEqual(result.customer.lead.conversation?.serviceTopics, topics);
    assert.deepEqual(result.customer.lead.moveDetails.items, []);
    for (const topic of topics) assert.ok(result.customer.responseText.includes(topic));
    assert.match(result.customer.responseText, /בעל העסק/u);
    assert.doesNotMatch(result.customer.responseText, /₪|כלול|קבענו|נבצע|נשלח|זמין/u);
    assert.equal(ownerSnapshot(result).actions.approve, false);
    assert.equal(result.pricingEvaluation, null);
  });
}

test('service questions cannot turn into billable work on a separately affirmed item', async () => {
  const result = await turn(freshOwnerState(), 'תעבירו מיטה זוגית. אפשר גם פירוק והרכבה של המיטה?', {
    moveDetails: { items: [{ type: 'bed', requiresAssembly: true, requiresDisassembly: true }] },
  });
  const [bed] = result.customer.lead.moveDetails.items;
  assert.equal(bed.characteristics?.bedType, 'DOUBLE');
  assert.equal(bed.requiresAssembly, null);
  assert.equal(bed.requiresDisassembly, null);
  assert.deepEqual(result.customer.lead.conversation?.serviceTopics, ['פירוק', 'הרכבה']);
  const updated = await turn(result, 'צריך לפרק את המיטה. אתם מציעים גם הרכבה?', {
    moveDetails: { items: [{ type: 'bed', requiresAssembly: true, requiresDisassembly: true }] },
  });
  assert.equal(updated.customer.lead.moveDetails.items[0].requiresAssembly, null);
  assert.equal(updated.customer.lead.moveDetails.items[0].requiresDisassembly, true);
  const declined = await turn(updated, 'המיטה לא צריכה פירוק', {
    moveDetails: { items: [{ type: 'bed', requiresDisassembly: false, quantity: 5 }] },
  });
  assert.equal(declined.customer.lead.moveDetails.items[0].requiresDisassembly, false);
  assert.match(declined.customer.responseText, /עדכנתי שאין צורך בפירוק המיטה/u);
  assert.equal(declined.customer.lead.moveDetails.items[0].quantity, null);
  assert.equal(declined.customer.lead.conversation?.pendingChange, undefined);
});

test('one inclusion question per candidate, no immediate repeat after a deferral', async () => {
  const first = await turn(freshOwnerState(), 'אולי ניקח מיטה, אולי גם שידה');
  assert.equal(first.customer.responseText.match(/המיטה/gu)?.length, 1);
  assert.match(first.customer.nextQuestion!.text, /המיטה/u);
  const wait = await turn(first, 'אברר בערב');
  assert.match(wait.customer.nextQuestion!.text, /השידה/u);
  const done = await turn(wait, 'לא');
  assert.deepEqual(done.customer.lead.conversation?.possibleItems, ['bed']);
  assert.equal(done.customer.nextQuestion, null);
  assert.equal(done.customer.requirements.readyForPricing, false);
  const resume = await turn(done, 'נמשיך');
  assert.match(resume.customer.nextQuestion!.text, /המיטה/u);
});

test('complete measurements are not requested again as a photo alternative', async () => {
  const sample = sampleOwnerState();
  const state = freshOwnerState();
  state.customer.lead.moveDetails = structuredClone(sample.customer.lead.moveDetails);
  state.customer.lead.moveDetails.items[0].photoStatus = 'REQUIRED';
  const result = await turn(state, 'זה הכול');
  assert.equal(result.customer.nextQuestion?.requirements[0]?.id, 'item.photo');
  assert.doesNotMatch(result.customer.responseText, /מידות/u);
});

test('follow-up callback refers to a unique prior topic, and can be withdrawn independently', async () => {
  const inquiry = await turn(freshOwnerState(), 'אתם גם אורזים?');
  const call = await turn(inquiry, 'תתקשרו אליי לגבי זה בבקשה');
  assert.deepEqual(call.customer.lead.conversation?.callbackTopics, ['אריזה']);
  assert.match(call.customer.responseText, /לחזרה.*אריזה.*לא נשלחה/u);
  const withdrawal = await turn(call, 'אל תתקשרו אליי');
  assert.equal(withdrawal.customer.lead.conversation?.callbackRequested, undefined);
  assert.equal(withdrawal.customer.lead.conversation?.callbackTopics, undefined);
  assert.deepEqual(withdrawal.customer.lead.conversation?.serviceTopics, ['אריזה']);
  const other = await turn(inquiry, 'אפשר להזמין מנוף?');
  const ambiguous = await turn(other, 'תתקשרו אלי לגבי זה');
  assert.equal(ambiguous.customer.lead.conversation?.callbackTopics, undefined);
  assert.deepEqual(ambiguous.customer.lead.conversation?.serviceTopics, ['אריזה', 'מנוף']);
});

test('reconsidering a priced item freezes decisions and a negative answer still needs removal confirmation', async () => {
  const original = sampleOwnerState();
  const unsure = await turn(original, 'אולי בכל זאת לא נעביר את המקרר');
  assert.deepEqual(unsure.customer.lead.conversation?.possibleItems, ['refrigerator']);
  assert.deepEqual(unsure.customer.lead.moveDetails, original.customer.lead.moveDetails);
  assert.equal(unsure.customer.requirements.readyForPricing, false);
  const actions = ownerSnapshot(unsure).actions;
  assert.equal(actions.approve || actions.adjust || actions.recalculate, false);
  assert.throws(() => generatePricing(unsure));
  assert.throws(() => approve(unsure));
  const pending = await turn(unsure, 'לא');
  assert.equal(pending.customer.lead.conversation?.pendingChange?.kind, 'remove');
  assert.deepEqual(pending.customer.lead.moveDetails, original.customer.lead.moveDetails);
  assert.throws(() => approve(pending));
  const changed = await turn(pending, 'נכון');
  assert.deepEqual(changed.customer.lead.moveDetails.items.map(i => i.type), ['box']);
  assert.equal(changed.pricingStale, true);
  assert.throws(() => approve(changed));
});

test('a characteristic correction invalidates an offer and retains an accepted price for manual review', async () => {
  const sent = approve(sampleOwnerState());
  const won = handleQuoteReply(sent, 'כן')!;
  for (const state of [sent, won]) {
    const text = 'טעיתי, המקרר עם שלוש דלתות';
    assert.equal(handleQuoteReply(state, text), null);
    const change = await turn(state, text);
    assert.equal(change.customer.lead.moveDetails.items[0].characteristics?.doorCount, 3);
    assert.match(change.customer.responseText, /3 דלתות/u);
    assert.equal(change.pricingStale, true);
    assert.equal(change.activeQuoteQuestionId, null);
    assert.equal(ownerSnapshot(change).actions.approve, false);
    assert.deepEqual(change.pricingHistory, sent.pricingHistory);
    assert.deepEqual(change.reviews, sent.reviews);
    assert.deepEqual(change.quotes[0].acceptance, state.quotes[0].acceptance);
    assert.deepEqual(change.quotes[0].scope, state.quotes[0].scope);
    if (state === sent) assert.equal(change.quotes[0].status, 'INVALIDATED');
    else assert.deepEqual(change.coordinationSummary, { ...won.coordinationSummary, status: 'REVIEW_REQUIRED' });
  }
});
