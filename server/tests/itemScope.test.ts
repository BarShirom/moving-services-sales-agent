import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OwnerDemoState } from '../src/demo/ownerTypes.js';
import { acceptCustomerResult, applyOwnerAction, freshOwnerState, generatePricing, handleQuoteReply,
  ownerSnapshot, sampleOwnerState } from '../src/demo/ownerWorkflow.js';
import { processCustomerMessageWithExtractor } from '../src/domain/conversation/processCustomerMessage.js';
import type { ExtractionResult } from '../src/domain/extraction/types.js';
import { buildExtractionContext } from '../src/integrations/openai/context.js';

// Independently worded development cases. A null fixture forbids extraction.
async function turn(state: OwnerDemoState, text: string, facts: ExtractionResult | null = {}) {
  const { lead, nextQuestion } = state.customer;
  assert.equal(handleQuoteReply(state, text), null);
  const result = await processCustomerMessageWithExtractor(lead, text, {
    lastQuestion: nextQuestion ?? undefined,
    extractor: () => { assert.ok(facts, 'expected a fully contextual answer'); return structuredClone(facts); },
  });
  return acceptCustomerResult(state, result);
}

const items = (state: OwnerDemoState) => state.customer.lead.moveDetails.items;
const scope = (state: OwnerDemoState) => state.customer.lead.conversation?.removalScope;
const question = (state: OwnerDemoState) => state.customer.nextQuestion!;
async function inventory() {
  const state = await turn(freshOwnerState(), 'נעביר שתי שידות, אחת שחורה ואחת כחולה, וגם מכונת כביסה', {
    moveDetails: { items: [{ type: 'dresser', quantity: 2 }, { type: 'washing_machine' }] },
  });
  assert.deepEqual(items(state).map(i => [i.type, i.characteristics?.color]), [
    ['dresser', 'שחורה'], ['dresser', 'כחולה'], ['washing_machine', undefined],
  ]);
  assert.match(state.customer.responseText, /השידה השחורה.*השידה הכחולה.*מכונת הכביסה/u);
  return state;
}
async function pending() {
  const original = await inventory();
  const open = await turn(original, 'תוציאו בבקשה את השידה מהרשימה', {
    moveDetails: { items: [{ type: 'dresser', quantity: 1, requiresAssembly: true }] },
    intents: [{ kind: 'remove', item: 'dresser', evidence: 'תוציאו בבקשה את השידה' }],
  });
  assert.deepEqual(items(open), items(original));
  assert.equal(open.customer.lead.conversation?.pendingChange?.kind, 'clarify');
  assert.deepEqual(scope(open)?.targets, []);
  assert.equal(question(open).text, 'איזו שידה להוריד, את השחורה או את הכחולה?');
  assert.ok(question(open).confirmationId);
  return open;
}

test('color, ordinal and retained neighbours select only the intended unit, then require a separate yes', async () => {
  const open = await pending();
  for (const [text, index] of [
    ['את השחורה', 0], ['רק את הכחולה', 1], ['השנייה', 1], ['השניה', 1], ['הראשונה!', 0],
    ['השחורה בלבד, הכחולה והמכונה נשארות ברשימה', 0], ['את הכחולה, השחורה כן עוברת', 1],
  ] as const) {
    const selected = await turn(open, text, null);
    assert.deepEqual(items(selected), items(open));
    assert.deepEqual(scope(selected)?.targets, [{ index, units: 1 }]);
    assert.notEqual(question(selected).confirmationId, question(open).confirmationId);
    assert.ok(question(selected).text.includes(items(open)[index].description!));
    assert.equal(ownerSnapshot(selected).actions.approve, false);
    assert.throws(() => generatePricing(selected));
    const done = await turn(selected, 'כן', null);
    assert.deepEqual(items(done), [items(open)[1 - index], items(open)[2]]);
    assert.match(done.customer.responseText, /הסרתי מהרשימה את השידה/u);
    assert.equal(scope(done), undefined);
    assert.equal(done.customer.lead.messages.length, 8);
    assert.deepEqual(done.quotes, []);
  }
});

