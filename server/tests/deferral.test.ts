import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLead } from '../src/domain/createLead.js';
import { createMoveItem } from '../src/domain/createMoveItem.js';
import { processCustomerMessageWithExtractor as processTurn } from '../src/domain/conversation/processCustomerMessage.js';
import { evaluateRequirements } from '../src/domain/requirements/evaluateRequirements.js';
import type { ExtractionResult } from '../src/domain/extraction/types.js';

function setup() {
  const lead = createLead();
  lead.moveDetails.items = [{ ...createMoveItem('box'), quantity: 4 }];
  lead.moveDetails.pickup = { city: 'חדרה', address: null, floor: null, elevator: null };
  lead.moveDetails.dropoff = { city: 'נתניה', address: null, floor: null, elevator: null };
  return lead;
}

function chat(lead = setup()) {
  let question = evaluateRequirements(lead).nextQuestion;
  return async (text: string, fixture: ExtractionResult = {}, local = false) => {
    const result = await processTurn(lead, text, { lastQuestion: question ?? undefined, referenceDate: '2027-02-08',
      extractor: () => local ? assert.fail('context-only deferral does not need a model') : fixture });
    lead = result.lead;
    question = result.nextQuestion;
    return result;
  };
}

test('delaying the pickup address keeps access, a callback and other known facts even when extraction misses deferral', async () => {
  const send = chat();
  const turn = await send('את הכתובת בחדרה עוד אין לי, אברר אצל השוכר בערב. איסוף מקומה 4, יש מעלית. אשמח שתחזרו אליי על אריזה', {
    moveDetails: { pickup: { floor: 4, elevator: true } },
    intents: [{ kind: 'callback', item: null, evidence: 'אשמח שתחזרו אליי' }, { kind: 'service', item: null, evidence: 'אריזה' }],
  });
  assert.deepEqual(turn.lead.conversation?.deferred, [{ id: 'pickup.address' }]);
  assert.equal(turn.lead.conversation?.callbackRequested, true);
  assert.ok(turn.requirements.missingRequired.some(r => r.id === 'pickup.address'));
  assert.equal(turn.requirements.readyForPricing, false);
  assert.equal(turn.nextQuestion?.requirements[0].id, 'dropoff.address');
  assert.match(turn.acknowledgement!, /כתובת האיסוף.*בהמשך/);
  const later = await send('מצאתי את הכתובת בחדרה, דרך הפרחים 9', { moveDetails: { pickup: { address: 'דרך הפרחים 9' } } });
  assert.deepEqual(later.lead.moveDetails.pickup, { city: 'חדרה', address: 'דרך הפרחים 9', floor: 4, elevator: true });
  assert.deepEqual(later.lead.conversation?.deferred, []);
});

test('a named detail is deferred independently of the grouped question and a second delayed topic', async () => {
  const send = chat();
  const turn = await send('כתובת האיסוף אשלח אחר כך! לגבי התאריך צריך לשאול את השותף. ליד הבית יש מעלית.', {
    moveDetails: { pickup: { elevator: true } },
  });
  assert.deepEqual(turn.lead.conversation?.deferred, [{ id: 'pickup.address' }, { id: 'requestedDate' }]);
  assert.deepEqual(turn.nextQuestion?.requirements, [{ id: 'pickup.floor' }]);
  const floor = await send('2', {}, true);
  assert.equal(floor.lead.moveDetails.pickup.floor, 2);
  assert.equal(floor.nextQuestion?.requirements[0].id, 'dropoff.address');
  const changed = await send('התאריך נסגר ל-12.02', { moveDetails: { requestedDate: '2027-02-12' } });
  assert.deepEqual(changed.lead.conversation?.deferred, [{ id: 'pickup.address' }]);
  assert.equal(changed.lead.moveDetails.pickup.elevator, true);
});

