import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLead } from '../src/domain/createLead.js';
import { createMoveItem } from '../src/domain/createMoveItem.js';
import { processCustomerMessage as local, processCustomerMessageWithExtractor as send } from '../src/domain/conversation/processCustomerMessage.js';
import { buildPricingInput, fingerprintPricingInput } from '../src/domain/pricing/buildPricingInput.js';
import { calculatePrice } from '../src/domain/pricing/calculatePrice.js';
import { quoteScopeFingerprint } from '../src/domain/quote/quoteScope.js';
import { itemCharacteristicsSchema } from '../src/domain/furnitureTypes.js';
import { colorOf, explicitInventory } from '../src/domain/conversation/furniture.js';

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

test('explicitly distinct beds get individual classifications, ambiguous existing units remain untouched', async () => {
  const different = local(createLead(), 'מיטה זוגית ומיטת יחיד');
  assert.deepEqual(different.lead.moveDetails.items.map(i => [i.quantity, i.characteristics?.bedType, i.description]),
    [[1, 'DOUBLE', 'זוגית'], [1, 'SINGLE', 'יחיד']]);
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
  for (const value of [{ color: 'תוספת 500' }, { amount: 500 }, { doorCount: 0 }, { seatingCapacity: 3.5 }, { notes: ['א'.repeat(65)] }]) {
    assert.equal(itemCharacteristicsSchema.safeParse(value).success, false);
  }
});

test('recorded A1 aggregate proposal becomes exactly two color-specific dressers and one untouched washer row', async () => {
  const text = 'אהלן אחי יש לי שתי שידות אחת לבנה ואחת חומה ומכונת כביסה להעביר מראשון לחולון';
  const extraction = { moveDetails: { items: [{ type: 'dresser' as const, quantity: 2 }, { type: 'washing_machine' as const }],
    pickup: { city: 'ראשון' }, dropoff: { city: 'חולון' } } };
  const result = await send(createLead(), text, { extractor: () => extraction });
  const move = result.lead.moveDetails;
  assert.deepEqual(move.items.map(i => [i.type, i.quantity, i.characteristics?.color, i.description]), [
    ['dresser', 1, 'לבנה', 'לבנה'], ['dresser', 1, 'חומה', 'חומה'], ['washing_machine', null, undefined, null],
  ]);
  assert.deepEqual([move.pickup.city, move.dropoff.city], ['ראשון', 'חולון']);
  assert.equal(extraction.moveDetails.items[0].quantity, 2);
  const repeat = await send(result.lead, text, { extractor: () => extraction });
  assert.deepEqual(repeat.lead.moveDetails, move);
});

test('new inventory keeps fully enumerated variants when one proposal is wrong or missing', async () => {
  const pairs = ['שידה בצבע לבן ושידה חומה', 'שתי שידות: אחת לבנה, והשנייה חומה', '2 שידות, לבנה וחומה'];
  for (const text of pairs) {
    for (const extractor of [() => ({}), () => ({ moveDetails: { items: [
      { type: 'dresser' as const, quantity: 7, dimensions: { width: 70 }, requiresAssembly: true },
    ] } })]) {
      const result = await send(createLead(), text, { extractor });
      assert.deepEqual(result.lead.moveDetails.items.map(i => [i.quantity, i.description, i.dimensions.width, i.requiresAssembly]),
        [[1,'לבנה',null,null],[1,'חומה',null,null]], text);
    }
  }
  assert.equal(colorOf('את הלבנה', 'dresser'), 'לבנה');
  assert.equal(colorOf('הלבנה או החומה', 'dresser'), undefined);
});

test('independent fridge sizes use one existing price band per stated unit', async () => {
  for (const text of ['שני מקררים, אחד קטן ואחד גדול', 'מקרר קטן ומקרר גדול']) {
    const result = await send(createLead(), text, { extractor: () => ({ moveDetails: { items: [
      { type: 'refrigerator', quantity: 2, sizeCategory: 'REGULAR', photoStatus: 'NOT_AVAILABLE' },
    ] } }) });
    const input = buildPricingInput(result.lead);
    assert.deepEqual(input.moveDetails.items.map(i => [i.quantity, i.sizeCategory, i.photoStatus]),
      [[1,'SMALL','REQUIRED'],[1,'LARGE','REQUIRED']]);
    assert.deepEqual(input.assumptions.singularRefrigeratorQuantity, []);
    const meta = { id: 'two-fridges', createdAt: '2026-12-17T10:00:00Z' };
    const evaluation = calculatePrice(input, meta);
    const separate = ['מקרר קטן', 'מקרר גדול'].map(message =>
      calculatePrice(buildPricingInput(local(createLead(), message).lead), meta).suggestedAmount!);
    assert.equal(evaluation.suggestedAmount, separate[0]+separate[1]);
    assert.equal(evaluation.breakdown.filter(p => p.code === 'REFRIGERATOR').length, 2);
  }
});

