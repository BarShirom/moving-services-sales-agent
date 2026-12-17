import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLead } from '../src/domain/createLead.js';
import { createMoveItem } from '../src/domain/createMoveItem.js';
import { processCustomerMessage as local, processCustomerMessageWithExtractor as send } from '../src/domain/conversation/processCustomerMessage.js';
import { buildPricingInput, fingerprintPricingInput } from '../src/domain/pricing/buildPricingInput.js';
import { calculatePrice } from '../src/domain/pricing/calculatePrice.js';
import { quoteScopeFingerprint } from '../src/domain/quote/quoteScope.js';
import { itemCharacteristicsSchema } from '../src/domain/furnitureTypes.js';

test('an omitted explicit total is recovered separately from a bed type and a door count', async () => {
  const items = [{ type: 'dresser' }, { type: 'bed' }, { type: 'wardrobe', quantity: 3 }] as const;
  const turn = await send(createLead(), 'יש שידה אחת, מיטה זוגית וארון שלוש דלתות', {
    extractor: () => ({ moveDetails: { items: [...items] } }),
  });
  const [dresser, bed, wardrobe] = turn.lead.moveDetails.items;
  assert.equal(dresser.quantity, 1);
  assert.equal(bed.quantity, null);
  assert.equal(bed.characteristics?.bedType, 'DOUBLE');
  assert.equal(bed.description, 'זוגית');
  assert.equal(wardrobe.quantity, null);
  assert.equal(wardrobe.characteristics?.doorCount, 3);
  assert.equal(wardrobe.description, '3 דלתות');
  assert.equal(items[2].quantity, 3, 'the evidence is not mutated');
  assert.equal(turn.requirements.readyForPricing, false);
  assert.ok(turn.requirements.missingRequired.some(r => r.id === 'item.size' && r.itemIndex === 2));
});

for (const [text, kind] of [
  ['מיטת יחיד', 'SINGLE'], ['מיטת ילדים מעץ', 'CHILDREN'], ['מיטה זוגית', 'DOUBLE'],
] as const) {
  test('bed type is a characteristic for ' + text, () => {
    const item = local(createLead(), text).lead.moveDetails.items[0];
    assert.equal(item.characteristics?.bedType, kind);
    assert.equal(item.quantity, null);
    assert.equal(item.sizeCategory, null);
  });
}

test('assembled state, dimensions, and explicit service requirements are independent', async () => {
  const { lead } = await send(createLead(), 'ארון הזזה עם 4 דלתות כבר מפורק. צריך להרכיב אותו ביעד, רוחב 180 וגובה 210', {
    extractor: () => ({ moveDetails: { items: [{ type: 'wardrobe', requiresAssembly: true,
      dimensions: { width: 180, height: 210 } }] } }),
  });
  const item = lead.moveDetails.items[0];
  assert.equal(item.requiresAssembly, true);
  assert.equal(item.requiresDisassembly, null);
  assert.equal(item.characteristics?.assemblyState, 'DISASSEMBLED');
  assert.match(item.description!, /הזזה/);
  assert.deepEqual(item.dimensions, { width: 180, height: 210, depth: null });
  const bed = local(createLead(), 'מיטה זוגית 160×190 מורכבת עם ארגז מצעים').lead.moveDetails.items;
  assert.equal(bed.length, 1);
  assert.equal(bed[0].requiresDisassembly, null);
  assert.equal(bed[0].characteristics?.assemblyState, 'ASSEMBLED');
  assert.match(bed[0].description!, /160×190/);
  assert.match(bed[0].description!, /ארגז מצעים/);
  assert.equal(bed[0].dimensions.width, null, 'unlabelled pair is review evidence only');
});

