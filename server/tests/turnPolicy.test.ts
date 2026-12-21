import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLead } from '../src/domain/createLead.js';
import { createMoveItem } from '../src/domain/createMoveItem.js';
import { processCustomerMessageWithExtractor as processTurn } from '../src/domain/conversation/processCustomerMessage.js';
import type { ExtractionResult } from '../src/domain/extraction/types.js';
import { evaluateRequirements } from '../src/domain/requirements/evaluateRequirements.js';
import { acceptCustomerResult, freshOwnerState, ownerSnapshot } from '../src/demo/ownerWorkflow.js';

function setup() {
  const lead = createLead();
  const move = lead.moveDetails;
  move.pickup = { city: 'תל אביב', address: 'רחוב דוגמה א 11', floor: 0, elevator: null };
  move.dropoff = { city: 'חולון', address: 'רחוב דוגמה ב 22', floor: 3, elevator: null };
  move.items = [createMoveItem('refrigerator')];
  return lead;
}

// Carry only the returned lead and the actual last question. The supplied
// extractor is a test double, never an alternate response or pricing engine.
function conversation(lead = setup()) {
  let question = evaluateRequirements(lead).nextQuestion;
  return async (text: string, moveDetails?: ExtractionResult['moveDetails']) => {
    let calls = 0;
    const result = await processTurn(lead, text, { lastQuestion: question ?? undefined, referenceDate: '2026-12-17',
      extractor: () => { calls++; return moveDetails ? { moveDetails } : {}; } });
    assert.equal(calls, moveDetails ? 1 : 0, text);
    lead = result.lead;
    question = result.nextQuestion;
    return result;
  };
}

function needsSize() {
  const lead = setup();
  lead.moveDetails.pickup.elevator = false;
  lead.moveDetails.dropoff.elevator = true;
  lead.moveDetails.requestedDate = '2027-01-05';
  return lead;
}

test('independent endpoint facts, a timing choice and a price question do not close collection', async () => {
  const send = conversation();
  const access = await send('לא, רק בפריקה יש מעלית', { pickup: { elevator: false }, dropoff: { elevator: true } });
  assert.equal(access.lead.moveDetails.pickup.elevator, false);
  assert.equal(access.lead.moveDetails.dropoff.elevator, true);
  const options = await send('אפשר ביום ראשון בערב או בשני בבוקר', { requestedDate: '2026-12-20', requestedTime: '19:00' });
  assert.equal(options.lead.moveDetails.requestedDate, null);
  assert.equal(options.lead.moveDetails.requestedTime, null);
  assert.match(options.responseText, /איזה מהימים/);
  const price = await send('כמה בערך זה יעלה?', {});
  assert.match(price.responseText, /תלוי.*בעל העסק/);
  assert.doesNotMatch(price.responseText, /₪|שקלים/);
  assert.deepEqual(price.nextQuestion?.requirements, [{ id: 'requestedDate' }]);
  const date = await send('05/01');
  assert.equal(date.lead.moveDetails.requestedDate, '2027-01-05');
  assert.equal(date.lead.moveDetails.pickup.floor, 0);
});

test('access exception retains elevator existence and the unresolved carry concern', async () => {
  const send = conversation();
  const note = 'המקרר לא נכנס במעלית באיסוף';
  const result = await send('יש מעלית אבל המקרר לא נכנס', { pickup: { elevator: true }, specialAccessNotes: note });
  assert.equal(result.lead.moveDetails.pickup.elevator, true);
  assert.equal(result.lead.moveDetails.specialAccessNotes, note);
  assert.equal(result.lead.moveDetails.dropoff.elevator, null);
  assert.match(result.responseText, /גישה.*מקרר/);
  assert.equal((await send('לא')).lead.moveDetails.specialAccessNotes, note);
});