test('an immediate qualified instruction and an explicit request for both are separate scopes', async () => {
  const original = await inventory();
  const single = await turn(original, 'תורידו את השידה הכחולה');
  assert.deepEqual(scope(single)?.targets, [{ index: 1, units: 1 }]);
  const open = await pending();
  for (const both of [await turn(open, 'את שתיהן', null), await turn(original, 'תסירו את כל השידות')]) {
    assert.equal(scope(both)?.targets.length, 2);
    assert.match(question(both).text, /השידה השחורה ואת השידה הכחולה/u);
    assert.deepEqual(items(both), items(original));
    assert.deepEqual(items(await turn(both, 'כן', null)), [items(original)[2]]);
    for (const keep of ['לא', 'בעצם תשאיר את שתיהן', 'אל תורידו את שתיהן']) {
      const unchanged = await turn(both, keep, null);
      assert.deepEqual(items(unchanged), items(original));
      assert.equal(unchanged.customer.lead.conversation?.pendingChange, undefined);
      assert.match(unchanged.customer.responseText, /השארתי/u);
    }
  }
});

test('contradictions, unknown attributes and ambiguous answers cannot authorize removal', async () => {
  const open = await pending();
  for (const text of ['כן', 'כן אבל לא בטוח', 'אולי הכחולה', 'את האדומה', 'הכחולה או השחורה',
    'הראשונה הכחולה', 'השחורה, השחורה כן עוברת', 'את שתיהן?', 'השנייה, אם נספיק']) {
    const unclear = await turn(open, text);
    assert.deepEqual(items(unclear), items(open));
    assert.deepEqual(scope(unclear)?.targets, [], text);
    assert.deepEqual(items(await turn(unclear, 'כן')), items(open), text);
  }
  const chosen = await turn(open, 'השנייה', null);
  const removed = await turn(chosen, 'כן', null);
  const wrong = await turn(removed, 'תוציאו את השידה הכחולה');
  assert.deepEqual(scope(wrong)?.targets, []);
  assert.deepEqual(items(await turn(wrong, 'כן', null)), items(removed));
});

test('variant questions understand the attributes actually displayed, across categories', async () => {
  for (const [text, remove, answer, index] of [
    ['מקרר קטן ומקרר גדול', 'בלי המקרר', 'את הגדול', 1],
    ['ארון שלוש דלתות וארון ארבע דלתות', 'להסיר את הארון', 'עם 3 דלתות', 0],
    ['מיטת יחיד ומיטה זוגית', 'תוציאו את המיטה', 'את מיטת היחיד', 0],
    ['מיטת יחיד ומיטה זוגית', 'בלי המיטה', 'הזוגית', 1],
  ] as const) {
    const original = await turn(freshOwnerState(), text);
    assert.equal(items(original).length, 2, text);
    const unclear = await turn(original, remove);
    assert.deepEqual(scope(unclear)?.targets, [], text);
    const chosen = await turn(unclear, answer, null);
    assert.deepEqual(scope(chosen)?.targets, [{ index, units: 1 }], text);
    assert.deepEqual(items(await turn(chosen, 'כן', null)), [items(original)[1 - index]]);
  }
});

