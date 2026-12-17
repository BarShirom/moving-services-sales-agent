import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLead } from '../src/domain/createLead.js';
import { createMoveItem } from '../src/domain/createMoveItem.js';
import { clausesOf, mentions, namedTarget, recognizeIntents } from '../src/domain/conversation/intents.js';
import { processCustomerMessageWithExtractor } from '../src/domain/conversation/processCustomerMessage.js';
import type { ConversationIntent, ExtractionResult } from '../src/domain/extraction/types.js';
import { acceptCustomerResult, freshOwnerState, ownerSnapshot } from '../src/demo/ownerWorkflow.js';

const intent = (kind: ConversationIntent['kind'], evidence: string, item: ConversationIntent['item'] = null) =>
  ({ kind, evidence, item });
const decisions = (text: string, ...intents: ConversationIntent[]) =>
  Object.fromEntries(recognizeIntents(text, intents).inventory.map(({ type, action }) => [type, action]));

// Each variant uses an otherwise unrecognized expression. This catches accidentally
// making a test pass with a new local synonym while still dropping cross-clause evidence.
for (const separator of [', ', '... ', ' — ', '; ', ' אבל ', '… ', '، ', '！', ': ']) {
  test('a possible-item span covering punctuation stays anchored to its subject ' + JSON.stringify(separator), async () => {
    const evidence = 'גם  מיטת נוער' + separator + 'העניין עוד באוויר';
    const text = '📦 לנו יש ארבעה ארגזים. ' + evidence + '. אתם מציעים הרכבה?';
    const intents = [intent('possible', evidence, 'bed')];
    const result = await processCustomerMessageWithExtractor(createLead(), text, {
      extractor: () => ({ intents, moveDetails: { items: [{ type: 'box', quantity: 4 }, { type: 'bed' }] } }),
    });
    assert.deepEqual(result.extraction.intents, intents);
    assert.deepEqual(result.lead.moveDetails.items.map(i => [i.type, i.quantity]), [['box', 4]]);
    assert.deepEqual(result.lead.conversation?.possibleItems, ['bed']);
    assert.ok(result.lead.conversation?.serviceAsked);
    assert.ok(result.requirements.missingRequired.some(ref => ref.id === 'item.inclusion'));
    assert.equal(result.requirements.readyForPricing, false);
  });
}

test('evidence is literal, unambiguous and bounded to the named subject', () => {
  const message = 'השידה תעבור, גם ארון מבחינתי על הפרק';
  assert.deepEqual(decisions(message, intent('possible', message, 'wardrobe')), { dresser: 'include', wardrobe: 'possible' });
  for (const evidence of ['שידה לא קיימת', 'העניין פתוח, נראה', 'עוד נראה']) {
    assert.deepEqual(decisions('שידה, עוד נראה. עוד נראה', intent('possible', evidence, 'dresser')), {});
  }
  const negated = 'לא צריך שתחזרו אלי, אני צריך להעביר מקרר';
  const signals = recognizeIntents(negated, [intent('callback', negated)]);
  assert.equal(signals.requests.has('callback'), false);
  assert.equal(signals.declineCallback, true);
  assert.deepEqual(signals.inventory, [{ type: 'refrigerator', action: 'include' }]);
  assert.deepEqual(clausesOf('יום 13.02 בשעה 12:30\nיש מנוף? אפשר לארוז?'), [
    'יום 13.02 בשעה 12:30', 'יש מנוף?', 'אפשר לארוז?',
  ]);
});

test('common uncertainty survives absent model intents, spelling variation and natural boundaries', () => {
  for (const text of [
    'ייתכן שנעביר את השידה', 'יש סיכוי שנוסיף שידה', 'יש מצב שגם שידה תעבור',
    'השידה — עדיין לא סגורה עליה', 'שידה, עוד לא החלטנו', 'לגבי השידה אני מתלבטת',
    'יכול להיות שצריך גם שידה', 'אולי השידה', 'שוקלים להוסיף שידה',
  ]) assert.equal(decisions(text).dresser, 'possible', text);
  assert.deepEqual(decisions('להעביר ארון, שידה או ספה'), { wardrobe: 'include', dresser: 'possible', sofa: 'possible' });
  assert.deepEqual(decisions('אולי גם שתי מיטות וארון'), { bed: 'possible', wardrobe: 'possible' });
  assert.equal(decisions('תעבירו את השידה, לגבי הקומה אני לא בטוח').dresser, 'include');
  assert.deepEqual(decisions('חושבים להעביר ספת נוער'), { sofa: 'possible' });
  assert.deepEqual(decisions('השידה, אני לא סגורה, המיטה נשארת בבית'), { dresser: 'possible', bed: 'exclude' });
});

