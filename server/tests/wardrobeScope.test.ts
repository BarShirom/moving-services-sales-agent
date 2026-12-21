import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLead } from '../src/domain/createLead.js';
import type { Lead } from '../src/domain/lead.js';
import type { NextQuestion } from '../src/domain/requirements/types.js';
import { freshOwnerState, acceptCustomerResult, ownerSnapshot } from '../src/demo/ownerWorkflow.js';
import { processCustomerMessageWithExtractor } from '../src/domain/conversation/processCustomerMessage.js';
import { convertAIExtraction } from '../src/integrations/openai/convertExtraction.js';

// Saved B proposals, including the wrong item attached to the last intent.
// Same exact fields as the closed journal. No request identifiers or credentials.
const keep = { action: 'keep' };
const location = { city: keep, address: keep, floor: keep, elevator: keep };
const unchanged = { requestedDate: keep, requestedTime: keep, specialAccessNotes: keep };
const wardrobe = {
  type: 'wardrobe', quantity: keep, sizeCategory: keep, photoStatus: keep, dimensionsAvailable: keep,
  dimensions: { width: keep, height: keep, depth: keep }, requiresDisassembly: keep, requiresAssembly: keep,
};
const recorded = [
  ['צריך להעביר ארון ארבע דלתות מבת ים לרמת גן, אולי גם שולחן אוכל תלוי אם אצליח למכור אותו השבוע. אתם יודעים גם לפרק ולהרכיב?', {
    ...unchanged,
    intents: [
      { kind: 'add', item: 'wardrobe', evidence: 'צריך להעביר ארון ארבע דלתות' },
      { kind: 'service', item: null, evidence: 'אתם יודעים גם לפרק ולהרכיב?' },
    ],
    items: [wardrobe],
    pickup: { ...location, city: { action: 'set', value: 'בת ים' } },
    dropoff: { ...location, city: { action: 'set', value: 'רמת גן' } },
  }],
  ['את המספר בית באיסוף אני אשלח יותר מאוחר, זה ברחוב הדקל קומה רביעית עם מעלית. אפשר שמישהו ידבר איתי לגבי ההרכבה?', {
    ...unchanged,
    intents: [
      { kind: 'callback', item: null, evidence: 'מישהו ידבר איתי לגבי ההרכבה' },
      { kind: 'service', item: null, evidence: 'לגבי ההרכבה' },
    ],
    items: [],
    pickup: {
      city: keep, address: { action: 'set', value: 'הדקל' },
      floor: { action: 'set', value: 4 }, elevator: { action: 'set', value: true },
    },
    dropoff: location,
  }],
  ['ביררתי זה הדקל 14 והשולחן בסוף נשאר פה', {
    ...unchanged,
    intents: [{ kind: 'correct', item: 'wardrobe', evidence: 'השולחן בסוף נשאר פה' }],
    items: [wardrobe],
    pickup: { ...location, address: { action: 'correct', value: 'הדקל 14' } },
    dropoff: location,
  }],
] as const;