for (const text of ['אבדוק בערב', 'עדיין לא בטוחה', 'אין לי כרגע', 'אני לא זוכר עכשיו', 'אשלח את הכתובת בהמשך', 'צריכה לשאול מישהו']) {
  test('context-only reply postpones precisely the active question without extraction • ' + text, async () => {
    const lead = setup();
    lead.moveDetails.pickup.floor = 3;
    lead.moveDetails.pickup.elevator = true;
    const result = await chat(lead)(text, {}, true);
    assert.deepEqual(result.lead.conversation?.deferred, [{ id: 'pickup.address' }]);
    assert.equal(result.nextQuestion?.requirements[0].id, 'dropoff.address');
    assert.deepEqual(result.lead.moveDetails, lead.moveDetails);
  });
}

test('a later check is not a requested move date, including with overconfident date output', async () => {
  const send = chat();
  const turn = await send('אברר את התאריך מחר עם אחי. הקומה בחדרה היא 7', {
    moveDetails: { requestedDate: '2027-02-09', pickup: { floor: 7 } },
  });
  assert.equal(turn.lead.moveDetails.requestedDate, null);
  assert.equal(turn.lead.moveDetails.pickup.floor, 7);
  assert.deepEqual(turn.lead.conversation?.deferred, [{ id: 'requestedDate' }]);
  assert.doesNotMatch(turn.responseText, /09.02.2027/);
});

test('a promised address stays missing despite an invented address, and no elevator remains a fact', async () => {
  const turn = await chat()('אין לי מעלית ואת כתובת האיסוף אשלח מחר', {
    moveDetails: { pickup: { elevator: false, address: 'לא ידוע 1' }, requestedDate: '2027-02-09' },
  });
  assert.deepEqual(turn.lead.conversation?.deferred, [{ id: 'pickup.address' }]);
  assert.deepEqual(turn.lead.moveDetails.pickup, { city: 'חדרה', address: null, elevator: false, floor: null });
  assert.equal(turn.lead.moveDetails.requestedDate, null);
  assert.deepEqual(turn.nextQuestion?.requirements, [{ id: 'pickup.floor' }]);
  const onlyAccess = await chat()('אין לי מעלית', {
    moveDetails: { pickup: { elevator: false } },
    intents: [{ kind: 'defer', item: null, evidence: 'אין לי מעלית' }],
  });
  assert.ok(!onlyAccess.lead.conversation?.deferred.length);
  assert.equal(onlyAccess.nextQuestion?.requirements[0].id, 'pickup.address');
});

test('a date supplied after a delay in the same turn wins over that delay', async () => {
  const turn = await chat()('התאריך עדיין לא סופי. בעצם קיבלתי אישור לעבור ב-19.02', {
    moveDetails: { requestedDate: '2027-02-19' },
  });
  assert.equal(turn.lead.moveDetails.requestedDate, '2027-02-19');
  assert.ok(!turn.lead.conversation?.deferred.length);
});

test('a real move date remains distinct from a promised photo and a photo is not marked refused', async () => {
  const lead = setup();
  lead.moveDetails.items = [{ ...createMoveItem('refrigerator'), sizeCategory: 'LARGE' }];
  const turn = await chat(lead)('אצלם את המקרר כשאחזור הביתה. נעבור ב-19.02', {
    moveDetails: { requestedDate: '2027-02-19', items: [{ type: 'refrigerator', photoStatus: 'NOT_AVAILABLE' }] },
  });
  assert.deepEqual(turn.lead.conversation?.deferred, [{ id: 'item.photo', itemIndex: 0 }]);
  assert.equal(turn.lead.moveDetails.requestedDate, '2027-02-19');
  assert.equal(turn.lead.moveDetails.items[0].photoStatus, 'REQUIRED');
  assert.ok(turn.requirements.pendingReview.some(ref => ref.id === 'item.photo'));
  assert.match(turn.responseText, /אין אפשרות להעלות/);
  assert.doesNotMatch(turn.responseText, /בלי תמונה|התקבלה תמונה/);
});