test('scope and negation are specific to each subject, including list members', () => {
  assert.deepEqual(decisions('תעבירו את המיטה בלי השידה'), { bed: 'include', dresser: 'exclude' });
  assert.deepEqual(decisions('תצרפו את המקרר ואת השידה'), { refrigerator: 'include', dresser: 'include' });
  assert.deepEqual(decisions('תסירו את הארון והספה כן עוברת'), { wardrobe: 'exclude', sofa: 'include' });
  assert.deepEqual(decisions('המיטה כן, הארון לא'), { bed: 'include', wardrobe: 'exclude' });
  assert.deepEqual(decisions('תשאירו את השידה ברשימה. את המקרר נשאיר אצל ההורים'), { dresser: 'include', refrigerator: 'exclude' });
  assert.deepEqual(mentions('מיטה עם ארגז מצעים וקרטונים').map(m => m.type), ['bed', 'box']);
  assert.deepEqual(mentions('ארון ושידת לילה ושידות, גם מיטת נוער ומיטות').map(m => m.type),
    ['wardrobe', 'dresser', 'dresser', 'bed', 'bed']);
});

test('later decisions leave unrelated tentative items pending despite incorrect extraction', async () => {
  let state = freshOwnerState();
  async function send(text: string, facts: ExtractionResult = {}) {
    const result = await processCustomerMessageWithExtractor(state.customer.lead, text, {
      lastQuestion: state.customer.nextQuestion ?? undefined, extractor: () => facts,
    });
    state = acceptCustomerResult(state, result);
    return state.customer.lead;
  }
  const start = await send('אולי מיטת יחיד. לגבי השידה טרם החלטתי. ספה, עדיין בספק', {
    moveDetails: { items: [{ type: 'bed' }, { type: 'dresser' }] },
  });
  assert.deepEqual(start.conversation?.possibleItems, ['bed', 'dresser', 'sofa']);
  assert.equal(start.moveDetails.items.length, 0);
  const guarded = await send('בעניין המיטה, אדבר עם השותפה מחר', {
    moveDetails: { items: [{ type: 'bed', quantity: 3 }] },
  });
  assert.equal(guarded.moveDetails.items.length, 0);
  assert.deepEqual(guarded.conversation?.possibleItems, start.conversation?.possibleItems);
  const revised = await send('בסוף כן לקחת את המיטה. השידה לא עוברת.', {
    intents: [intent('confirm', 'השידה', 'dresser')], moveDetails: { items: [{ type: 'dresser', quantity: 3 }] },
  });
  assert.deepEqual(revised.moveDetails.items.map(i => i.type), ['bed']);
  assert.deepEqual(revised.conversation?.possibleItems, ['sofa']);
  assert.equal(ownerSnapshot(state).actions.approve, false);
  assert.equal(ownerSnapshot(state).actions.recalculate, false);
  const final = await send('את הספה תשאירו בדירה');
  assert.ok(!final.conversation?.possibleItems.length);
  assert.deepEqual(final.moveDetails.items.map(i => i.type), ['bed']);
});

test('contradictions and hypothetical language cannot confirm a pending type', () => {
  for (const text of [
    'הארון עובר. בלי הארון', 'תעבירו את הארון אבל הארון נשאר במחסן',
    'אם הארון עובר, כמה זה יוצא?', 'אפשר להוסיף את הארון?', 'הארון יעבור? לא סגור',
    'אם לא יהיה קונה, תוסיפו את הארון', 'תוציאו את הארון, רק אם אתקשר',
  ]) {
    const signals = recognizeIntents(text);
    assert.deepEqual(signals.inventory, [{ type: 'wardrobe', action: 'possible' }], text);
    assert.equal(signals.keepItems.size, 0, text);
  }
  assert.deepEqual(decisions('אל תוסיפו את המיטה', intent('confirm', 'תוסיפו את המיטה', 'bed')), { bed: 'exclude' });
  assert.deepEqual(decisions('לא צריך לפרק את המיטה'), { bed: 'protect' });
  assert.deepEqual(decisions('אל תוציאו את המיטה'), { bed: 'protect' });
  assert.equal(recognizeIntents('אל תוציאו את המיטה').keepItems.has('bed'), true);
});

test('a partial or unidentified removal cannot act as permission to remove the entire named type', async () => {
  const lead = createLead();
  lead.moveDetails.items = [{ ...createMoveItem('bed'), quantity: 2 }];
  for (const text of ['תסירו אחת משתי המיטות', 'תוציאו אחת מהמיטות', 'להסיר את אחת המיטות', 'להוריד אותה בבקשה']) {
    const result = await processCustomerMessageWithExtractor(lead, text, {
      extractor: () => ({ intents: [intent('remove', text, 'bed')], moveDetails: { items: [{ type: 'bed', quantity: 1 }] } }),
    });
    assert.deepEqual(result.lead.moveDetails.items, lead.moveDetails.items);
    assert.equal(result.lead.conversation?.pendingChange?.kind, 'clarify');
  }
  assert.equal(namedTarget('אותה'), undefined);
  assert.equal(namedTarget('מיטה ומיטה'), undefined);
  assert.equal(namedTarget('את הספה'), 'sofa');
});

test('negated service and contact requests remain independent of affirmative neighbours', () => {
  const service = recognizeIntents('אל תתקשרו אליי. אתם גם אורזים? לא צריך מנוף.');
  assert.equal(service.requests.has('callback'), false);
  assert.equal(service.declineCallback, true);
  assert.deepEqual(service.serviceTopics, ['אריזה']);
  const callback = recognizeIntents('בלי מנוף, אשמח שתחזרו אלי לגבי ההרכבה');
  assert.equal(callback.requests.has('callback'), true);
  assert.deepEqual(callback.serviceTopics, ['הרכבה']);
});