test('a plural total can differ from a per-unit count, and additions are not totals', () => {
  const result = local(createLead(), 'שני ארונות שלוש דלתות ושתי שידות');
  const wardrobe = result.lead.moveDetails.items.find(i => i.type === 'wardrobe')!;
  assert.equal(wardrobe.quantity, 2);
  assert.equal(wardrobe.characteristics?.doorCount, 3);
  assert.equal(result.lead.moveDetails.items.find(i => i.type === 'dresser')!.quantity, 2);
  const next = local(result.lead, 'יש עוד שלוש שידות');
  assert.equal(next.lead.moveDetails.items.find(i => i.type === 'dresser')!.quantity, 2);
  assert.equal(local(createLead(), 'עוד שידה אחת').lead.moveDetails.items[0].quantity, null);
});

test('a double bed, bed width, or incremental load cannot silently become a new total', async () => {
  for (const quantity of [2, 160]) {
    const move = await send(createLead(), 'מיטה זוגית 160×190', {
      extractor: () => ({ moveDetails: { items: [{ type: 'bed', quantity }] } }),
    });
    assert.equal(move.lead.moveDetails.items[0].quantity, null);
  }
  const seed = local(createLead(), 'שתי שידות').lead;
  const extra = await send(seed, 'עוד שלוש שידות', {
    extractor: () => ({ moveDetails: { items: [{ type: 'dresser', quantity: 3 }] } }),
  });
  assert.equal(extra.lead.moveDetails.items[0].quantity, 2);
});

test('a four door fridge stays in the existing size band without becoming four appliances', async () => {
  const result = await send(createLead(), 'מקרר ארבע דלתות', {
    extractor: () => ({ moveDetails: { items: [{ type: 'refrigerator', sizeCategory: 'FOUR_DOOR', quantity: 4 }] } }),
  });
  const item = result.lead.moveDetails.items[0];
  assert.equal(item.sizeCategory, 'FOUR_DOOR');
  assert.equal(item.characteristics?.doorCount, 4);
  assert.equal(item.quantity, null);
  const pricing = buildPricingInput(result.lead);
  assert.equal(pricing.moveDetails.items[0].quantity, 1);
  assert.deepEqual(pricing.assumptions.singularRefrigeratorQuantity, [0]);
  const other = local(createLead(), 'מקרר שתי דלתות').lead.moveDetails.items[0];
  assert.equal(other.sizeCategory, null);
  assert.equal(other.characteristics?.doorCount, 2);
  const corrected = local(result.lead, 'תיקון, המקרר עם שתי דלתות');
  assert.equal(corrected.lead.moveDetails.items[0].characteristics?.doorCount, 2);
  assert.equal(corrected.lead.moveDetails.items[0].sizeCategory, null);
  assert.ok(corrected.requirements.missingRequired.some(r => r.id === 'item.size'));
});

test('sofa details stay visible as an unpriced owner-review row', async () => {
  const result = await send(createLead(), 'צריך להעביר ספה פינתית, שלושה מושבים.', { extractor: () => ({}) });
  const [item] = result.lead.moveDetails.items;
  assert.equal(item.type, 'sofa');
  assert.equal(item.quantity, null);
  assert.deepEqual(item.characteristics, { sofaShape: 'CORNER', seatingCapacity: 3 });
  assert.equal(item.description, 'פינתית · 3 מושבים');
  assert.ok(result.requirements.missingRequired.some(r => r.id === 'item.support'));
  const evaluation = calculatePrice(buildPricingInput(result.lead), { id: 'manual-sofa', createdAt: '2026-12-17T10:00:00Z' });
  assert.equal(evaluation.suggestedAmount, null);
  assert.ok(evaluation.omittedComponents.some(c => c.code === 'UNSUPPORTED_ITEM'));
  assert.equal(local(createLead(), 'קחו גם את הספה הפינתית').lead.moveDetails.items[0].characteristics?.sofaShape, 'CORNER');
});

test('a service question, hypothetical move, or exclusion cannot create a sofa', () => {
  for (const text of ['אתם אורזים גם ספה פינתית?', 'הספה נשארת בבית', 'לא להעביר ספה', 'אולי ניקח ספה ישרה']) {
    assert.deepEqual(local(createLead(), text).lead.moveDetails.items, [], text);
  }
});