test('when all useful questions are exhausted the summary names missing fields and explicit resume reopens them', async () => {
  const lead = setup();
  Object.assign(lead.moveDetails.pickup, { floor: 0, elevator: false });
  Object.assign(lead.moveDetails.dropoff, { address: 'הסיגלית 16', floor: 5, elevator: true });
  const send = chat(lead);
  const skipped = await send('אני צריכה לשאול את בעל הדירה');
  assert.deepEqual(skipped.nextQuestion?.requirements, [{ id: 'requestedDate' }]);
  const supplied = await send('15/2', {}, true);
  assert.equal(supplied.nextQuestion, null);
  assert.match(supplied.responseText, /נשאר להשלים את כתובת האיסוף/);
  assert.equal(supplied.requirements.readyForPricing, false);
  const waiting = await send('תודה');
  assert.equal(waiting.nextQuestion, null);
  const resume = await send('מה עוד חסר?');
  assert.deepEqual(resume.nextQuestion?.requirements, [{ id: 'pickup.address' }]);
  assert.deepEqual(resume.lead.moveDetails, supplied.lead.moveDetails);
});

test('a deferral explicitly about the destination does not skip the pickup question', async () => {
  const turn = await chat()('לגבי הכתובת ביעד, אותה אשלים בהמשך. באיסוף קומה 4 עם מעלית', {
    moveDetails: { pickup: { floor: 4, elevator: true } },
    intents: [{ kind: 'defer', item: null, evidence: 'לגבי הכתובת ביעד, אותה אשלים בהמשך' }],
  });
  assert.deepEqual(turn.lead.conversation?.deferred, [{ id: 'dropoff.address' }]);
  assert.deepEqual(turn.nextQuestion?.requirements, [{ id: 'pickup.address' }]);
});

test('a negated delay and an unrelated uncertainty do not suppress the next question', async () => {
  for (const text of ['אני לא רוצה לדחות את הכתובת', 'לא בטוח לגבי שידה נוספת', 'אני לא יודעת מה מזג האוויר שם']) {
    const result = await chat()(text);
    assert.ok(!result.lead.conversation?.deferred.length, text);
    assert.equal(result.nextQuestion?.requirements[0].id, 'pickup.address', text);
  }
});

test('when deferring a photo for one fridge another fridge can still be reviewed', async () => {
  const lead = setup();
  Object.assign(lead.moveDetails.pickup, { address: 'הניצן 17', floor: 1, elevator: false });
  Object.assign(lead.moveDetails.dropoff, { address: 'הסיגלית 16', floor: 5, elevator: true });
  lead.moveDetails.requestedDate = '2027-03-01';
  lead.moveDetails.items = ['REGULAR', 'LARGE'].map(sizeCategory => ({ ...createMoveItem('refrigerator'), sizeCategory }));
  const result = await chat(lead)('אשלח תמונה כשאגיע הביתה');
  assert.deepEqual(result.lead.conversation?.deferred, [{ id: 'item.photo', itemIndex: 0 }]);
  assert.deepEqual(result.nextQuestion?.requirements, [{ id: 'item.photo', itemIndex: 1 }]);
  assert.equal(result.requirements.pendingReview.length, 2);
});

function partialRoute() {
  const lead = setup();
  Object.assign(lead.moveDetails.pickup, { address: 'הגפן', floor: 2, elevator: true });
  Object.assign(lead.moveDetails.dropoff, { address: 'הברוש', floor: 4, elevator: false });
  lead.moveDetails.requestedDate = '2027-02-19';
  return lead;
}

for (const text of [
  'את מספר הבית באיסוף אשלים בהמשך, בפריקה זה 14',
  'את מספר הבית באיסוף אשלים בהמשך ובפריקה זה 14',
  'את מספר הבית באיסוף אבדוק מאוחר יותר אבל בפריקה זה 14',
  'בפריקה זה 14. את המספר בית באיסוף אברר מחר',
]) {
  test('one house number remains deferred while the other is supplied • ' + text, async () => {
    const send = chat(partialRoute());
    const waiting = await send(text, { moveDetails: { pickup: { address: '14' }, dropoff: { address: '14' } } });
    assert.equal(waiting.lead.moveDetails.pickup.address, 'הגפן');
    assert.equal(waiting.lead.moveDetails.dropoff.address, 'הברוש 14');
    assert.deepEqual(waiting.lead.conversation?.deferred, [{ id: 'pickup.houseNumber' }]);
    assert.deepEqual(waiting.requirements.missingRequired.map(r => r.id), ['pickup.houseNumber']);
    assert.equal(waiting.requirements.readyForPricing, false);
    assert.equal(waiting.nextQuestion, null);
    assert.match(waiting.responseText, /מספר הבית באיסוף.*בהמשך/u);
    const separate = await send('בפריקה המספר הוא 18', {
      moveDetails: { pickup: { address: 'הגפן 18' }, dropoff: { address: 'הברוש 18' } },
    });
    assert.equal(separate.lead.moveDetails.pickup.address, 'הגפן');
    assert.deepEqual(separate.lead.conversation?.deferred, [{ id: 'pickup.houseNumber' }]);
    const later = await send('ביררתי, זה הגפן 9', { moveDetails: { pickup: { address: 'הגפן 9' } } });
    assert.equal(later.lead.moveDetails.pickup.address, 'הגפן 9');
    assert.equal(later.lead.moveDetails.dropoff.address, 'הברוש 18');
    assert.ok(!later.lead.conversation?.deferred.length);
    assert.equal(later.requirements.readyForPricing, true);
  });
}

