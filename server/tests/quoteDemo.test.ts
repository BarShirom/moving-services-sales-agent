import { browser } from './browser.js';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { quoteDemoMessages, quoteFixtureExtractor } from '../src/demo/quoteFixture.js';
import type { MessageExtractor } from '../src/domain/conversation/processCustomerMessage.js';
import type { OwnerSnapshot } from '../src/demo/ownerTypes.js';
import type { DemoSnapshot } from '../src/demo/types.js';

const fixedTime = new Date('2026-10-07T10:00:00Z');
async function api(t: TestContext, extractor: MessageExtractor = quoteFixtureExtractor) {
  const server = createApp({ extractor, now: () => fixedTime }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/demo`;
  const visit = browser();
  await visit(root.split('/api/demo')[0] + '/api/demo');
  const post = (path: string, body: unknown = {}) => visit(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const owner = async () => await (await visit(root + '/owner')).json() as OwnerSnapshot;
  const customer = async () => await (await visit(root)).json() as DemoSnapshot;
  return { post, owner, customer };
}
type Api = Awaited<ReturnType<typeof api>>;
const token = (owner: OwnerSnapshot) => ({ leadId: owner.customer.lead.id, revision: owner.revision });
const finalize = (owner: OwnerSnapshot, amount = 1200) => ({
  ...token(owner), action: 'ADJUST_PRICE', pricingEvaluationId: owner.pricingEvaluation!.id, amount,
  scopeConfirmed: true, omittedCostsAcknowledged: true, reviewedPhotoItemIndices: owner.pendingPhotoItemIndices,
  internalReason: 'החלטה פנימית סינתטית',
});
async function collect(app: Api, declinePhoto = true) {
  for (const message of [quoteDemoMessages.inventory, quoteDemoMessages.dropoff, quoteDemoMessages.date]) {
    assert.equal((await app.post('/message', { message })).status, 200);
  }
  const customer = await app.customer();
  assert.equal(customer.lead.moveDetails.requestedDate, '2026-11-08');
  assert.equal(customer.nextQuestion?.requirements[0].id, 'item.photo', 'Unsupported dresser pricing must not skip collection');
  assert.equal(customer.lead.moveDetails.pickup.floor, 2);
  assert.equal(customer.lead.moveDetails.pickup.elevator, false);
  assert.equal(customer.lead.moveDetails.dropoff.floor, 1);
  assert.equal(customer.lead.moveDetails.dropoff.elevator, false);
  if (declinePhoto) assert.equal((await app.post('/message', { message: quoteDemoMessages.photo })).status, 200);
  let owner = await app.owner();
  if (!owner.pricingEvaluation) {
    assert.equal((await app.post('/owner/pricing', token(owner))).status, 200);
    owner = await app.owner();
  }
  assert.equal(owner.pricingEvaluation?.suggestedAmount, 950);
  assert.equal(owner.pricingEvaluation?.completeness, 'PARTIAL_RECOMMENDATION');
  return owner;
}
async function sendQuote(app: Api, amount = 1200) {
  const owner = await collect(app);
  assert.equal((await app.post('/owner/action', finalize(owner, amount))).status, 200);
  return app.owner();
}

test('HTTP full flow preserves the engine subtotal, finalizes the commercial total and accepts for manual coordination', async t => {
  let providerCalls = 0;
  const app = await api(t, input => { providerCalls++; return quoteFixtureExtractor(input); });
  const initial = await collect(app);
  assert.equal(providerCalls, 2, 'Date/photo handlers and quote acceptance do not require model calls');
  assert.equal(initial.currentQuote, null);
  assert.equal(initial.actions.approve, false);
  assert.equal(initial.actions.adjust, true);
  assert.equal(initial.customer.lead.moveDetails.items[0].photoStatus, 'NOT_AVAILABLE');
  assert.equal(initial.customer.nextQuestion, null);
  assert.ok(!initial.pricingEvaluation!.reviewReasons.some(r => r.code === 'ITEM_1_SERVICES_MANUAL' || r.code === 'ITEM_1_SERVICES_UNKNOWN'));
  const response = await app.post('/owner/action', finalize(initial));
  assert.equal(response.status, 200);
  const sent = await response.json() as OwnerSnapshot;
  const quote = sent.currentQuote!;
  assert.equal(quote.approvedAmount, 1200);
  assert.equal(quote.status, 'SENT');
  assert.equal(quote.sentAt, fixedTime.toISOString());
  assert.equal(quote.scope.requestedDate, '2026-11-08');
  assert.deepEqual(sent.pricingEvaluation, initial.pricingEvaluation);
  assert.deepEqual([sent.reviews[0].suggestedAmount, sent.reviews[0].approvedAmount], [950, 1200]);
  assert.equal(sent.reviews[0].scopeVersion, quote.version);
  assert.equal(sent.reviews[0].omittedCostsAcknowledged, true);
  assert.equal(sent.reviews[0].scopeConfirmed, true);
  assert.equal(quote.ownerReviewId, sent.reviews[0].id);
  assert.equal(quote.pricingEvaluationId, initial.pricingEvaluation!.id);
  assert.deepEqual(quote.reviewedPhotoItemIndices, [0]);
  const customer = await app.customer();
  assert.equal(customer.quote?.approvedAmount, 1200);
  assert.match(customer.responseText, /1,200 ₪/);
  assert.match(customer.responseText, /לא שוריין/);
  assert.doesNotMatch(JSON.stringify(customer), /החלטה פנימית|internalReason|confidence|suggestedAmount|reviewReasons|ownerReviewId|pricingEvaluationId/);
  assert.equal(customer.lead.moveDetails.items[0].photoStatus, 'NOT_AVAILABLE');
  assert.ok(customer.requirements.pendingReview.some(r => r.id === 'item.photo' && r.status === 'MISSING'));
  assert.equal((await app.post('/message', { message: 'כן', quoteId: quote.id, quoteVersion: quote.version })).status, 200);
  const accepted = await app.owner();
  assert.equal(accepted.customer.lead.status, 'WON');
  assert.equal(accepted.currentQuote?.status, 'ACCEPTED');
  assert.deepEqual(accepted.currentQuote?.acceptance, { quoteId: quote.id, quoteVersion: quote.version, amount: 1200,
    acceptedAt: fixedTime.toISOString(), coordinationStatus: 'PENDING' });
  assert.equal(accepted.coordinationSummary?.acceptedAmount, 1200);
  assert.equal(accepted.coordinationSummary?.status, 'PENDING');
  assert.deepEqual(accepted.coordinationSummary?.scope, quote.scope);
  assert.equal(accepted.customer.nextQuestion, null);
  assert.match(accepted.customer.responseText, /1,200 ₪.*לא שוריין/);
  assert.equal(providerCalls, 2);
  const summary = structuredClone(accepted.coordinationSummary);
  for (const message of ['כן', 'מאשר', 'סגור']) {
    assert.equal((await app.post('/message', { message, quoteId: quote.id, quoteVersion: quote.version })).status, 200);
  }
  const duplicate = await app.owner();
  assert.equal(duplicate.quotes.length, 1);
  assert.equal(duplicate.reviews.length, 1);
  assert.deepEqual(duplicate.coordinationSummary, summary);
  assert.deepEqual(duplicate.currentQuote?.acceptance, accepted.currentQuote?.acceptance);
  assert.equal((await app.post('/owner/action', finalize(initial))).status, 409);
  assert.equal((await app.post('/reset')).status, 200);
  const reset = await app.owner();
  assert.equal(reset.currentQuote, null);
  assert.equal(reset.coordinationSummary, null);
  assert.deepEqual(reset.quotes, []);
  assert.deepEqual(reset.reviews, []);
  assert.equal((await app.customer()).quote, undefined);
});

test('HTTP partial subtotal cannot bypass omitted-cost, scope, photo or amount guards', async t => {
  const app = await api(t);
  const owner = await collect(app, false);
  const base = finalize(owner, 950);
  const { internalReason: _reason, amount: _amount, ...approve } = base;
  assert.equal((await app.post('/owner/action', { ...approve, action: 'APPROVE' })).status, 409);
  for (const patch of [{ scopeConfirmed: false }, { omittedCostsAcknowledged: false }, { reviewedPhotoItemIndices: [] }]) {
    assert.equal((await app.post('/owner/action', { ...base, ...patch })).status, 409);
  }
  for (const amount of [null, 0, -1, '950', 1.001, Number.MAX_VALUE]) {
    assert.equal((await app.post('/owner/action', { ...base, amount })).status, 400);
  }
  assert.deepEqual(await app.owner(), owner, 'Every rejected request leaves all business state unchanged');
  assert.equal((await app.post('/owner/action', base)).status, 200, 'The owner may intentionally finalize the same numeric subtotal');
  const sent = await app.owner();
  assert.equal(sent.currentQuote?.approvedAmount, 950);
  assert.equal(sent.customer.lead.moveDetails.items[0].photoStatus, 'REQUIRED', 'Owner acknowledgement is not photo receipt');
  assert.ok(sent.customer.requirements.pendingReview.some(r => r.id === 'item.photo' && r.status === 'MISSING'));
  assert.deepEqual(sent.currentQuote?.reviewedPhotoItemIndices, [0]);
});

test('prepared scenario and deliberate current-quote acceptance complete without extraction or repeated side effects', async t => {
  for (const message of ['מאשר', 'אני מאשר', 'מאשר את ההצעה', 'אני מאשרת את ההצעה']) await t.test(message, async t => {
    const app = await api(t, () => assert.fail('Prepared scenario, quote acceptance and repeated acceptance must not call extraction'));
    const initial = await app.owner();
    assert.equal((await app.post('/owner/sample', token(initial))).status, 200);
    const owner = await app.owner();
    assert.equal((await app.post('/owner/action', { ...token(owner), action: 'APPROVE',
      pricingEvaluationId: owner.pricingEvaluation!.id, reviewedPhotoItemIndices: owner.pendingPhotoItemIndices })).status, 200);
    const sent = await app.owner();
    const quote = sent.currentQuote!;
    const customer = await app.customer();
    assert.equal(customer.quote?.status, 'SENT', 'Reads must not accept a quote');
    assert.equal(customer.lead.status, 'QUOTE_SENT');
    assert.equal(quote.acceptance, null);
    const request = { message, quoteId: quote.id, quoteVersion: quote.version };
    for (const stale of [{ ...request, quoteId: 'old-quote' }, { ...request, quoteVersion: quote.version + 1 }]) {
      assert.equal((await app.post('/message', stale)).status, 409);
      assert.deepEqual(await app.owner(), sent);
    }
    assert.equal((await app.post('/message', request)).status, 200);
    const accepted = await app.owner();
    assert.equal(accepted.currentQuote?.status, 'ACCEPTED');
    assert.equal(accepted.customer.lead.status, 'WON');
    assert.equal(accepted.coordinationSummary?.status, 'PENDING');
    assert.equal(accepted.coordinationSummary?.acceptedAmount, 900);
    assert.equal(accepted.currentQuote?.acceptance?.quoteVersion, quote.version);
    assert.deepEqual(accepted.pricingEvaluation, sent.pricingEvaluation);
    assert.deepEqual(accepted.reviews, sent.reviews);
    assert.deepEqual(accepted.customer.lead.moveDetails, sent.customer.lead.moveDetails);
    assert.equal((await app.post('/message', request)).status, 200);
    assert.deepEqual(await app.owner(), accepted, 'Repeated deliberate approval is idempotent');
  });
});

test('negotiation stops automation and retains later messages only within the temporary demo session', async t => {
  const app = await api(t, () => assert.fail('Negotiation and stopped-session messages must not call extraction'));
  const initial = await app.owner();
  assert.equal((await app.post('/owner/sample', token(initial))).status, 200);
  const owner = await app.owner();
  assert.equal((await app.post('/owner/action', { ...token(owner), action: 'APPROVE',
    pricingEvaluationId: owner.pricingEvaluation!.id, reviewedPhotoItemIndices: owner.pendingPhotoItemIndices })).status, 200);
  assert.equal((await app.post('/message', { message: 'אפשר להוזיל?' })).status, 200);
  const stopped = await app.owner();
  assert.equal(stopped.customer.lead.status, 'HUMAN_HANDOFF');
  assert.equal(stopped.currentQuote?.acceptance, null);
  assert.equal(stopped.coordinationSummary, null);
  assert.equal(stopped.customer.nextQuestion, null);
  assert.match(stopped.customer.responseText, /האוטומציה בהדגמה נעצרה/);
  assert.match(stopped.customer.responseText, /מחוץ להדגמה/);
  assert.match(stopped.customer.responseText, /בשיחת ההדגמה הזמנית/);
  assert.match(stopped.customer.responseText, /אינם נשלחים לנציג/);
  assert.doesNotMatch(stopped.customer.responseText, /נציג יבדוק|ימשיך איתך|יחזור אליך/);
  assert.equal((await app.post('/message', { message: 'מאשר', quoteId: stopped.currentQuote!.id,
    quoteVersion: stopped.currentQuote!.version })).status, 200);
  const later = await app.owner();
  assert.equal(later.customer.lead.status, 'HUMAN_HANDOFF');
  assert.equal(later.currentQuote?.acceptance, null);
  assert.equal(later.coordinationSummary, null);
  assert.deepEqual(later.quotes, stopped.quotes);
  assert.deepEqual(later.reviews, stopped.reviews);
  assert.equal(later.customer.lead.messages.length, stopped.customer.lead.messages.length + 1);
  assert.equal(later.customer.lead.messages.at(-1)?.text, 'מאשר');
  assert.equal(later.customer.responseText, stopped.customer.responseText);
});

test('conditional acceptance changes the scope and invalidates the offer even if the extractor cannot represent the condition', async t => {
  for (const message of ['כן, אבל יש גם עוד ארון', 'כן, אבל רק אחרי 18:00', 'סגור, רק שהפריקה עכשיו בקומה 4', 'כן, בתנאי שנדבר קודם',
    'אני מאשר, אבל רק אחרי 18:00', 'מאשר את ההצעה רק אם תוסיפו ארון']) {
    await t.test(message, async t => {
      const app = await api(t, input => ['כן', 'אני מאשר, אבל רק אחרי 18:00', 'מאשר את ההצעה רק אם תוסיפו ארון'].includes(input.text)
        ? {} : quoteFixtureExtractor(input));
      const sent = await sendQuote(app);
      const quote = sent.currentQuote!;
      assert.equal((await app.post('/message', { message, quoteId: quote.id, quoteVersion: quote.version })).status, 200);
      const changed = await app.owner();
      assert.notEqual(changed.customer.lead.status, 'WON');
      assert.equal(changed.currentQuote?.status, 'INVALIDATED');
      assert.equal(changed.currentQuote?.acceptance, null);
      assert.equal(changed.coordinationSummary, null);
      assert.equal(changed.pricingStale, true);
      assert.equal((await app.post('/owner/action', finalize(sent))).status, 409);
      const retry = await app.post('/message', { message: 'כן', quoteId: quote.id, quoteVersion: quote.version });
      assert.equal(retry.status, changed.customer.lead.status === 'HUMAN_HANDOFF' || changed.customer.nextQuestion !== null ? 200 : 409);
      assert.equal((await app.owner()).currentQuote?.acceptance, null, 'An answer to a new collection question or a handoff message cannot accept the invalidated quote');
    });
  }
});

test('clarification, negation and objections cannot accept a quote or silently close the lead', async t => {
  for (const message of ['זה כולל פירוק?', 'יקר לי', 'לא', 'כן?', 'אני מאשר את ההצעה?']) await t.test(message, async t => {
    const app = await api(t);
    await sendQuote(app);
    assert.equal((await app.post('/message', { message })).status, 200);
    const current = await app.owner();
    assert.notEqual(current.customer.lead.status, 'WON');
    assert.notEqual(current.customer.lead.status, 'LOST');
    assert.equal(current.currentQuote?.acceptance, null);
    assert.equal(current.coordinationSummary, null);
    assert.ok(current.customer.responseText.length > 0);
  });
});

test('yes without a quote or answering a different active question is handled as ordinary customer information', async t => {
  let calls = 0;
  const app = await api(t, () => { calls++; return { moveDetails: { pickup: { elevator: true } } }; });
  assert.equal((await app.post('/message', { message: 'כן' })).status, 200);
  assert.equal((await app.owner()).currentQuote, null);
  assert.equal((await app.customer()).lead.moveDetails.pickup.elevator, true);
  let owner = await app.owner();
  assert.equal((await app.post('/owner/sample', token(owner))).status, 200);
  owner = await app.owner();
  assert.equal((await app.post('/owner/action', { ...token(owner), action: 'APPROVE', pricingEvaluationId: owner.pricingEvaluation!.id,
    reviewedPhotoItemIndices: owner.pendingPhotoItemIndices })).status, 200);
  owner = await app.owner();
  assert.equal((await app.post('/owner/action', { ...token(owner), action: 'REQUEST_MORE_INFO', question: 'האם יש מעלית באיסוף?' })).status, 200);
  const asked = await app.owner();
  assert.equal((await app.post('/message', { message: 'כן', quoteId: asked.currentQuote!.id, quoteVersion: asked.currentQuote!.version })).status, 200);
  assert.equal(calls, 2);
  assert.notEqual((await app.customer()).lead.status, 'WON');
  assert.equal((await app.owner()).currentQuote?.acceptance, null);
});

test('failed extraction after a sent quote is atomic; later accepted scope changes go to coordination review', async t => {
  const app = await api(t, input => { if (input.text === 'תקלה סינתטית') throw new Error('Injected offline failure'); return quoteFixtureExtractor(input); });
  const sent = await sendQuote(app);
  assert.equal((await app.post('/message', { message: 'תקלה סינתטית' })).status, 502);
  assert.deepEqual(await app.owner(), sent);
  assert.equal((await app.post('/message', { message: 'מאשר', quoteId: sent.currentQuote!.id,
    quoteVersion: sent.currentQuote!.version })).status, 200);
  const accepted = await app.owner();
  assert.equal((await app.post('/message', { message: 'סגור, רק שהפריקה עכשיו בקומה 4' })).status, 200);
  const changed = await app.owner();
  assert.equal(changed.customer.lead.status, 'HUMAN_HANDOFF');
  assert.equal(changed.coordinationSummary?.status, 'REVIEW_REQUIRED');
  assert.deepEqual(changed.currentQuote?.scope, accepted.currentQuote?.scope);
  assert.deepEqual(changed.currentQuote?.acceptance, accepted.currentQuote?.acceptance);
  assert.equal(changed.customer.nextQuestion, null);
});

test('a delayed yes to cancellation cannot accept the resumed offer in another tab', async t => {
  const calls: string[] = [];
  const app = await api(t, ({ text }) => { calls.push(text); return {}; });
  await app.post('/owner/sample', token(await app.owner()));
  const review = await app.owner();
  assert.equal((await app.post('/owner/action', finalize(review, 900))).status, 200);
  const quote = (await app.owner()).currentQuote!;
  const binding = { quoteId: quote.id, quoteVersion: quote.version };
  const cancel = 'אני רוצה לבטל את ההובלה';
  assert.equal((await app.post('/message', { message: cancel, ...binding })).status, 200);
  const question = await app.customer();
  assert.equal(question.lead.conversation?.pendingChange?.kind, 'cancel');
  const confirmationId = question.nextQuestion!.confirmationId;
  assert.ok(confirmationId);
  const lateReply = { message: 'כן', confirmationId };
  assert.equal((await app.post('/message', { message: 'לא', confirmationId })).status, 200);
  const resumed = await app.owner();
  assert.equal(resumed.customer.lead.status, 'QUOTE_SENT');
  assert.deepEqual(resumed.currentQuote, quote);
  assert.equal(resumed.coordinationSummary, null);
  for (const body of [lateReply, { ...lateReply, ...binding }, { message: 'כן' }, { message: 'אני מאשרת את ההצעה' }]) {
    const conflict = await app.post('/message', body);
    assert.equal(conflict.status, 409);
    const result = await conflict.json() as { error: { code: string } };
    assert.equal(result.error.code, 'STALE_REVIEW');
    assert.deepEqual(await app.owner(), resumed);
  }
  assert.deepEqual(calls, [cancel]);
  assert.equal((await app.post('/message', { message: 'כן', ...binding })).status, 200);
  const won = await app.owner();
  assert.equal(won.coordinationSummary?.acceptedAmount, 900);
  assert.equal(won.coordinationSummary?.status, 'PENDING');
  assert.deepEqual(calls, [cancel]);
});

test('only a reply to the current cancellation prompt can mark a manual cancellation request', async t => {
  const app = await api(t, () => ({}));
  const message = 'אני רוצה לבטל את ההובלה';
  const ask = async () => {
    assert.equal((await app.post('/message', { message })).status, 200);
    const id = (await app.customer()).nextQuestion?.confirmationId;
    assert.ok(id);
    return id;
  };
  const first = await ask();
  assert.equal((await app.post('/message', { message: 'לא', confirmationId: first })).status, 200);
  const current = await ask();
  assert.notEqual(first, current);
  const pending = await app.owner();
  for (const confirmationId of [undefined, first]) {
    assert.equal((await app.post('/message', { message: 'כן', confirmationId })).status, 409);
    assert.deepEqual(await app.owner(), pending);
  }
  assert.equal((await app.post('/message', { message: 'כן', confirmationId: current })).status, 200);
  const stopped = await app.owner();
  assert.equal(stopped.customer.lead.conversation?.cancellationRequested, true);
  assert.equal(stopped.customer.lead.status, 'HUMAN_HANDOFF');
  assert.equal(stopped.coordinationSummary, null);
});

test('a stale customer screen cannot accept a superseded quote', async t => {
  const app = await api(t);
  const first = await sendQuote(app);
  assert.equal((await app.post('/message', { message: 'סגור, רק שהפריקה עכשיו בקומה 4' })).status, 200);
  const changed = await app.owner();
  assert.equal((await app.post('/owner/pricing', token(changed))).status, 200);
  const fresh = await app.owner();
  assert.equal((await app.post('/owner/action', finalize(fresh, 1500))).status, 200);
  const second = await app.owner();
  assert.equal(second.currentQuote?.version, first.currentQuote!.version + 1);
  assert.equal(second.quotes[0].status, 'SUPERSEDED');
  const staleResponse = await app.post('/message', { message: 'כן', quoteId: first.currentQuote!.id, quoteVersion: first.currentQuote!.version });
  assert.equal(staleResponse.status, 409);
  assert.deepEqual(await app.owner(), second);
  assert.equal((await app.post('/message', { message: 'סגור', quoteId: second.currentQuote!.id, quoteVersion: second.currentQuote!.version })).status, 200);
  assert.equal((await app.owner()).coordinationSummary?.acceptedAmount, 1500);
});