test('recorded B preserves the confirmed wardrobe and isolates the dining table and pickup number', async () => {
  let state = freshOwnerState();
  const snapshots = [];
  for (const [text, proposal] of recorded) {
    const { lead, nextQuestion } = state.customer;
    const result = await processCustomerMessageWithExtractor(lead, text, {
      referenceDate: '2026-12-17', lastQuestion: nextQuestion ?? undefined,
      extractor: input => convertAIExtraction(proposal, input.lead, { text: input.text, referenceDate: input.referenceDate }),
    });
    state = acceptCustomerResult(state, result, new Date('2026-12-17T10:00:00Z'));
    const owner = ownerSnapshot(state);
    assert.deepEqual(owner.customer, state.customer);
    snapshots.push(owner);
  }
  for (const [index, owner] of snapshots.entries()) {
    const { lead, nextQuestion, responseText, requirements } = owner.customer;
    assert.deepEqual(lead.moveDetails.items.map(i => [i.type, i.quantity ?? 1, i.characteristics?.doorCount]),
      [['wardrobe', 1, 4]], 'confirmed items at B' + (index + 1));
    assert.deepEqual(lead.conversation?.possibleItems, index < 2 ? ['table'] : []);
    assert.deepEqual(lead.conversation?.possibleCharacteristics?.table?.notes, index < 2 ? ['אוכל'] : undefined);
    assert.equal(lead.moveDetails.items[0].requiresDisassembly, null);
    assert.equal(lead.moveDetails.items[0].requiresAssembly, null);
    assert.deepEqual(lead.conversation?.serviceTopics, ['פירוק', 'הרכבה']);
    assert.equal(lead.conversation?.serviceAsked, true);
    assert.equal(lead.moveDetails.pickup.city, 'בת ים');
    assert.equal(lead.moveDetails.dropoff.city, 'רמת גן');
    assert.ok(nextQuestion?.text && responseText.includes(nextQuestion.text));
    assert.equal(lead.messages.at(-1)?.text, responseText);
    assert.equal(owner.pricingEvaluation, null);
    assert.equal(owner.actions.approve, false);
    assert.equal(owner.actions.adjust, false);
    assert.equal(owner.currentQuote, null);
    assert.equal(owner.coordinationSummary, null);
    assert.ok(requirements.missingRequired.some(r => r.id === 'item.support'));
    assert.equal(requirements.missingRequired.some(r => r.id === 'item.inclusion'), index < 2);
    assert.match(nextQuestion.requirements[0].id, index ? /^dropoff\./ : /^pickup\./);
    if (!index) continue;
    assert.deepEqual(lead.moveDetails.pickup, { city: 'בת ים', address: index === 1 ? 'הדקל' : 'הדקל 14', floor: 4, elevator: true });
    assert.equal(lead.conversation?.callbackRequested, true);
    assert.deepEqual(lead.conversation?.callbackTopics, ['הרכבה']);
    assert.deepEqual(lead.conversation?.deferred, index === 1 ? [{ id: 'pickup.houseNumber' }] : []);
    assert.deepEqual(lead.conversation?.deferredItems, []);
    assert.doesNotMatch(nextQuestion.text, /האיסוף|הבית באיסוף/u);
    if (index === 1) assert.match(responseText, /אין הבטחה לשיחה/u);
    else {
      assert.match(responseText, /שולחן.*לא ברשימ|לא.*שולחן/u);
      assert.deepEqual(nextQuestion.requirements, [{ id: 'dropoff.floor' }]);
    }
  }
});

// Synthetic contrasts deliberately exercise the local rules without model hints.
for (const [text, confirmed, tentative] of [
  ['את הארון בטוח לוקחים, את השולחן אולי', ['wardrobe'], ['table']],
  ['את השולחן אולי, את הארון בטוח לוקחים', ['wardrobe'], ['table']],
  ['את הארון בטוח לוקחים ואת השולחן אולי', ['wardrobe'], ['table']],
  ['את השולחן אולי ואת הארון בטוח לוקחים', ['wardrobe'], ['table']],
  ['אולי את הארון, השולחן בטוח עובר', ['table'], ['wardrobe']],
  ['אולי ניקח גם את הארון וגם את השולחן', [], ['wardrobe', 'table']],
  ['אולי נוסיף שידה וספה וכיסא', [], ['dresser', 'sofa', 'chair']],
  ['המיטה עוברת ואולי גם שולחן אוכל תלוי אם יימכר', ['bed'], ['table']],
  ['השולחן לא עובר. הספה כן עוברת. אולי גם שידה', ['sofa'], ['dresser']],
  ['הארון עובר, אולי נוסיף מזנון תלוי אם יימכר', ['wardrobe'], []],
  ['כיסא אולי והארון כן עובר', ['wardrobe'], ['chair']],
] as const) {
  test('independent subject and list decisions — ' + text, async () => {
    const result = await processCustomerMessageWithExtractor(createLead(), text, { extractor: () => ({}) });
    assert.deepEqual(result.lead.moveDetails.items.map(item => item.type), confirmed);
    assert.deepEqual(result.lead.conversation?.possibleItems ?? [], tentative);
    assert.ok(result.nextQuestion);
    assert.equal(result.requirements.readyForPricing, false);
  });
}

test('uncertainty about work is not uncertainty about moving the object', async () => {
  const result = await processCustomerMessageWithExtractor(createLead(), 'הארון עובר. אולי תצטרכו לפרק אותו', {
    extractor: () => ({ moveDetails: { items: [{ type: 'wardrobe', requiresDisassembly: true }] } }),
  });
  assert.deepEqual(result.lead.moveDetails.items.map(i => [i.type, i.requiresDisassembly]), [['wardrobe', null]]);
  assert.deepEqual(result.lead.conversation?.possibleItems, []);
  assert.deepEqual(result.lead.conversation?.serviceTopics, ['פירוק']);
  assert.match(result.responseText, /פירוק.*לבדוק/u);
});