test('a pending dropoff number cannot come from the pickup street, another floor or an unsupported patch', async () => {
  const lead = partialRoute();
  lead.moveDetails.dropoff.address = null;
  const send = chat(lead);
  const first = await send('את מספר הבית בפריקה אשלח יותר מאוחר, הרחוב הוא הברוש. האיסוף בהגפן 5', {
    moveDetails: { pickup: { address: 'הגפן 5' }, dropoff: { address: 'הברוש' } },
  });
  assert.equal(first.lead.moveDetails.dropoff.address, 'הברוש');
  assert.deepEqual(first.lead.conversation?.deferred, [{ id: 'dropoff.houseNumber' }]);
  assert.match(first.responseText, /מספר הבית בפריקה/u);
  for (const input of ['באיסוף זה הברוש 8', 'בפריקה קומה 8', 'אולי זה הברוש 8', 'זה הברוש 80', 'עדיין לא יודע']) {
    const turn = await send(input, { moveDetails: { dropoff: { address: 'הברוש 8' } } });
    assert.equal(turn.lead.moveDetails.dropoff.address, 'הברוש', input);
    assert.equal(turn.requirements.readyForPricing, false);
  }
  const resumed = await send('מה עוד חסר?');
  assert.deepEqual(resumed.nextQuestion?.requirements, [{ id: 'dropoff.houseNumber' }]);
  assert.equal(resumed.requirements.readyForPricing, false);
  const completed = await send('8', { moveDetails: { dropoff: { address: '8' } } });
  assert.equal(completed.lead.moveDetails.dropoff.address, 'הברוש 8');
  assert.equal(completed.requirements.readyForPricing, true);
});

test('deferring the number leaves the street, access and unrelated questions independently collectable', async () => {
  const send = chat();
  const turn = await send('מספר הבית באיסוף אבדוק בהמשך, בפריקה זה 14', {
    moveDetails: { pickup: { address: '14' }, dropoff: { address: '14' } },
  });
  assert.equal(turn.lead.moveDetails.pickup.address, null);
  assert.deepEqual(turn.lead.conversation?.deferred, [{ id: 'pickup.houseNumber' }]);
  assert.deepEqual(turn.nextQuestion?.requirements, [{ id: 'pickup.address' }, { id: 'pickup.floor' }]);
  assert.match(turn.nextQuestion!.text, /רחוב/u);
  assert.doesNotMatch(turn.nextQuestion!.text, /מספר|כתובת מדויקת/u);
  const full = await send('ביררתי, זה הדקל 14', { moveDetails: { pickup: { address: 'הדקל 14' } } });
  assert.equal(full.lead.moveDetails.pickup.address, 'הדקל 14');
  assert.ok(!full.lead.conversation?.pendingHouseNumbers?.length);
  assert.deepEqual(full.nextQuestion?.requirements, [{ id: 'pickup.floor' }, { id: 'pickup.elevator' }]);
});

