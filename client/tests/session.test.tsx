import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { act, StrictMode } from 'react';
import {
  applyOwnerAction, freshOwnerState, generatePricing, handleQuoteReply, ownerSnapshot,
  recordHandoffMessage, sampleOwnerState,
} from '../../server/src/demo/ownerWorkflow';
import { useDemoSession } from '../src/useDemoSession';

const dom = new JSDOM('<!doctype html><html lang="he" dir="rtl"><body></body></html>', { url: 'http://localhost/' });
for (const [key, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { value, configurable: true });
const { createRoot } = await import('react-dom/client');

function delayed() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}

async function setup(t: TestContext, ...responses: (Response | Promise<Response>)[]) {
  const calls: { route: string; body?: unknown }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ route: init.method + ' ' + url, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return responses.shift();
  });
  let session!: ReturnType<typeof useDemoSession>;
  function Probe() { session = useDemoSession(); return null; }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<StrictMode><Probe /></StrictMode>));
  t.after(async () => { await act(async () => root.unmount()); });
  return {
    get session() { return session; },
    get routes() { return calls.map(call => call.route); },
    calls,
  };
}

const getOwner = 'GET /api/demo/owner';
const message = 'POST /api/demo/message';
const ownerAction = 'POST /api/demo/owner/action';
const token = (state: ReturnType<typeof freshOwnerState>) => ({ leadId: state.customer.lead.id, revision: state.revision });

test('one strict bootstrap, direct owner projections and one bound customer acceptance despite simultaneous clicks', async t => {
  const initial = sampleOwnerState();
  const priced = generatePricing(initial);
  const approve = {
    ...token(priced), action: 'APPROVE' as const, pricingEvaluationId: priced.pricingEvaluation!.id,
    scopeConfirmed: true, reviewedPhotoItemIndices: ownerSnapshot(priced).pendingPhotoItemIndices,
  };
  const sent = applyOwnerAction(priced, approve);
  const won = handleQuoteReply(sent, 'מאשר')!;
  const read = delayed();
  const app = await setup(t, read.promise, Response.json(ownerSnapshot(priced)), Response.json(ownerSnapshot(sent)),
    Response.json(won.customer), Response.json(ownerSnapshot(won)));
  assert.deepEqual(app.routes, [getOwner]);
  assert.equal(app.session.blocked, true);
  await act(async () => read.resolve(Response.json(ownerSnapshot(initial))));
  await act(async () => { app.session.setText('טיוטה נפרדת'); });
  await act(async () => { await Promise.all([app.session.recalculate(), app.session.recalculate()]); });
  assert.deepEqual(app.calls[1].body, token(initial));
  await act(async () => {
    assert.equal(await app.session.act({ ...approve, ...token(initial) }), false);
    assert.equal(await app.session.act({ ...approve, pricingEvaluationId: initial.pricingEvaluation!.id }), false);
    await Promise.all([app.session.act(approve), app.session.act(approve)]);
  });
  assert.equal(app.session.state, app.session.owner?.customer);
  assert.deepEqual(app.session.state?.quote, sent.customer.quote);
  const old = app.session;
  await act(async () => { await Promise.all([old.acceptQuote(), old.acceptQuote()]); });
  await act(async () => { await old.acceptQuote(); });
  assert.deepEqual(app.routes, [getOwner, 'POST /api/demo/owner/pricing', ownerAction, message, getOwner]);
  assert.deepEqual(app.calls[3].body, { message: 'מאשר', quoteId: sent.customer.quote!.id, quoteVersion: sent.customer.quote!.version });
  assert.equal(app.session.text, 'טיוטה נפרדת');
  assert.equal(app.session.owner?.coordinationSummary?.status, 'PENDING');
  assert.equal(app.session.state, app.session.owner?.customer);
});