test('a deferred endpoint stays missing through later replies and can be corrected without reverting other facts', async () => {
  const send = conversation();
  const skipped = await send('אני לא זוכר, אפשר להמשיך בינתיים?', {});
  assert.deepEqual(skipped.nextQuestion?.requirements, [{ id: 'dropoff.elevator' }]);
  const changed = await send('כן');
  assert.equal(changed.lead.moveDetails.dropoff.elevator, true);
  assert.equal(changed.lead.moveDetails.pickup.elevator, null);
  assert.ok(changed.requirements.missingRequired.some(r => r.id === 'pickup.elevator' && !r.availability));
  assert.deepEqual(changed.nextQuestion?.requirements, [{ id: 'requestedDate' }]);
  const later = await send('בדקתי, אין מעלית באיסוף וההובלה ב-05/01', {
    requestedDate: '2027-01-05', pickup: { elevator: false },
  });
  assert.equal(later.lead.moveDetails.dropoff.elevator, true);
  assert.equal(later.lead.moveDetails.pickup.elevator, false);
  assert.ok(!later.lead.conversation?.deferred.length);
});

test('a negative clarification leads to alternatives, then a photo explanation and partial measurements', async () => {
  const send = conversation(needsSize());
  const standard = await send('מקרר סטנדרטי');
  assert.equal(standard.lead.moveDetails.items[0].sizeCategory, null);
  assert.match(standard.responseText, /סטנדרטי.*רגיל/);
  assert.match((await send('לא')).responseText, /קטן.*גדול/);
  const alternative = await send('ארבע דלתות');
  assert.equal(alternative.lead.moveDetails.items[0].sizeCategory, 'FOUR_DOOR');
  const why = await send('למה צריך תמונה?');
  assert.match(why.responseText, /גודל.*אין העלאת.*מידות/);
  assert.equal(why.lead.moveDetails.items[0].photoStatus, 'REQUIRED');
  const offered = await send('אין לי תמונה כרגע אבל יש לי מידות', {
    items: [{ type: 'refrigerator', photoStatus: 'NOT_AVAILABLE', dimensionsAvailable: true }],
  });
  assert.ok(!offered.nextQuestion?.requirements.some(ref => ref.id === 'item.photo'));
  const partial = await send('גובה 165, רוחב 60', {
    items: [{ type: 'refrigerator', dimensions: { height: 165, width: 60 } }],
  });
  assert.deepEqual(partial.nextQuestion?.requirements, [{ id: 'item.depth', itemIndex: 0 }]);
  const done = await send('עומק 70', { items: [{ type: 'refrigerator', dimensions: { depth: 70 } }] });
  assert.equal(done.nextQuestion, null);
  assert.equal(done.lead.moveDetails.items[0].photoStatus, 'NOT_AVAILABLE');
  assert.deepEqual(done.lead.moveDetails.items[0].dimensions, { height: 165, width: 60, depth: 70 });
});

test('a clarification can follow another unresolved answer without becoming a permanent yes target', async () => {
  const send = conversation(needsSize());
  const unknown = await send('אולי בינוני או גדול', { items: [{ type: 'refrigerator', sizeCategory: 'LARGE' }] });
  assert.equal(unknown.lead.moveDetails.items[0].sizeCategory, null);
  const again = await send('גודל בינוני');
  assert.match(again.responseText, /בינוני.*רגיל/);
  const changed = await send('טעיתי, האיסוף בקומה 2', { pickup: { floor: 2 } });
  assert.equal(changed.lead.conversation?.followUp, undefined);
  const stale = await send('כן');
  assert.equal(stale.lead.moveDetails.items[0].sizeCategory, null);
  assert.equal(stale.lead.moveDetails.pickup.floor, 2);
  assert.equal((await send('רגיל')).lead.moveDetails.items[0].sizeCategory, 'REGULAR');
});

test('a possible wardrobe is distinct from the approximate box total, even with overconfident extraction', async () => {
  const lead = needsSize();
  lead.moveDetails.items = [];
  const send = conversation(lead);
  const maybe = await send('בערך עשרה ארגזים ואולי גם ארון', {
    items: [{ type: 'box', quantity: 10 }, { type: 'wardrobe' }],
  });
  assert.deepEqual(maybe.lead.moveDetails.items.map(i => [i.type, i.quantity]), [['box', 10]]);
  assert.deepEqual(maybe.lead.conversation?.possibleItems, ['wardrobe']);
  assert.match(maybe.nextQuestion!.text, /ארון/);
  const confirmed = await send('כן');
  assert.deepEqual(confirmed.lead.moveDetails.items.map(i => i.type), ['box', 'wardrobe']);
  assert.equal(confirmed.requirements.readyForPricing, false);
  assert.ok(confirmed.requirements.missingRequired.some(r => r.id === 'item.support' && r.itemIndex === 1));
});