test('quantity is not row count: validate reductions and retain one aggregate after explicit confirmation', async () => {
  const original = await turn(freshOwnerState(), 'יש עשרה קרטונים', { moveDetails: { items: [{ type: 'box', quantity: 10 }] } });
  const unclear = await turn(original, 'להוריד את הקרטונים');
  assert.match(question(unclear).text, /כמה ארגזים/u);
  assert.deepEqual(items(await turn(unclear, 'כן', null)), items(original));
  for (const selected of [await turn(unclear, 'שלושה', null), await turn(original, 'תורידו 3 מתוך 10 קרטונים'),
    await turn(original, 'תסירו שלושה ארגזים', { moveDetails: { items: [{ type: 'box', quantity: 3 }] } })]) {
    assert.deepEqual(scope(selected)?.targets, [{ index: 0, units: 3 }]);
    assert.match(question(selected).text, /3 ארגזים מתוך 10.*7/u);
    assert.deepEqual(items(selected), items(original));
    assert.deepEqual(items(await turn(selected, 'כן', null)), [{ ...items(original)[0], quantity: 7 }]);
    assert.deepEqual(items(await turn(selected, 'לא', null)), items(original));
  }
  for (const bad of ['תסירו 11 ארגזים', 'תורידו 3 מתוך 9 ארגזים', 'בלי חלק מהארגזים']) {
    const result = await turn(original, bad);
    assert.deepEqual(items(result), items(original));
    assert.deepEqual(scope(result)?.targets, [], bad);
  }
  const revised = await turn(original, 'ספרתי שוב, יש שבעה ארגזים', { moveDetails: { items: [{ type: 'box', quantity: 7 }] } });
  assert.deepEqual(items(revised), [{ ...items(original)[0], quantity: 7 }]);
  assert.match(revised.customer.responseText, /כמות.*7/u);
});

test('a stale question, a changed row or a reorder cannot redirect confirmation to another item', async () => {
  const first = await turn(await pending(), 'את הכחולה', null);
  const second = await turn(first, 'רק השחורה', null);
  assert.deepEqual(scope(second)?.targets, [{ index: 0, units: 1 }]);
  const context = buildExtractionContext({ lead: second.customer.lead, text: 'התלבטתי', lastQuestion: question(second) });
  assert.ok(!JSON.stringify(context).includes(question(second).confirmationId!));
  assert.ok(!JSON.stringify(context).includes(scope(second)!.inventoryKey));
  for (const change of ['reordered', 'replaced', 'quantity', 'stale'] as const) {
    const stale = structuredClone(second);
    if (change === 'reordered') items(stale).reverse();
    if (change === 'replaced') items(stale)[0].description = 'עודכן';
    if (change === 'quantity') items(stale)[0].quantity = 3;
    if (change === 'stale') stale.customer.nextQuestion = first.customer.nextQuestion;
    const retained = await turn(stale, 'כן');
    assert.deepEqual(items(retained), items(stale));
    assert.doesNotMatch(retained.customer.responseText, /הסרתי/u);
  }
});

test('partial removal after owner approval suspends acceptance and invalidates the old scope only after yes', async () => {
  const ready = sampleOwnerState();
  const sent = applyOwnerAction(ready, { action: 'APPROVE', leadId: ready.customer.lead.id, revision: ready.revision,
    pricingEvaluationId: ready.pricingEvaluation!.id, reviewedPhotoItemIndices: ownerSnapshot(ready).pendingPhotoItemIndices });
  const selected = await turn(sent, 'תסירו 8 ארגזים');
  assert.equal(selected.activeQuoteQuestionId, null);
  assert.deepEqual(selected.quotes, sent.quotes);
  assert.deepEqual(items(selected), items(sent));
  const changed = await turn(selected, 'כן', null);
  assert.deepEqual(items(changed), [items(sent)[0], { ...items(sent)[1], quantity: 7 }]);
  assert.deepEqual(changed.quotes, [{ ...sent.quotes[0], status: 'INVALIDATED' }]);
  assert.equal(changed.pricingStale, true);
  assert.deepEqual(changed.pricingHistory, sent.pricingHistory);
  assert.deepEqual(changed.reviews, sent.reviews);
  assert.equal(changed.coordinationSummary, null);
  assert.equal(generatePricing(changed).pricingEvaluation?.humanApprovalRequired, true);
});