test('a named number delay does not defer an unrelated pending item confirmation', async () => {
  const lead = partialRoute();
  const text = 'להעביר גם את המיטה?';
  lead.conversation = { deferred: [], possibleItems: ['bed'], deferredItems: [],
    followUp: { kind: 'inclusion', type: 'bed', text, retried: false } };
  const turn = await processTurn(lead, 'את מספר הבית באיסוף אשלים אחר כך', {
    lastQuestion: { text, requirements: [{ id: 'item.inclusion' }] }, extractor: () => ({}),
  });
  assert.deepEqual(turn.lead.conversation?.deferred, [{ id: 'pickup.houseNumber' }]);
  assert.deepEqual(turn.lead.conversation?.deferredItems, []);
  assert.deepEqual(turn.nextQuestion?.requirements, [{ id: 'item.inclusion' }]);
  const unrelated = await processTurn(turn.lead, 'את התאריך אשלח מחר', {
    lastQuestion: turn.nextQuestion!, extractor: () => ({}),
  });
  assert.deepEqual(unrelated.lead.conversation?.deferredItems, []);
  assert.deepEqual(unrelated.nextQuestion?.requirements, [{ id: 'item.inclusion' }]);
});

for (const input of ['בפריקה, 14', 'הקומה באיסוף 14']) {
  test('even a sole pending pickup number does not license a different number • ' + input, async () => {
    const send = chat(partialRoute());
    await send('את מספר הבית באיסוף אשלח מאוחר יותר');
    const resumed = await send('מה עוד חסר?');
    assert.deepEqual(resumed.nextQuestion?.requirements, [{ id: 'pickup.houseNumber' }]);
    const turn = await send(input, { moveDetails: { pickup: { address: '14' } } });
    assert.equal(turn.lead.moveDetails.pickup.address, 'הגפן');
    assert.equal(turn.requirements.readyForPricing, false);
    assert.deepEqual(turn.nextQuestion?.requirements, [{ id: 'pickup.houseNumber' }]);
    const complete = await send('מספר הבית באיסוף הוא 17', { moveDetails: { pickup: { address: '17' } } });
    assert.equal(complete.lead.moveDetails.pickup.address, 'הגפן 17');
    assert.equal(complete.requirements.readyForPricing, true);
  });
}

test('a known dropoff number alone cannot satisfy the street, and a later street completes that address', async () => {
  const lead = partialRoute();
  lead.moveDetails.dropoff.address = null;
  const send = chat(lead);
  const waiting = await send('מספר הבית באיסוף אבדוק בהמשך, בפריקה זה 14', {
    moveDetails: { pickup: { address: '14' }, dropoff: { address: '14' } },
  });
  assert.equal(waiting.lead.moveDetails.dropoff.address, '14');
  assert.deepEqual(waiting.requirements.missingRequired.map(r => r.id), ['pickup.houseNumber', 'dropoff.address']);
  assert.deepEqual(waiting.nextQuestion?.requirements, [{ id: 'dropoff.address' }]);
  assert.match(waiting.nextQuestion!.text, /רחוב/u);
  assert.doesNotMatch(waiting.nextQuestion!.text, /מספר/u);
  const pickup = await send('ביררתי זה הגפן 11', {
    moveDetails: { pickup: { address: 'הגפן 11' }, dropoff: { address: 'הגפן 11' } },
  });
  assert.equal(pickup.lead.moveDetails.dropoff.address, '14');
  assert.equal(pickup.requirements.readyForPricing, false);
  assert.deepEqual(pickup.requirements.missingRequired.map(r => r.id), ['dropoff.address']);
  assert.doesNotMatch(pickup.nextQuestion!.text, /מספר/u);
  const street = await send('הרחוב הוא הברוש', { moveDetails: { dropoff: { address: 'הברוש' } } });
  assert.equal(street.lead.moveDetails.dropoff.address, 'הברוש 14');
  assert.equal(street.requirements.readyForPricing, true);
});

test('a coordinated delay postpones both the number and the floor while access stays open', async () => {
  const lead = partialRoute();
  lead.moveDetails.pickup.floor = null;
  lead.moveDetails.pickup.elevator = null;
  const turn = await chat(lead)('את מספר הבית ואת הקומה באיסוף אבדוק בערב');
  assert.deepEqual(turn.lead.conversation?.deferred, [{ id: 'pickup.houseNumber' }, { id: 'pickup.floor' }]);
  assert.deepEqual(turn.nextQuestion?.requirements, [{ id: 'pickup.elevator' }]);
});