test('tentative furniture characteristics survive the decision but stay outside inventory until confirmed', async () => {
  const wait = await send(createLead(), 'אולי נצרף גם ספה נפתחת דו מושבית', { extractor: () => ({}) });
  assert.deepEqual(wait.lead.moveDetails.items, []);
  assert.deepEqual(wait.lead.conversation?.possibleCharacteristics?.sofa, { seatingCapacity: 2, notes: ['נפתחת'] });
  const reply = (text: string) => send(wait.lead, text, {
    lastQuestion: wait.nextQuestion!, extractor: () => { throw new Error('short decision should be local'); },
  });
  const yes = await reply('כן');
  assert.equal(yes.lead.moveDetails.items[0].characteristics?.seatingCapacity, 2);
  assert.equal(yes.lead.conversation?.possibleCharacteristics, undefined);
  const no = await reply('לא');
  assert.deepEqual(no.lead.moveDetails.items, []);
  assert.equal(no.lead.conversation?.possibleCharacteristics, undefined);
});

test('ambiguous same-type items are not assigned a single shared classification', async () => {
  const different = local(createLead(), 'מיטה זוגית ומיטת יחיד');
  const [bed] = different.lead.moveDetails.items;
  assert.equal(bed.characteristics?.bedType, undefined);
  assert.match(bed.description!, /זוגית.*יחיד/);
  const original = createLead();
  original.moveDetails.items = [createMoveItem('wardrobe'), createMoveItem('wardrobe')];
  const update = await send(original, 'הארון עם ארבע דלתות', {
    extractor: () => ({ moveDetails: { items: [{ type: 'wardrobe', quantity: 4 }] } }),
  });
  assert.equal(update.unappliedItems.length, 1);
  assert.deepEqual(update.lead.moveDetails.items, original.moveDetails.items);
});

test('a short size answer resolves only the item in context and does not invent physical dimensions', async () => {
  const seed = createLead();
  seed.moveDetails.items = [createMoveItem('refrigerator'), createMoveItem('wardrobe')];
  const answer = await send(seed, 'חמש דלתות', {
    lastQuestion: { text: 'מה גודל הארון?', requirements: [{ itemIndex: 1, id: 'item.size' }] },
    extractor: () => ({}),
  });
  assert.equal(answer.lead.moveDetails.items[0].characteristics, undefined);
  assert.equal(answer.lead.moveDetails.items[1].characteristics?.doorCount, 5);
  assert.equal(answer.lead.moveDetails.items[1].dimensions.height, null);
});

test('attribute changes affect scope while repetitions and ambiguous questions do not', () => {
  const original = local(createLead(), 'להעביר ארון הזזה שלוש דלתות').lead;
  const same = local(original, 'הארון עם שלוש דלתות').lead;
  assert.deepEqual(same.moveDetails, original.moveDetails);
  assert.deepEqual(local(original, 'הארון 3 או 4 דלתות').lead.moveDetails, original.moveDetails);
  const changed = local(original, 'טעיתי, הארון עם 4 דלתות').lead;
  assert.equal(changed.moveDetails.items[0].description, '4 דלתות · הזזה');
  assert.equal(original.moveDetails.items[0].characteristics?.doorCount, 3);
  assert.notEqual(quoteScopeFingerprint(changed.moveDetails), quoteScopeFingerprint(original.moveDetails));
  assert.notEqual(fingerprintPricingInput(buildPricingInput(original)), fingerprintPricingInput(buildPricingInput(changed)));
});

test('item characteristics are strict bounded values, never actions or rates', () => {
  for (const value of [{ amount: 500 }, { doorCount: 0 }, { seatingCapacity: 3.5 }, { notes: ['א'.repeat(65)] }]) {
    assert.equal(itemCharacteristicsSchema.safeParse(value).success, false);
  }
});
