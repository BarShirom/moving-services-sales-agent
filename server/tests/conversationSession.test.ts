import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { createApp } from '../src/app.js';
import { getDemoLimits } from '../src/config/demoLimits.js';
import type { OwnerSnapshot } from '../src/demo/ownerTypes.js';
import { DemoProtection } from '../src/demo/protection.js';
import { DemoSessionStore } from '../src/demo/sessions.js';
import type { DemoSnapshot } from '../src/demo/types.js';
import type { MessageExtractor } from '../src/domain/conversation/processCustomerMessage.js';
import { createMoveItem } from '../src/domain/createMoveItem.js';
import { evaluateRequirements } from '../src/domain/requirements/evaluateRequirements.js';
import { browser } from './browser.js';

async function conversation(t: TestContext, extractor: MessageExtractor,
  options: { sessionStore?: DemoSessionStore; protection?: DemoProtection } = {}) {
  const server = createApp({ ...options, extractor, now: () => new Date('2026-12-17T10:00:00Z') }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/demo`;
  const visit = browser();
  const owner = async () => {
    const response = await visit(root + '/owner');
    assert.equal(response.status, 200);
    return await response.json() as OwnerSnapshot;
  };
  await owner();
  const post = (path: string, body: unknown) => visit(root + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const send = async (message: string) => {
    const response = await post('/message', { message });
    assert.equal(response.status, 200, message);
    return await response.json() as DemoSnapshot;
  };
  return { send, owner, post };
}

const pickup = { address: 'רחוב דוגמה א 11', city: 'תל אביב', floor: 3, elevator: false };
const dropoff = { address: 'רחוב דוגמה ב 22', city: 'תל אביב', floor: 4, elevator: true };
const route = { pickup, dropoff, requestedDate: '2027-01-05' };
const fridge = { type: 'refrigerator', quantity: 1 } as const;
const opening = 'היי, צריך העברה מרחוב דוגמה א 11 לרחוב דוגמה ב 22. מכונת כביסה, מקרר, טלוויה ועשרה ארגזים';
const correction = 'מקרר רגיל, ואגב טעיתי, באיסוף קומה 2';

// Anonymized reconstruction with fictional addresses. Only the compound facts below are supplied by the fixture.
test('HTTP reconstruction keeps both endpoints, clarifies size, and requires a manual total for a confirmed TV', async t => {
  const app = await conversation(t, ({ text, referenceDate }) => {
    assert.equal(referenceDate, '2026-12-17');
    if (text === opening) return { moveDetails: {
      pickup: { address: pickup.address }, dropoff: { address: dropoff.address },
      items: [{ type: 'washing_machine' }, { type: 'refrigerator' }, { type: 'box', quantity: 10 }],
    } };
    if (text === 'תל אביב קומה 3') return { moveDetails: { pickup: { city: pickup.city, floor: 3 } } };
    if (text === 'בתל אביב בקומה 4 עם מעלית') return { moveDetails: { dropoff: { city: dropoff.city, floor: 4, elevator: true } } };
    return {};
  });

  const first = await app.send(opening);
  assert.deepEqual(first.lead.conversation?.possibleItems, ['television']);
  assert.deepEqual(first.nextQuestion?.requirements, [{ id: 'pickup.city' }, { id: 'pickup.floor' }]);
  const partial = await app.send('תל אביב קומה 3');
  assert.deepEqual(partial.nextQuestion?.requirements, [{ id: 'pickup.elevator' }]);
  assert.deepEqual(partial.lead.moveDetails.dropoff, { address: dropoff.address, city: null, floor: null, elevator: null });
  assert.deepEqual((await app.send('לא')).lead.moveDetails.pickup, pickup);
  const endpoints = await app.send('בתל אביב בקומה 4 עם מעלית');
  assert.deepEqual(endpoints.nextQuestion?.requirements, [{ id: 'requestedDate' }]);
  const size = await app.send('05/01');
  assert.equal(size.lead.moveDetails.requestedDate, route.requestedDate);
  assert.deepEqual(size.nextQuestion?.requirements, [{ id: 'item.size', itemIndex: 1 }]);
  const clarify = await app.send('בינוני');
  assert.match(clarify.responseText, /בינוני.*רגיל/);
  assert.equal(clarify.lead.moveDetails.items[1].sizeCategory, null);
  assert.equal((await app.owner()).actions.adjust, false);
  const confirmed = await app.send('כן');
  assert.equal(confirmed.lead.moveDetails.items[1].sizeCategory, 'REGULAR');
  assert.deepEqual(confirmed.nextQuestion?.requirements, [{ id: 'item.photo', itemIndex: 1 }]);
  assert.equal(confirmed.quote, undefined);

  const inclusion = await app.send('אין לי תמונה כרגע');
  assert.match(inclusion.nextQuestion!.text, /טלוויזיה/);
  assert.deepEqual(inclusion.nextQuestion!.requirements, [{ id: 'item.inclusion' }]);
  assert.equal(inclusion.requirements.readyForPricing, false);
  assert.equal(inclusion.lead.status, 'COLLECTING_INFORMATION');
  const pending = await app.owner();
  assert.deepEqual(pending.customer.lead.conversation?.possibleItems, ['television']);
  assert.equal(pending.actions.adjust, false);
  const included = await app.send('כן');
  assert.equal(included.quote, undefined);
  assert.deepEqual(included.lead.moveDetails.pickup, pickup);
  assert.deepEqual(included.lead.moveDetails.dropoff, dropoff);
  assert.deepEqual(included.lead.moveDetails.items.map(item => item.type), ['washing_machine', 'refrigerator', 'box', 'television']);
  assert.equal(included.lead.moveDetails.items[2].quantity, 10);
  assert.ok(included.requirements.missingRequired.some(r => r.id === 'item.support' && r.itemIndex === 3));

  const review = await app.owner();
  const price = review.pricingEvaluation!;
  assert.equal(price.completeness, 'PARTIAL_RECOMMENDATION');
  assert.ok(price.omittedComponents.some(c => c.code === 'UNSUPPORTED_ITEM' && c.itemIndex === 3));
  assert.equal(price.suggestedAmount, 425, '350 fridge + 75 boxes. No invented washer quantity or TV tariff.');
  assert.equal(included.lead.moveDetails.items[0].quantity, null);
  assert.equal(review.actions.approve, false);
  assert.deepEqual(review.pendingPhotoItemIndices, [1]);
  const decision = { action: 'ADJUST_PRICE', leadId: included.lead.id, revision: review.revision,
    pricingEvaluationId: price.id, amount: 1400, scopeConfirmed: true, omittedCostsAcknowledged: true, reviewedPhotoItemIndices: [1] };
  assert.equal((await app.post('/owner/action', { ...decision, omittedCostsAcknowledged: false })).status, 409);
  assert.equal((await app.post('/owner/action', { ...decision, reviewedPhotoItemIndices: [] })).status, 409);
  assert.deepEqual(await app.owner(), review);
  assert.equal((await app.post('/owner/action', decision)).status, 200);
  const sent = await app.owner();
  const quote = sent.currentQuote!;
  assert.equal(quote.status, 'SENT');
  assert.equal(quote.scope.items[3].type, 'television');
  const acceptance = { message: 'כן', quoteId: quote.id, quoteVersion: quote.version };
  assert.equal((await app.post('/message', { ...acceptance, quoteVersion: quote.version + 1 })).status, 409);
  assert.deepEqual(await app.owner(), sent);
  assert.equal((await app.post('/message', acceptance)).status, 200);
  const won = await app.owner();
  assert.equal(won.currentQuote?.status, 'ACCEPTED');
  assert.equal(won.coordinationSummary?.status, 'PENDING');
  assert.equal(won.coordinationSummary?.acceptedAmount, 1400);
  assert.deepEqual(won.pricingEvaluation, price);
});

test('an unresolved retry defers just the city from a grouped pickup question and keeps it missing across turns', async t => {
  const app = await conversation(t, ({ text }) => {
    if (text === 'מקרר, האיסוף מקומה 3 בלי מעלית') return { moveDetails: { items: [fridge], pickup: { floor: 3, elevator: false } } };
    if (text === pickup.address) return { moveDetails: { pickup: { address: pickup.address } } };
    return {};
  });
  const first = await app.send('מקרר, האיסוף מקומה 3 בלי מעלית');
  assert.deepEqual(first.nextQuestion?.requirements, [{ id: 'pickup.city' }, { id: 'pickup.address' }]);
  const retry = await app.send('לא הבנתי');
  assert.deepEqual(retry.nextQuestion?.requirements, [{ id: 'pickup.city' }]);
  const paused = await app.send('עדיין לא ברור לי');
  assert.deepEqual(paused.nextQuestion?.requirements, [{ id: 'pickup.address' }]);
  const updated = await app.send(pickup.address);
  assert.deepEqual(updated.lead.moveDetails.pickup, { ...pickup, city: null });
  assert.ok(updated.requirements.missingRequired.some(r => r.id === 'pickup.city'));
  assert.ok(updated.lead.conversation?.deferred.some(r => r.id === 'pickup.city'));
  assert.equal(updated.nextQuestion?.requirements[0].id, 'dropoff.city');
  assert.equal((await app.owner()).actions.adjust, false);
});

const trip = 'בתל אביב מרחוב דוגמה א 11 קומה 3 בלי מעלית לרחוב דוגמה ב 22 קומה 4 עם מעלית, בתאריך 5/1/2027';
const intake = 'מקרר אחד ' + trip;
const seed = { moveDetails: { ...route, items: [fridge] } };

test('a deferred TV inclusion stays visible and blocks pricing until the customer returns and excludes it', async t => {
  const app = await conversation(t, ({ text }) => text.startsWith('עשרה ארגזים')
    ? { moveDetails: { ...route, items: [{ type: 'box', quantity: 10 }] } }
    : {});
  const pending = await app.send('עשרה ארגזים ואולי טלוויזיה ' + trip);
  assert.match(pending.nextQuestion!.text, /טלוויזיה/);
  await app.send('אני לא בטוח כרגע');
  const deferred = await app.owner();
  assert.deepEqual(deferred.customer.lead.conversation?.deferredItems, ['television']);
  assert.equal(deferred.actions.recalculate, false);
  assert.equal(deferred.actions.adjust, false);
  const resumed = await app.send('בדקתי לגבי הטלוויזיה');
  assert.match(resumed.nextQuestion!.text, /טלוויזיה/);
  const declined = await app.send('לא');
  assert.deepEqual(declined.lead.moveDetails.items.map(item => item.type), ['box']);
  assert.ok(!declined.lead.conversation?.possibleItems.length);
  assert.equal(declined.quote, undefined);
  assert.equal((await app.owner()).actions.adjust, true);
});

test('a repeated description defers the size without inventing a category or losing the next compound correction', async t => {
  const app = await conversation(t, ({ text }) => {
    if (text === intake) return seed;
    if (text === correction) return { moveDetails: { pickup: { floor: 2 }, items: [{ ...fridge, sizeCategory: 'REGULAR' }] } };
    return {};
  });
  const size = await app.send(intake);
  const clarify = await app.send('גודל בינוני');
  assert.match(clarify.responseText, /בינוני.*רגיל/);
  const deferred = await app.send('גודל בינוני');
  assert.notEqual(deferred.responseText, clarify.responseText);
  assert.notEqual(deferred.nextQuestion?.text, size.nextQuestion?.text);
  assert.equal(deferred.lead.moveDetails.items[0].sizeCategory, null);
  assert.ok(deferred.requirements.missingRequired.some(r => r.id === 'item.size' && r.itemIndex === 0));
  assert.equal(deferred.requirements.readyForPricing, false);
  assert.ok(deferred.lead.conversation?.deferred.some(r => r.id === 'item.size' && r.itemIndex === 0));
  const changed = await app.send(correction);
  assert.deepEqual(changed.lead.moveDetails.pickup, { ...pickup, floor: 2 });
  assert.deepEqual(changed.lead.moveDetails.dropoff, dropoff);
  assert.equal(changed.lead.moveDetails.items[0].sizeCategory, 'REGULAR');
  assert.ok(!changed.lead.conversation?.deferred.some(r => r.id === 'item.size'));
  assert.equal((await app.owner()).currentQuote, null);
});

test('provider failure is atomic; correction and reset each retire an active size confirmation', async t => {
  const app = await conversation(t, ({ text }) => {
    if (text === intake) return seed;
    if (text === correction) throw new Error('Injected extraction failure');
    if (text === 'טעיתי, זה מקרר גדול') return { moveDetails: { items: [{ ...fridge, sizeCategory: 'LARGE' }] } };
    return {};
  });
  await app.send(intake);
  await app.send('בינוני');
  const before = await app.owner();
  assert.equal((await app.post('/message', { message: correction })).status, 502);
  assert.deepEqual(await app.owner(), before);
  const corrected = await app.send('טעיתי, זה מקרר גדול');
  assert.equal(corrected.lead.moveDetails.items[0].sizeCategory, 'LARGE');
  assert.equal((await app.send('כן')).lead.moveDetails.items[0].sizeCategory, 'LARGE');

  assert.equal((await app.post('/reset', {})).status, 200);
  await app.send(intake);
  const again = await app.send('בינוני');
  assert.match(again.responseText, /בינוני.*רגיל/);
  assert.equal((await app.post('/reset', {})).status, 200);
  const fresh = await app.send('כן');
  assert.notEqual(fresh.lead.id, again.lead.id);
  assert.deepEqual(fresh.lead.moveDetails.items, []);
  assert.equal(fresh.quote, undefined);
});

test('a compound answer cannot bypass extraction admission or consume the pending size question on refusal', async t => {
  const protection = new DemoProtection({ ...getDemoLimits({}), sessionAI: 1 });
  const app = await conversation(t, () => seed, { protection });
  await app.send(intake);
  await app.send('בינוני');
  const before = await app.owner();
  const denied = await app.post('/message', { message: correction });
  assert.equal(denied.status, 429);
  assert.equal((await denied.json() as { error: { code: string } }).error.code, 'AI_RATE_LIMITED');
  assert.deepEqual(await app.owner(), before);
  const confirmed = await app.send('כן');
  assert.equal(confirmed.lead.moveDetails.items[0].sizeCategory, 'REGULAR');
  assert.deepEqual(confirmed.lead.moveDetails.pickup, pickup);
  assert.equal(protection.snapshot().dailyAIRequests, 1);
});

// Extraction normally coalesces patches by type. Seed two distinct rows to exercise this separate ambiguity.
class TwoFridgeStore extends DemoSessionStore {
  override create() {
    const entry = super.create();
    const customer = entry.session.state.customer;
    customer.lead.moveDetails.items = [createMoveItem('refrigerator'), createMoveItem('refrigerator')];
    customer.requirements = evaluateRequirements(customer.lead);
    customer.nextQuestion = customer.requirements.nextQuestion;
    return entry;
  }
}

for (const separate of [true, false]) {
  test('ambiguous size keeps ' + (separate ? 'separate refrigerators' : 'a pair of refrigerators') + ' unresolved', async t => {
    const two = 'שני מקררים ' + trip;
    const uncertain = 'אולי בינוני או גדול, ובאיסוף התכוונתי לקומה 2';
    const app = await conversation(t, ({ text }) => {
      if (text === two) return { moveDetails: { ...route, items: separate ? [] : [{ ...fridge, quantity: 2 }] } };
      // Simulate a validly shaped but unjustified category alongside a real correction.
      if (text === uncertain) return { moveDetails: { pickup: { floor: 2 }, items: [{ type: 'refrigerator', sizeCategory: 'REGULAR' }] } };
      return {};
    }, { sessionStore: separate ? new TwoFridgeStore() : new DemoSessionStore() });
    const initial = await app.send(two);
    assert.equal(initial.lead.moveDetails.items.length, separate ? 2 : 1);
    for (const message of [uncertain, 'בינוני', 'כן', 'קטן']) {
      const answer = await app.send(message);
      assert.equal(answer.lead.moveDetails.pickup.floor, 2);
      assert.ok(answer.lead.moveDetails.items.every(item => item.sizeCategory === null));
      assert.equal(answer.requirements.readyForPricing, false);
      assert.equal(answer.quote, undefined);
    }
  });
}

for (const accepted of [false, true]) {
  test('a newly mentioned TV requires review of ' + (accepted ? 'accepted scope' : 'a pending quote'), async t => {
    const app = await conversation(t, () => ({}));
    const initial = await app.owner();
    const sample = await app.post('/owner/sample', { leadId: initial.customer.lead.id, revision: initial.revision });
    assert.equal(sample.status, 200);
    const review = await app.owner();
    assert.equal((await app.post('/owner/action', {
      action: 'APPROVE', leadId: review.customer.lead.id, revision: review.revision,
      pricingEvaluationId: review.pricingEvaluation!.id, reviewedPhotoItemIndices: review.pendingPhotoItemIndices,
    })).status, 200);
    const quote = (await app.owner()).currentQuote!;
    const yes = { message: 'כן', quoteId: quote.id, quoteVersion: quote.version };
    if (accepted) assert.equal((await app.post('/message', yes)).status, 200);
    await app.send('נזכרתי, יש גם טלוויזיה');
    const changed = await app.owner();
    assert.deepEqual(changed.currentQuote?.scope, quote.scope);
    if (accepted) {
      assert.equal(changed.coordinationSummary?.status, 'REVIEW_REQUIRED');
      assert.equal(changed.currentQuote?.status, 'ACCEPTED');
      assert.equal(changed.customer.lead.status, 'HUMAN_HANDOFF');
    } else {
      assert.equal(changed.currentQuote?.status, 'INVALIDATED');
      assert.equal(changed.pricingStale, true);
      // A stale tab cannot implicitly confirm the new TV question either.
      const reply = await app.post('/message', yes);
      assert.equal(reply.status, 409);
      const after = await app.owner();
      assert.deepEqual(after, changed);
      assert.equal(after.currentQuote?.acceptance, null);
      assert.equal(after.coordinationSummary, null);
    }
  });
}