test('an explicit extra fridge of the same size invalidates the offer without reusing the first fridge details', async () => {
  const ready = sampleOwnerState();
  const sent = applyOwnerAction(ready, { action: 'APPROVE', leadId: ready.customer.lead.id, revision: ready.revision,
    pricingEvaluationId: ready.pricingEvaluation!.id, reviewedPhotoItemIndices: ownerSnapshot(ready).pendingPhotoItemIndices });
  for (const text of ['תוסיפו עוד מקרר גדול', 'תוסיפו מקרר גדול נוסף', 'יש לי עוד מקרר גדול']) {
    const changed = await turn(sent, text, {
      moveDetails: { items: [{ type: 'refrigerator', quantity: 2, sizeCategory: 'LARGE', dimensions: { width: 90 } }] },
    });
    assert.equal(changed.customer.quote?.status, 'INVALIDATED', text);
    assert.equal(changed.activeQuoteQuestionId, null);
    assert.equal(changed.pricingStale, true);
    assert.equal(ownerSnapshot(changed).actions.approve, false);
    assert.deepEqual(changed.quotes, [{ ...sent.quotes[0], status: 'INVALIDATED' }]);
    assert.deepEqual(changed.pricingHistory, sent.pricingHistory);
    assert.deepEqual(changed.reviews, sent.reviews);
    assert.deepEqual(items(changed).slice(0, 2), items(sent));
    const added = items(changed)[2];
    assert.deepEqual([added.quantity, added.sizeCategory, added.photoStatus], [1, 'LARGE', 'REQUIRED']);
    assert.deepEqual(added.dimensions, { width: null, height: null, depth: null });
    assert.equal(added.requiresAssembly, null);
    assert.deepEqual(question(changed).requirements, [{ id: 'item.photo', itemIndex: 2 }]);
    assert.equal(handleQuoteReply(changed, 'כן'), null);
    assert.deepEqual(items(await turn(changed, text)), items(changed));
  }
  const repeated = await turn(sent, 'המקרר גדול', { moveDetails: { items: [{ type: 'refrigerator', sizeCategory: 'LARGE' }] } });
  assert.deepEqual(items(repeated), items(sent));
  assert.equal(repeated.customer.quote?.status, 'SENT');
  const accepted = handleQuoteReply(sent, 'כן')!;
  const revised = await turn(accepted, 'תוסיפו עוד מקרר גדול');
  assert.deepEqual(revised.quotes, accepted.quotes);
  assert.deepEqual(revised.coordinationSummary, { ...accepted.coordinationSummary, status: 'REVIEW_REQUIRED' });

  // A missing size or a group delta cannot silently revive the offer or become a new total.
  for (const text of ['תוסיפו עוד מקרר', 'תוסיפו עוד שני מקררים גדולים', 'יש לי 2 מקררים נוספים']) {
    const unresolved = await turn(sent, text, { moveDetails: { items: [{ type: 'refrigerator', quantity: 2 }] } });
    assert.deepEqual(items(unresolved), items(sent), text);
    assert.equal(unresolved.customer.quote?.status, 'INVALIDATED', text);
    assert.equal(unresolved.customer.lead.status, 'HUMAN_HANDOFF');
    assert.equal(unresolved.activeQuoteQuestionId, null);
    assert.equal(handleQuoteReply(unresolved, 'כן'), null);
  }
  const denial = await turn(sent, 'אין עוד מקרר גדול');
  assert.deepEqual(items(denial), items(sent));
  assert.equal(denial.customer.quote?.status, 'SENT');
  assert.equal(denial.customer.lead.status, 'QUOTE_SENT');
  const staying = await turn(sent, 'יש לי עוד מקרר גדול אבל הוא נשאר בבית');
  assert.deepEqual(items(staying), items(sent));
  assert.equal(staying.activeQuoteQuestionId, null);
});