test('successful message invalidates owner until confirmed and failed refresh recovers with GET only', async t => {
  const initial = freshOwnerState();
  const handoff = applyOwnerAction(initial, { ...token(initial), action: 'TAKE_OVER_CONVERSATION' });
  const updated = recordHandoffMessage(handoff, 'טיוטה');
  const read = delayed();
  const app = await setup(t, Response.json(ownerSnapshot(handoff)), Response.json(updated.customer),
    read.promise, Response.json(ownerSnapshot(updated)));
  await act(async () => { app.session.setText('טיוטה'); });
  const old = app.session;
  await act(async () => { void old.send(); void old.send(); });
  assert.deepEqual(app.routes, [getOwner, message, getOwner]);
  assert.equal(app.session.text, '');
  assert.deepEqual(app.session.state, updated.customer);
  const pending = app.session;
  assert.equal(pending.owner, null);
  assert.equal(pending.blocked, true);
  await act(async () => read.resolve(new Response('', { status: 503 })));
  assert.equal(app.session.failedSend, false);
  assert.equal(app.session.needsRefresh, true);
  assert.equal(app.session.blocked, true);
  const failed = app.session;
  assert.equal(failed.owner, null);
  await act(async () => { await old.send(); await app.session.reset(); await app.session.reconnect(); });
  assert.deepEqual(app.routes, [getOwner, message, getOwner, getOwner]);
  assert.equal(app.session.state, app.session.owner?.customer);
  assert.equal(app.session.blocked, false);
  assert.equal(app.session.text, '');
});

test('a stale post-message owner read cannot resurrect a previous decision or quote', async t => {
  const initial = sampleOwnerState();
  const sent = applyOwnerAction(initial, {
    ...token(initial), action: 'APPROVE', pricingEvaluationId: initial.pricingEvaluation!.id,
    scopeConfirmed: true, reviewedPhotoItemIndices: ownerSnapshot(initial).pendingPhotoItemIndices,
  });
  const won = handleQuoteReply(sent, 'מאשר')!;
  const app = await setup(t, Response.json(ownerSnapshot(sent)), Response.json(won.customer),
    Response.json(ownerSnapshot(sent)), Response.json(ownerSnapshot(won)));
  await act(async () => { await app.session.acceptQuote(); });
  assert.equal(app.session.errorCode, 'STALE_REVIEW');
  assert.equal(app.session.needsRefresh, true);
  assert.equal(app.session.state?.quote?.status, 'ACCEPTED');
  await act(async () => { await app.session.acceptQuote(); await app.session.reconnect(); });
  assert.deepEqual(app.routes, [getOwner, message, getOwner, getOwner]);
  assert.equal(app.session.owner?.currentQuote?.status, 'ACCEPTED');
});

test('a mismatched lead during refresh expires both views, retaining an independent draft', async t => {
  const initial = sampleOwnerState();
  const replacement = freshOwnerState();
  const app = await setup(t, Response.json(ownerSnapshot(initial)), Response.json(ownerSnapshot(replacement)),
    Response.json(ownerSnapshot(replacement)));
  await act(async () => { app.session.setText('טיוטה נפרדת'); });
  const old = app.session;
  await act(async () => { await old.refresh(); });
  assert.equal(app.session.expired, true);
  const expired = app.session;
  assert.equal(expired.state, null);
  assert.equal(expired.owner, null);
  await act(async () => { await app.session.reconnect(); await old.send(); });
  assert.deepEqual(app.routes, [getOwner, getOwner, getOwner]);
  assert.equal(app.session.text, 'טיוטה נפרדת');
  assert.equal(app.session.state?.lead.id, replacement.customer.lead.id);
});