test('a mislabeled correction cannot change a different confirmed item', async () => {
  const initial = await processCustomerMessageWithExtractor(createLead(), 'ארון ארבע דלתות ואולי גם שולחן', {
    extractor: () => ({ moveDetails: { items: [{ type: 'wardrobe', quantity: 1 }] } }),
  });
  const decision = 'השולחן בסוף נשאר בבית';
  const result = await processCustomerMessageWithExtractor(initial.lead, decision, {
    lastQuestion: initial.nextQuestion!, extractor: () => ({
      intents: [{ kind: 'correct', item: 'wardrobe', evidence: decision }],
      moveDetails: { items: [{ type: 'wardrobe', quantity: 5 }] },
    }),
  });
  assert.deepEqual(result.lead.moveDetails.items, initial.lead.moveDetails.items);
  assert.ok(!result.lead.conversation?.possibleItems.length);
});

const send = (lead: Lead, text: string, lastQuestion?: NextQuestion) =>
  processCustomerMessageWithExtractor(lead, text, { lastQuestion, extractor: () => ({}) });

test('a confirmed manual item remains subject to cost review and a separate removal confirmation', async () => {
  const start = await send(createLead(), 'אולי גם שולחן אוכל');
  const included = await send(start.lead, 'השולחן כן עובר', start.nextQuestion!);
  assert.deepEqual(included.lead.moveDetails.items.map(i => [i.type, i.description]), [['table', 'אוכל']]);
  assert.ok(included.requirements.missingRequired.some(r => r.id === 'item.support'));
  const negative = await send(included.lead, 'אל תסירו את השולחן', included.nextQuestion!);
  assert.deepEqual(negative.lead.moveDetails.items, included.lead.moveDetails.items);
  assert.ok(!negative.lead.conversation?.pendingChange);
  const remove = await send(negative.lead, 'תסירו את השולחן', negative.nextQuestion!);
  assert.equal(remove.lead.conversation?.pendingChange?.kind, 'remove');
  assert.deepEqual(remove.lead.moveDetails.items, included.lead.moveDetails.items);
  const declined = await send(remove.lead, 'לא', remove.nextQuestion!);
  assert.deepEqual(declined.lead.moveDetails.items, included.lead.moveDetails.items);
});

test('two similar units require a unique target and then a separate confirmation', async () => {
  const start = await send(createLead(), 'שני ארונות אחד לבן ואחד חום');
  assert.equal(start.lead.moveDetails.items.length, 2);
  const unclear = await send(start.lead, 'תוציאו את הארון', start.nextQuestion!);
  assert.deepEqual(unclear.lead.moveDetails.items, start.lead.moveDetails.items);
  assert.equal(unclear.lead.conversation?.pendingChange?.kind, 'clarify');
  assert.match(unclear.nextQuestion!.text, /הלבן.*החום/u);
  const selected = await send(unclear.lead, 'החום', unclear.nextQuestion!);
  assert.deepEqual(selected.lead.moveDetails.items, start.lead.moveDetails.items);
  assert.equal(selected.lead.conversation?.pendingChange?.kind, 'remove');
  const confirmed = await send(selected.lead, 'כן', selected.nextQuestion!);
  assert.deepEqual(confirmed.lead.moveDetails.items, [start.lead.moveDetails.items[0]]);
});

for (const message of [
  'תוציאו את הארון הלבן, הארון החום כן עובר',
  'הארון החום כן עובר. תוציאו את הארון הלבן',
  'הארון הלבן בסוף נשאר פה, הארון החום כן עובר',
]) {
  test('explicit contrasting descriptions still need a fresh confirmation — ' + message, async () => {
    const start = await send(createLead(), 'שני ארונות אחד לבן ואחד חום');
    const requested = await send(start.lead, message, start.nextQuestion!);
    assert.deepEqual(requested.lead.moveDetails.items, start.lead.moveDetails.items);
    assert.match(requested.nextQuestion!.text, /להסיר את הארון הלבן/u);
    const confirmed = await send(requested.lead, 'כן', requested.nextQuestion!);
    assert.deepEqual(confirmed.lead.moveDetails.items, [start.lead.moveDetails.items[1]]);
  });
}