test('an unresolved addition blocks the old price even alongside a separate removal or cancellation', async () => {
  const ready = sampleOwnerState();
  const sent = applyOwnerAction(ready, { action: 'APPROVE', leadId: ready.customer.lead.id, revision: ready.revision,
    pricingEvaluationId: ready.pricingEvaluation!.id, reviewedPhotoItemIndices: ownerSnapshot(ready).pendingPhotoItemIndices });
  const accepted = handleQuoteReply(sent, 'כן')!;
  for (const state of [ready, sent, accepted]) {
    for (const text of ['תוציאו את הארגזים. יש לי עוד מקרר', 'אני רוצה לבטל את ההובלה. יש לי עוד שני מקררים גדולים']) {
      const next = await turn(state, text);
      assert.deepEqual(items(next), items(state));
      assert.equal(next.pricingStale, true);
      assert.equal(next.customer.lead.status, 'HUMAN_HANDOFF');
      assert.equal(next.customer.nextQuestion, null);
      assert.equal(next.activeQuoteQuestionId, null);
      assert.equal(handleQuoteReply(next, 'כן'), null);
      const actions = ownerSnapshot(next).actions;
      assert.equal(actions.approve || actions.adjust || actions.recalculate, false);
      if (state === sent) assert.equal(next.customer.quote?.status, 'INVALIDATED');
      if (state === accepted) {
        assert.deepEqual(next.quotes, accepted.quotes);
        assert.equal(next.coordinationSummary?.status, 'REVIEW_REQUIRED');
      } else assert.equal(next.coordinationSummary, null);
    }
  }
});

test('a compound or tentative selection cannot overwrite the total or be confirmed as a previous target', async () => {
  const original = await turn(freshOwnerState(), 'יש 10 ארגזים', { moveDetails: { items: [{ type: 'box', quantity: 10 }] } });
  const open = await turn(original, 'תוציאו את הארגזים');
  for (const state of [open, await turn(open, 'שלושה', null)]) {
    const compound = await turn(state, 'אולי שני ארגזים, תיקון האיסוף בקומה 5', {
      moveDetails: { items: [{ type: 'box', quantity: 2 }], pickup: { floor: 5 } },
    });
    assert.deepEqual(items(compound), items(original));
    assert.equal(compound.customer.lead.moveDetails.pickup.floor, 5);
    assert.deepEqual(scope(compound)?.targets, []);
    assert.deepEqual(items(await turn(compound, 'כן')), items(original));
  }
  const proposed = await turn(await pending(), 'הראשונה', null);
  const hesitant = await turn(proposed, 'כן אבל אולי דווקא השנייה');
  assert.deepEqual(scope(hesitant)?.targets, []);
  assert.deepEqual(items(await turn(hesitant, 'כן', null)), items(proposed));
});

test('mixed groups do not confuse a row ordinal with a unit ordinal and require a quantity', async () => {
  const original = await turn(freshOwnerState(), 'שלוש שידות, שתי ירוקות ואחת כחולה');
  assert.deepEqual(items(original).map(i => [i.quantity, i.description]), [[2, 'ירוקה'], [1, 'כחולה']]);
  const open = await turn(original, 'תוציאו את השידה');
  assert.match(question(open).text, /2 שידות ירוקות.*הכחולה.*כמה/u);
  for (const text of ['השנייה', 'הירוקה', 'שתיהן', 'שלוש מהירוקות']) {
    assert.deepEqual(scope(await turn(open, text))?.targets, []);
  }
  const selected = await turn(open, 'אחת מהירוקות', null);
  assert.deepEqual(scope(selected)?.targets, [{ index: 0, units: 1 }]);
  assert.match(question(selected).text, /אחת מתוך 2 שידות ירוקות/u);
  assert.deepEqual(items(await turn(selected, 'כן', null)), [{ ...items(original)[0], quantity: 1 }, items(original)[1]]);
});

test('a deferred photo stays with its actual item when a preceding variant is removed', async () => {
  const base = await turn(freshOwnerState(), 'מקרר קטן ומקרר גדול וארון', {
    moveDetails: { items: [{ type: 'refrigerator', quantity: 2 }, { type: 'wardrobe' }] },
  });
  const open = await turn(base, 'תסירו את המקרר');
  open.customer.lead.conversation!.deferred = [{ id: 'item.photo', itemIndex: 0 }, { id: 'item.photo', itemIndex: 1 }];
  const selected = await turn(open, 'הקטן', null);
  const result = await turn(selected, 'כן', null);
  assert.deepEqual(result.customer.lead.conversation?.deferred, [{ id: 'item.photo', itemIndex: 0 }]);
  assert.equal(items(result)[0].sizeCategory, 'LARGE');
  assert.equal(items(result)[1].type, 'wardrobe');
});