test('a delayed read invalidated by another tab cannot overwrite a newer read or a reset', async t => {
  const initial = sampleOwnerState();
  const updated = applyOwnerAction(initial, { ...token(initial), action: 'REQUEST_MORE_INFO', question: 'מה המידות?' });
  const replacement = freshOwnerState();
  let receive!: (event: { data: unknown }) => void;
  class Channel {
    set onmessage(listener: typeof receive) { receive = listener; }
    postMessage() {}
    close() {}
  }
  Object.defineProperty(dom.window, 'BroadcastChannel', { value: Channel, configurable: true });
  t.after(() => { Reflect.deleteProperty(dom.window, 'BroadcastChannel'); });
  const read = delayed();
  const app = await setup(t, Response.json(ownerSnapshot(initial)), read.promise, Response.json(ownerSnapshot(initial)),
    Response.json(ownerSnapshot(updated)), Response.json(replacement.customer), Response.json(ownerSnapshot(replacement)));
  const old = app.session;
  await act(async () => { void old.refresh(); });
  await act(async () => receive({ data: token(updated) }));
  assert.equal(app.session.needsRefresh, true);
  await act(async () => { await old.act({ ...token(initial), action: 'TAKE_OVER_CONVERSATION' }); await app.session.reconnect(); });
  assert.equal(app.session.needsRefresh, true, 'Recovery cannot enable a revision already known to be stale');
  await act(async () => { await app.session.reconnect(); });
  assert.equal(app.session.owner?.pendingOwnerQuestion, 'מה המידות?');
  await act(async () => { app.session.requestReset(); });
  assert.equal(app.session.confirmation, true);
  await act(async () => { await Promise.all([app.session.reset(), app.session.reset()]); });
  await act(async () => read.resolve(Response.json(ownerSnapshot(initial))));
  assert.equal(app.session.state?.lead.id, replacement.customer.lead.id);
  assert.equal(app.session.owner?.revision, 0);
  assert.equal(app.session.blocked, false);
  assert.deepEqual(app.routes, [getOwner, getOwner, getOwner, getOwner, 'POST /api/demo/reset', getOwner]);
  await act(async () => receive({ data: token(freshOwnerState()) }));
  assert.equal(app.session.expired, true);
  assert.equal(app.session.owner, null);
  assert.equal(app.session.state, null);
});

test('concurrent tabs queue cookie reads but never queue a stale POST behind another mutation', async t => {
  const modes: boolean[] = [];
  const request = async (_name: string, options: { ifAvailable: boolean }, run: (lock: object | null) => Promise<boolean>) => {
    modes.push(options.ifAvailable);
    return run(options.ifAvailable ? null : {});
  };
  Object.defineProperty(dom.window.navigator, 'locks', { value: { request }, configurable: true });
  t.after(() => { Reflect.deleteProperty(dom.window.navigator, 'locks'); });
  const app = await setup(t, Response.json(ownerSnapshot(freshOwnerState())));
  await act(async () => { app.session.setText('הודעה שלא נשלחה'); });
  await act(async () => { await app.session.send(); });
  assert.deepEqual(app.routes, [getOwner]);
  assert.deepEqual(modes, [false, true]);
  assert.equal(app.session.text, 'הודעה שלא נשלחה');
  assert.equal(app.session.needsRefresh, true);
});

test('a restored page requires a fresh GET even if cross-tab messaging was unavailable', async t => {
  class UnavailableChannel {
    constructor() { throw new DOMException('Unavailable', 'SecurityError'); }
  }
  Object.defineProperty(dom.window, 'BroadcastChannel', { value: UnavailableChannel, configurable: true });
  t.after(() => { Reflect.deleteProperty(dom.window, 'BroadcastChannel'); });
  const initial = sampleOwnerState();
  const app = await setup(t, Response.json(ownerSnapshot(initial)), Response.json(ownerSnapshot(initial)));
  await act(async () => {
    app.session.setText('טיוטה שמורה');
    dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pageshow', { persisted: true }));
  });
  assert.equal(app.session.needsRefresh, true);
  await act(async () => { await app.session.send(); await app.session.reconnect(); });
  assert.deepEqual(app.routes, [getOwner, getOwner]);
  assert.equal(app.session.text, 'טיוטה שמורה');
  assert.equal(app.session.blocked, false);
});

test('inconsistent owner and customer quote versions never enable approval', async t => {
  const initial = sampleOwnerState();
  const sent = applyOwnerAction(initial, {
    ...token(initial), action: 'APPROVE', pricingEvaluationId: initial.pricingEvaluation!.id,
    scopeConfirmed: true, reviewedPhotoItemIndices: ownerSnapshot(initial).pendingPhotoItemIndices,
  });
  const mismatched = ownerSnapshot(sent);
  mismatched.customer.quote!.version++;
  const app = await setup(t, Response.json(mismatched));
  await act(async () => { await app.session.acceptQuote(); });
  assert.equal(app.session.errorCode, 'STALE_REVIEW');
  assert.equal(app.session.owner, null);
  assert.equal(app.session.state, null);
  assert.deepEqual(app.routes, [getOwner]);
});