test('door counts stay separate from wardrobe quantities, including detached qualifiers', () => {
  for (const text of ['ארון שתי דלתות וארון 4 דלתות', 'שני ארונות: אחד עם שתי דלתות, אחד עם ארבע דלתות']) {
    assert.deepEqual(local(createLead(), text).lead.moveDetails.items.map(i =>
      [i.quantity, i.characteristics?.doorCount, i.sizeCategory]), [[1,2,null],[1,4,null]], text);
  }
});

test('indistinguishable items remain aggregated and chairs never gain transport prices', async () => {
  for (const [text, quantity] of [['שלושה כיסאות זהים', 3], ['3 כסאות', 3], ['120 כיסאות זהים', 120]] as const) {
    const result = await send(createLead(), text, { extractor: () => ({}) });
    assert.deepEqual(result.lead.moveDetails.items.map(i => [i.type, i.quantity]), [['chair',quantity]]);
    const evaluation = calculatePrice(buildPricingInput(result.lead), {id:'chairs', createdAt:'2026-12-17T10:00:00Z'});
    assert.equal(evaluation.suggestedAmount, null);
    assert.ok(evaluation.omittedComponents.some(c => c.code === 'UNSUPPORTED_ITEM' && c.quantity === quantity));
  }
  assert.deepEqual(explicitInventory('שתי שידות לבנות', 'dresser')?.map(i => [i.quantity,i.description]), [[2,'לבנה']]);
  assert.deepEqual(explicitInventory('3 שידות, אחת לבנה ואחת חומה', 'dresser')?.map(i => [i.quantity,i.description]), [[3,null]]);
});

test('negated, alternate, conditional, or excluded items do not trigger new-row recovery', async () => {
  for (const text of ['שידה לבנה או שידה חומה', 'אל תעבירו שלושה כיסאות', 'אולי שני מקררים, אחד גדול ואחד קטן',
    'אם יתאפשר, תעבירו שתי שידות אחת לבנה ואחת חומה', 'אתם מרכיבים שלושה כיסאות?']) {
    const result = await send(createLead(), text, { extractor: () => ({}) });
    assert.deepEqual(result.lead.moveDetails.items, [], text);
  }
});

test('color-only labels preserve pricing assumptions while free text still blocks them', () => {
  const meta = { id: 'pure-description', createdAt: '2026-12-17T10:00:00Z' };
  for (const text of ['מקרר רגיל', 'מקרר ארבע דלתות', 'ארון']) {
    const plain = local(createLead(), text).lead;
    const colored = local(createLead(), text + ' לבן').lead;
    const before = buildPricingInput(plain);
    const after = buildPricingInput(colored);
    assert.equal(colored.moveDetails.items[0].quantity, null);
    assert.equal(colored.moveDetails.items[0].characteristics?.color, 'לבן');
    assert.equal(after.moveDetails.items[0].quantity, 1);
    assert.deepEqual(after.assumptions, before.assumptions);
    assert.deepEqual(calculatePrice(after, meta).breakdown, calculatePrice(before, meta).breakdown);
    assert.notEqual(quoteScopeFingerprint(plain.moveDetails), quoteScopeFingerprint(colored.moveDetails));
    colored.moveDetails.items[0].description += ' או יותר';
    assert.equal(buildPricingInput(colored).moveDetails.items[0].quantity, null);
  }
});

test('an explicit correction targets each original row before applying either edit', async () => {
  const lead = local(createLead(), 'שידה לבנה ושידה חומה ומכונת כביסה').lead;
  const dressers = lead.moveDetails.items.filter(i => i.type === 'dresser');
  dressers[0].dimensions.height = 100;
  dressers[1].dimensions.height = 80;
  const update = await send(lead, 'תיקון, השידה הלבנה בעצם חומה והשידה החומה לבנה', {
    extractor: () => ({ moveDetails: { items: [{ type: 'dresser', quantity: 4 }] } }),
  });
  const changed = update.lead.moveDetails.items.filter(i => i.type === 'dresser');
  assert.deepEqual(changed.map(i => [i.description, i.quantity, i.dimensions.height]), [['חומה', 1, 100], ['לבנה', 1, 80]]);
  assert.deepEqual(dressers.map(i => i.characteristics?.color), ['לבנה', 'חומה']);
  assert.deepEqual(update.lead.moveDetails.items.find(i => i.type === 'washing_machine'),
    lead.moveDetails.items.find(i => i.type === 'washing_machine'));
  for (const text of ['תיקון, השידה הראשונה כחולה והשנייה ירוקה', 'טעיתי. השידה הראשונה בצבע כחול, השנייה בצבע ירוק']) {
    const result = local(lead, text);
    assert.deepEqual(result.lead.moveDetails.items.filter(i => i.type === 'dresser').map(i => i.description), ['כחולה','ירוקה']);
  }
  for (const text of ['תיקון השידה הראשונה שחורה והראשונה אפורה', 'תיקון, השידה הראשונה ירוקה והשלישית לבנה',
    'תיקון, השידה הראשונה אולי ירוקה והשנייה שחורה', 'תיקון השידה החומה ירוקה או אפורה']) {
    assert.deepEqual(local(lead, text).lead.moveDetails, lead.moveDetails, text);
  }
});