test('compound replies keep the correction and require separate confirmation of an informal size', async () => {
  const send = conversation(needsSize());
  const check = await send('בינוני, בעצם קומת האיסוף היא 2', {
    pickup: { floor: 2 }, items: [{ type: 'refrigerator', sizeCategory: 'REGULAR' }],
  });
  assert.equal(check.lead.moveDetails.items[0].sizeCategory, null);
  assert.equal(check.lead.moveDetails.pickup.floor, 2);
  assert.match(check.responseText, /בינוני.*רגיל/);
  const confirmed = await send('כן');
  assert.equal(confirmed.lead.moveDetails.items[0].sizeCategory, 'REGULAR');
  assert.equal(confirmed.lead.moveDetails.pickup.floor, 2);
  const changed = await send('בעצם המקרר גדול', { items: [{ type: 'refrigerator', sizeCategory: 'LARGE' }] });
  assert.match(changed.responseText, /המקרר.*גדול/);
  assert.doesNotMatch(changed.responseText, /LARGE|פריט 1/);
});

test('an explicit exclusion settles an outstanding inclusion while preserving the rest of the message', async () => {
  const send = conversation();
  const start = await send('יש אולי גם טלויזיה', {});
  assert.deepEqual(start.lead.conversation?.possibleItems, ['television']);
  const changed = await send('בלי הטלוויזיה, באיסוף יש מעלית', { pickup: { elevator: true } });
  assert.equal(changed.lead.moveDetails.pickup.elevator, true);
  assert.equal(changed.lead.moveDetails.items.length, 1);
  assert.ok(!changed.lead.conversation?.possibleItems.length);
  assert.match(changed.responseText, /לא ברשימת/);
});

test('an old-appliance inquiry creates an owner review note without adding transport or promising disposal', async () => {
  const lead = needsSize();
  lead.moveDetails.items = [{ ...createMoveItem('box'), quantity: 12 }];
  const send = conversation(lead);
  const inquiry = await send('אתם לוקחים גם את המקרר הישן?');
  assert.match(inquiry.responseText, /פינוי.*בדיקה של בעל העסק/);
  assert.doesNotMatch(inquiry.responseText, /₪|נפנה|ללא תשלום/);
  assert.deepEqual(inquiry.lead.moveDetails, lead.moveDetails);
  const next = await send('כמה זה עולה?', {});
  assert.equal(next.lead.conversation?.removalAsked, true);
  assert.match(next.responseText, /בעל העסק/);
  assert.deepEqual(next.lead.moveDetails, lead.moveDetails);
});

test('only an explicit human request stops automation, preserving a compound correction first', async () => {
  const state = freshOwnerState();
  state.customer.lead = needsSize();
  const send = conversation(state.customer.lead);
  const negated = await send('אני לא רוצה לדבר עם נציג', {});
  assert.equal(negated.lead.status, 'COLLECTING_INFORMATION');
  const request = await send('האיסוף בקומה 3, אפשר לדבר עם בעל העסק?', { pickup: { floor: 3 } });
  const next = ownerSnapshot(acceptCustomerResult(state, request));
  assert.equal(next.customer.lead.status, 'HUMAN_HANDOFF');
  assert.equal(next.customer.lead.moveDetails.pickup.floor, 3);
  assert.equal(next.customer.nextQuestion, null);
  assert.equal(next.actions.approve, false);
  assert.match(next.customer.responseText, /אינם נשלחים לנציג/);
  const direct = await conversation()('אפשר לדבר עם נציג?');
  assert.equal(direct.lead.status, 'HUMAN_HANDOFF');
});