test('multiple corrected sizes and door counts never become extra items', () => {
  const fridges = local(createLead(), 'מקרר קטן ומקרר גדול').lead;
  const corrected = local(fridges, 'תיקון, המקרר הקטן עכשיו רגיל והגדול קטן');
  assert.deepEqual(corrected.lead.moveDetails.items.map(i => [i.quantity, i.sizeCategory]), [[1, 'REGULAR'], [1, 'SMALL']]);
  const wardrobes = local(createLead(), 'ארון שלוש דלתות וארון ארבע דלתות').lead;
  const moved = local(wardrobes, 'טעיתי, הארון הראשון עם 4 דלתות והשני עם 6 דלתות');
  assert.deepEqual(moved.lead.moveDetails.items.map(i => [i.quantity, i.description]), [[1, '4 דלתות'], [1, '6 דלתות']]);
});

test('later complete details can refine a bare aggregate without shifting a deferred photo', async () => {
  const old = local(createLead(), 'שתי שידות, מקרר גדול').lead;
  assert.equal(old.moveDetails.items[1].type, 'refrigerator');
  old.conversation = { deferred: [{ id: 'item.photo', itemIndex: 1 }], possibleItems: [], deferredItems: [] };
  const result = await send(old, 'לגבי שתי השידות, אחת לבנה ואחת חומה', {
    extractor: () => ({ moveDetails: { items: [{ type: 'dresser', quantity: 1 }] } }),
  });
  const rows = result.lead.moveDetails.items;
  assert.deepEqual(rows.filter(i => i.type === 'dresser').map(i => [i.description, i.quantity]), [['לבנה', 1], ['חומה', 1]]);
  assert.deepEqual(rows[1], old.moveDetails.items[1]);
  assert.deepEqual(result.lead.conversation?.deferred, [{ id: 'item.photo', itemIndex: 1 }]);
  const sole = local(createLead(), 'שתי שידות').lead;
  assert.deepEqual(local(sole, 'אחת לבנה ואחת חומה').lead.moveDetails.items.map(i => i.description), ['לבנה', 'חומה']);
  assert.equal(sole.moveDetails.items.length, 1);
});

test('a mismatched total, prior physical details or photo never transfer to arbitrary new units', () => {
  const old = local(createLead(), 'שני מקררים').lead;
  const first = old.moveDetails.items[0];
  for (const change of [{ quantity: 3 }, { dimensions: { width: 70, height: null, depth: null } },
    { photoStatus: 'NOT_AVAILABLE' as const }, { requiresAssembly: false }, { description: 'לבדיקה' }]) {
    const lead = structuredClone(old);
    lead.moveDetails.items[0] = { ...first, ...change };
    assert.deepEqual(local(lead, 'שני מקררים, אחד גדול ואחד קטן').lead.moveDetails, lead.moveDetails);
  }
});

test('adding a distinct unit never edits the existing dresser or merges group-level data into it', async () => {
  const initial = local(createLead(), 'שידה לבנה אחת').lead;
  initial.moveDetails.items[0].dimensions.height = 105;
  const text = 'תוסיפו עוד שידה חומה';
  const result = await send(initial, text, { extractor: () => ({ moveDetails: {
    items: [{ type: 'dresser', quantity: 2, dimensions: { height: 50 } }],
  } }) });
  const [original, added] = result.lead.moveDetails.items;
  assert.deepEqual(original, initial.moveDetails.items[0]);
  assert.deepEqual([added.quantity, added.description, added.dimensions.height], [1, 'חומה', null]);
  assert.deepEqual(local(result.lead, text).lead.moveDetails, result.lead.moveDetails);
  for (const unclear of ['תוסיפו עוד שידה', 'תוסיפו עוד שידה לבנה', 'תוסיפו עוד שידה חומה או שחורה']) {
    assert.deepEqual(local(initial, unclear).lead.moveDetails, initial.moveDetails);
  }
});
