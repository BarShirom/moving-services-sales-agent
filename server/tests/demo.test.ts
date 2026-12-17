import { browser } from './browser.js';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import type { MessageExtractor } from '../src/domain/conversation/processCustomerMessage.js';
import { AIExtractionError } from '../src/integrations/openai/errors.js';
import type { DemoSnapshot } from '../src/demo/types.js';
import { DemoSessionStore } from '../src/demo/sessions.js';
import { DemoProtection, ProtectionError } from '../src/demo/protection.js';
import { getDemoLimits } from '../src/config/demoLimits.js';
import { AIWindowError } from '../src/safety/aiWindow.js';
import { sampleOwnerState, applyOwnerAction, ownerSnapshot } from '../src/demo/ownerWorkflow.js';
import { evaluateRequirements } from '../src/domain/requirements/evaluateRequirements.js';

async function demo(t: TestContext, extractor: MessageExtractor, now?: () => Date) {
  const server = createApp({ extractor, now }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const visit = browser();
  await visit(root.split('/api/demo')[0] + '/api/demo');
  const get = () => visit(`${root}/api/demo`);
  const post = (path: string, body: unknown = {}) => visit(`${root}/api/demo/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { root, get, post, visit };
}

test('HTTP screenshot reply succeeds locally with zero AI allowance and still respects session expiry', async t => {
  let clock = 0, calls = 0;
  const sessionStore = new DemoSessionStore({ clock: () => clock, ttlMs: 1000 });
  const { id, session } = sessionStore.create();
  const state = sampleOwnerState();
  state.customer.lead.moveDetails.requestedDate = null;
  state.customer.lead.status = 'COLLECTING_INFORMATION';
  state.customer.requirements = evaluateRequirements(state.customer.lead);
  state.customer.nextQuestion = state.customer.requirements.nextQuestion;
  session.state = state;
  const protection = new DemoProtection(getDemoLimits({ DEMO_AI_REQUESTS_PER_DAY: '0' }), () => clock);
  const server = createApp({ sessionStore, protection, now: () => new Date('2026-10-23T12:00:00Z'),
    extractor: () => { calls++; throw new AIWindowError('disabled'); } }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/demo`;
  const send = (message: string) => fetch(root + '/message', { method: 'POST',
    headers: { 'X-Demo-Request': '1', Cookie: `moving-demo=${id}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }) });
  assert.equal(session.state.customer.nextQuestion?.text, 'באיזה תאריך תרצו לבצע את ההובלה?');
  const response = await send('מחר');
  assert.equal(response.status, 200);
  const after = await response.json() as DemoSnapshot;
  assert.equal(after.lead.moveDetails.requestedDate, '2026-10-24');
  assert.match(after.responseText, /24\/10\/2026/);
  assert.doesNotMatch(after.responseText, /באיזה תאריך/);
  assert.equal(calls, 0);
  assert.equal(protection.snapshot().dailyAIRequests, 0);
  assert.equal(session.state.pricingEvaluation?.humanApprovalRequired, true);
  assert.deepEqual(session.state.reviews, []);
  assert.deepEqual(session.state.quotes, []);
  const beforeExpiry = structuredClone(session.state);
  clock = 1000;
  const expired = await send('מחרתיים');
  assert.equal(expired.status, 409);
  assert.equal((await expired.json() as { error: { code: string } }).error.code, 'SESSION_EXPIRED');
  assert.deepEqual(session.state, beforeExpiry);
  assert.equal(calls, 0);
});

for (const [failure, status, code] of [
  [new AIWindowError('budget_exhausted'), 503, 'AI_WINDOW_CLOSED'],
  [new ProtectionError('AI_BUDGET_EXHAUSTED', 429, 86400), 429, 'AI_BUDGET_EXHAUSTED'],
  [new AIExtractionError('REQUEST_FAILED', 'private diagnostic'), 502, 'EXTRACTION_FAILED'],
  [new AIExtractionError('INVALID_EXTRACTION', 'private diagnostic'), 502, 'EXTRACTION_FAILED'],
  [new AIExtractionError('MISSING_API_KEY', 'private diagnostic'), 503, 'AI_NOT_CONFIGURED'],
] as const) {
  test(`HTTP ${code} preserves the approved quote, price, owner history and all conversation state`, async t => {
    let calls = 0;
    const sessionStore = new DemoSessionStore();
    const { id, session } = sessionStore.create();
    const sample = sampleOwnerState(), owner = ownerSnapshot(sample);
    session.state = applyOwnerAction(sample, { action: 'APPROVE', leadId: sample.customer.lead.id,
      revision: sample.revision, pricingEvaluationId: owner.pricingEvaluation!.id,
      reviewedPhotoItemIndices: owner.pendingPhotoItemIndices, scopeConfirmed: true });
    const before = structuredClone(session.state);
    const server = createApp({ sessionStore, extractor: () => { calls++; throw failure; } }).listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/demo/message`, {
      method: 'POST', headers: { 'X-Demo-Request': '1', Cookie: `moving-demo=${id}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'התאריך השתנה למחר' }),
    });
    assert.equal(response.status, status);
    const body = await response.json() as { error: { code: string; message: string } };
    assert.equal(body.error.code, code);
    assert.doesNotMatch(body.error.message, /private|\.env|OpenAI/);
    assert.match(body.error.message, /לדבר עם נציג/);
    if (failure instanceof AIWindowError || failure instanceof ProtectionError) {
      assert.match(body.error.message, /מכסת.*מוצתה/);
      assert.doesNotMatch(body.error.message, /מחר|שוב/);
    }
    assert.deepEqual(session.state, before);
    assert.equal(session.busy, false);
    assert.equal(calls, 1);
  });
}

test('temporary window capacity preserves the public error code without claiming exhaustion or closure', async t => {
  for (const reason of ['busy', 'rate_limited'] as const) {
    const api = await demo(t, () => { throw new AIWindowError(reason); });
    const response = await api.post('message', { message: 'אשמח לקבל הצעה להובלה' });
    assert.equal(response.status, 503);
    const body = await response.json() as { error: { code: string; message: string } };
    assert.equal(body.error.code, 'AI_WINDOW_CLOSED');
    assert.match(body.error.message, /עמוס.*ההודעה לא עובדה/);
    assert.doesNotMatch(body.error.message, /סגור|תקציב|מכסה/);
  }
});

test('disabled processing suggests a supported explicit local handoff, without sending anything to a representative', async t => {
  let calls = 0;
  const api = await demo(t, () => { calls++; throw new AIWindowError('disabled'); });
  const before = await (await api.get()).json();
  const response = await api.post('message', { message: 'האם אפשר לקבל הצעה?' });
  assert.equal(response.status, 503);
  const body = await response.json() as { error: { code: string; message: string } };
  assert.match(body.error.message, /סגור.*לדבר עם נציג.*אין שליחה לנציג/);
  assert.deepEqual(await (await api.get()).json(), before);
  const result = await api.post('message', { message: 'לדבר עם נציג' });
  assert.equal(result.status, 200);
  const handoff = await result.json() as DemoSnapshot;
  assert.equal(handoff.lead.status, 'HUMAN_HANDOFF');
  assert.match(handoff.responseText, /אינם נשלחים לנציג/);
  assert.equal(handoff.lead.messages.length, 2);
  assert.equal(calls, 1);
});

test('demo initializes from requirements and reports the product identity in health', async t => {
  const api = await demo(t, () => { assert.fail('GET must not call extraction'); });
  const response = await api.get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const state: DemoSnapshot = await response.json() as DemoSnapshot;
  assert.equal(state.lead.messages.length, 0);
  assert.deepEqual(state.nextQuestion, state.requirements.nextQuestion);
  assert.equal(state.nextQuestion?.requirements[0].id, 'items');
  assert.deepEqual(await (await api.visit(`${api.root}/api/health`)).json(), {
    status: 'ok', service: 'Moving Services Sales Agent', version: '0.1',
  });
});

test('message route retains facts, forwards the displayed question and records both sides', async t => {
  let calls = 0;
  const api = await demo(t, input => {
    calls++;
    if (calls === 1) {
      assert.equal(input.text, 'צריך מקרר');
      assert.equal(input.lastQuestion?.requirements[0].id, 'items');
      return { moveDetails: { items: [{ type: 'refrigerator', sizeCategory: 'LARGE' }],
        pickup: { city: 'רמת גן', address: 'ביאליק 20', floor: 0, elevator: false },
        dropoff: { city: 'תל אביב', address: 'הרצל 10' } } };
    }
    assert.equal(input.text, '2');
    assert.ok(input.lastQuestion?.requirements.some(requirement => requirement.id === 'dropoff.floor'));
    assert.equal(input.lead.messages.at(-1)?.sender, 'AGENT');
    return { moveDetails: { dropoff: { floor: 2 } } };
  });
  const firstResponse = await api.post('message', { message: 'צריך מקרר' });
  assert.equal(firstResponse.status, 200);
  const first: DemoSnapshot = await firstResponse.json() as DemoSnapshot;
  assert.deepEqual(first.lead.messages.map(message => message.sender), ['CUSTOMER', 'AGENT']);
  assert.match(first.acknowledgement!, /קיבלתי/);
  assert.equal(first.responseText, `${first.acknowledgement} ${first.nextQuestion?.text}`);
  assert.equal(first.lead.messages[1].text, first.responseText);
  assert.equal(first.requirements.missingRequired.some(requirement => requirement.id === 'pickup.elevator'), false);
  const second: DemoSnapshot = await (await api.post('message', { message: '2' })).json() as DemoSnapshot;
  assert.equal(second.lead.moveDetails.pickup.floor, 0);
  assert.equal(second.lead.moveDetails.pickup.elevator, false);
  assert.equal(second.lead.moveDetails.dropoff.floor, 2);
  assert.equal(second.lead.messages.length, 4);
  assert.deepEqual(await (await api.get()).json(), second);
});

test('reset creates a fresh Lead with backend-derived requirements', async t => {
  const api = await demo(t, () => ({ moveDetails: { items: [{ type: 'box', quantity: 15 }] } }));
  const previous: DemoSnapshot = await (await api.post('message', { message: '15 ארגזים' })).json() as DemoSnapshot;
  const reset: DemoSnapshot = await (await api.post('reset')).json() as DemoSnapshot;
  assert.notEqual(reset.lead.id, previous.lead.id);
  assert.deepEqual(reset.lead.messages, []);
  assert.deepEqual(reset.lead.moveDetails.items, []);
  assert.deepEqual(reset.extraction, {});
  assert.equal(reset.nextQuestion?.requirements[0].id, 'items');
});

for (const [date, expected] of [
  ['10/10', '2026-10-10'], ['10/10/2026', '2026-10-10'],
  ['10.10', '2026-10-10'], ['10.10.2026', '2026-10-10'],
  ['06/10', '2027-10-06'], ['07/10', '2026-10-07'],
]) {
  test(`HTTP browser regression: elevator no, then ${date}, with explicit October reference`, async t => {
    const { createAIExtractor } = await import('../src/integrations/openai/extractMessageWithAI.js');
    let requests = 0;
    const keep = () => ({ action: 'keep' as const });
    const set = <T>(value: T) => ({ action: 'set' as const, value });
    const location = () => ({ city: keep(), address: keep(), floor: keep(), elevator: keep() });
    // Only the provider transport is mocked. Context, conversion, merge, requirements,
    // demo routing and automatic owner pricing all run through production code.
    const extractor = createAIExtractor({ request: async request => {
      requests++;
      assert.ok(Array.isArray(request.input));
      const message = request.input[0];
      assert.ok('content' in message && typeof message.content === 'string');
      const context = JSON.parse(message.content);
      assert.equal(context.referenceDate, '2026-10-07');
      const data: import('../src/integrations/openai/schema.js').AIExtraction = {
        items: [], pickup: location(), dropoff: location(), requestedDate: keep(), requestedTime: keep(), specialAccessNotes: keep(), intents: [],
      };
      if (requests === 1) {
        data.items = ['refrigerator', 'box'].map(type => ({
          type: type as 'refrigerator' | 'box', quantity: type === 'box' ? set(15) : keep(),
          sizeCategory: type === 'refrigerator' ? set('LARGE') : keep(), photoStatus: keep(), dimensionsAvailable: keep(),
          dimensions: { width: keep(), height: keep(), depth: keep() }, requiresDisassembly: keep(), requiresAssembly: keep(),
        }));
        data.pickup = { city: set('רמת גן'), address: set('רחוב דוגמה 1'), floor: set(2), elevator: set(false) };
        data.dropoff = { city: set('תל אביב'), address: set('רחוב דוגמה 2'), floor: set(4), elevator: keep() };
      } else {
        throw new Error('Targeted elevator and date replies must not need the provider');
      }
      return { status: 'completed', output: [], output_parsed: data };
    } });
    const api = await demo(t, extractor, () => new Date('2026-10-07T09:00:00Z'));
    const firstResponse = await api.post('message', { message: 'מקרר גדול ו-15 ארגזים, מרמת גן רחוב דוגמה 1 קומה 2 בלי מעלית לתל אביב רחוב דוגמה 2 קומה 4' });
    assert.equal(firstResponse.status, 200);
    const first = await firstResponse.json() as DemoSnapshot;
    assert.equal(first.nextQuestion?.text, 'האם יש מעלית בכתובת הפריקה?');
    const noResponse = await api.post('message', { message: 'לא' });
    assert.equal(noResponse.status, 200);
    const before = await noResponse.json() as DemoSnapshot;
    assert.equal(requests, 1);
    assert.equal(before.nextQuestion?.text, 'באיזה תאריך תרצו לבצע את ההובלה?');
    assert.equal(before.lead.moveDetails.dropoff.elevator, false);

    // A genuine invalid date must fail, retaining every previous fact and message.
    const ownerBefore = await (await api.visit(`${api.root}/api/demo/owner`)).json();
    assert.equal((await api.post('message', { message: '31/02' })).status, 502);
    assert.deepEqual(await (await api.get()).json(), before);
    assert.deepEqual(await (await api.visit(`${api.root}/api/demo/owner`)).json(), ownerBefore);
    const requestsBeforeDate = requests;

    const response = await api.post('message', { message: date });
    assert.equal(response.status, 200);
    const after = await response.json() as DemoSnapshot;
    assert.equal(requests, requestsBeforeDate);
    assert.deepEqual(after.lead.moveDetails, { ...before.lead.moveDetails, requestedDate: expected });
    assert.deepEqual(after.lead.messages.slice(0, -2), before.lead.messages);
    assert.deepEqual(after.nextQuestion?.requirements, [{ id: 'item.photo', itemIndex: 0 }]);
    assert.doesNotMatch(after.responseText, /באיזה תאריך/);
    assert.equal(after.lead.status, 'AWAITING_REVIEW');
    assert.deepEqual(await (await api.get()).json(), after);
    const owner = await (await api.visit(`${api.root}/api/demo/owner`)).json() as { pricingEvaluation: { humanApprovalRequired: boolean; inputSnapshot: { moveDetails: { requestedDate: string } } }; reviews: unknown[] };
    assert.equal(owner.pricingEvaluation.inputSnapshot.moveDetails.requestedDate, expected);
    assert.equal(owner.pricingEvaluation.humanApprovalRequired, true);
    assert.deepEqual(owner.reviews, []);

    // Completing the next requirement must not re-ask for the accepted date.
    const continued = await (await api.post('message', { message: 'אין' })).json() as DemoSnapshot;
    assert.equal(continued.lead.moveDetails.requestedDate, expected);
    assert.equal(continued.nextQuestion, null);
    assert.doesNotMatch(continued.responseText, /באיזה תאריך/);
    const preserved = await (await api.get()).json();
    assert.equal((await api.post('message', { message: 'הודעה שדורשת חילוץ' })).status, 502);
    assert.deepEqual(await (await api.get()).json(), preserved);
  });
}

test('invalid messages and caller-supplied Lead state are rejected without extraction', async t => {
  const api = await demo(t, () => { assert.fail('must not extract invalid input'); });
  for (const body of [{}, { message: '' }, { message: '  ' }, { message: 2 },
    { message: 'x'.repeat(4001) }, { message: 'שלום', lead: { status: 'WON' } }]) {
    assert.equal((await api.post('message', body)).status, 400);
  }
  for (const body of ['{ invalid json', JSON.stringify({ message: 'x'.repeat(40_000) })]) {
    const response = await api.visit(`${api.root}/api/demo/message`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    });
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, 'INVALID_REQUEST');
  }
});

for (const failure of [
  new AIExtractionError('MISSING_API_KEY', 'private configuration data'),
  new AIExtractionError('REQUEST_FAILED', 'private provider data'),
  new AIExtractionError('INVALID_EXTRACTION', 'private extraction data'),
  new Error('private unexpected data'),
]) {
  test(`safe route error for ${failure instanceof AIExtractionError ? failure.code : 'unexpected failure'} preserves state`, async t => {
    const api = await demo(t, () => { throw failure; });
    const before = await (await api.get()).json();
    const response = await api.post('message', { message: 'שלום' });
    assert.equal(response.status, failure instanceof AIExtractionError && failure.code === 'MISSING_API_KEY' ? 503 : 502);
    const body = await response.json() as { error: { message: string } };
    assert.doesNotMatch(JSON.stringify(body), /private/);
    assert.equal(typeof body.error.message, 'string');
    assert.deepEqual(await (await api.get()).json(), before);
    assert.equal((await api.post('reset')).status, 200);
  });
}

test('simultaneous sends and resets cannot race an in-flight extraction', async t => {
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const api = await demo(t, async () => { started(); await gate; return {}; });
  const pending = api.post('message', { message: 'שלום' });
  await entered;
  try {
    assert.equal((await api.post('message', { message: 'עוד הודעה' })).status, 409);
    assert.equal((await api.post('reset')).status, 409);
  } finally { release(); }
  assert.equal((await pending).status, 200);
  assert.equal((await api.post('reset')).status, 200);
});

test('reported conversation progresses through address, elevator, date and unavailable photo with a final response', async t => {
  const { createAIExtractor } = await import('../src/integrations/openai/extractMessageWithAI.js');
  const { normalizeRequestedDate } = await import('../src/domain/extraction/normalizeRequestedDate.js');
  let calls = 0;
  let referenceDate = '';
  const keep = () => ({ action: 'keep' as const });
  const set = <T>(value: T) => ({ action: 'set' as const, value });
  const location = () => ({ city: keep(), address: keep(), floor: keep(), elevator: keep() });
  const extractor = createAIExtractor({ request: async request => {
    assert.ok(Array.isArray(request.input));
    const message = request.input[0];
    assert.ok('content' in message && typeof message.content === 'string');
    const context = JSON.parse(message.content);
    referenceDate = context.referenceDate;
    assert.match(referenceDate, /^\d{4}-\d{2}-\d{2}$/);
    const data: import('../src/integrations/openai/schema.js').AIExtraction = {
      items: [], pickup: location(), dropoff: location(), requestedDate: keep(), requestedTime: keep(), specialAccessNotes: keep(), intents: [],
    };
    if (calls === 0) {
      data.items = ['refrigerator', 'box'].map(type => ({
        type: type as 'refrigerator' | 'box', quantity: type === 'box' ? set(15) : keep(),
        sizeCategory: type === 'refrigerator' ? set('LARGE') : keep(),
        photoStatus: keep(), dimensionsAvailable: keep(),
        dimensions: { width: keep(), height: keep(), depth: keep() }, requiresDisassembly: keep(), requiresAssembly: keep(),
      }));
      data.pickup = { city: set('רמת גן'), address: set('ביאליק 20'), floor: set(2), elevator: set(false) };
      data.dropoff.city = set('תל אביב');
    } else if (calls === 1) {
      assert.equal(context.latestCustomerMessage, 'רוטשילד 1, קומה 1');
      assert.equal(context.lastQuestion.requirements[0].id, 'dropoff.address');
      data.dropoff.address = set('רוטשילד 1');
      data.dropoff.floor = set(1);
    } else { assert.fail('Elevator, date-only replies and photo refusal should not call the model'); }
    calls++;
    return { status: 'completed', output: [], output_parsed: data };
  } });
  const api = await demo(t, extractor);
  const messages = [
    'צריך להעביר מקרר גדול מרמת גן לתל אביב. האיסוף מביאליק 20, קומה 2 בלי מעלית. יש גם בערך 15 ארגזים.',
    'רוטשילד 1, קומה 1', 'לא', '16/09', 'אין',
  ];
  let result!: DemoSnapshot;
  for (const message of messages) {
    const response = await api.post('message', { message });
    assert.equal(response.status, 200);
    result = await response.json() as DemoSnapshot;
    assert.ok(result.responseText.length > 0);
    assert.equal(result.lead.messages.at(-1)?.text, result.responseText);
    if (message === '16/09') assert.equal(result.nextQuestion?.requirements[0].id, 'item.photo');
  }
  assert.equal(calls, 2);
  assert.equal(result.lead.moveDetails.requestedDate, normalizeRequestedDate('16/09', referenceDate));
  assert.equal(result.lead.moveDetails.items[0].photoStatus, 'NOT_AVAILABLE');
  assert.equal(result.lead.moveDetails.items[1].quantity, 15);
  assert.equal(result.lead.moveDetails.dropoff.elevator, false);
  assert.equal(result.nextQuestion, null);
  assert.match(result.responseText, /אין בעיה, נמשיך בלי תמונה/);
  assert.match(result.responseText, /בדיקה ותמחור/);
  assert.equal(result.lead.messages.length, 10);
});


test('HTTP demo persists a compound photo alternative and all three dimension question references', async t => {
  let calls = 0;
  const api = await demo(t, input => {
    calls++;
    if (calls === 1) return { moveDetails: {
      items: [{ type: 'refrigerator', sizeCategory: 'LARGE' }, { type: 'box', quantity: 15 }],
      pickup: { city: 'רמת גן', address: 'ביאליק 20', floor: 2, elevator: false },
      dropoff: { city: 'תל אביב', address: 'סלמה 67', floor: 5, elevator: true },
      requestedDate: '2026-09-25',
    } };
    if (calls === 2) {
      assert.equal(input.text, 'אין לי כרגע, אבל יש לי את המידות');
      assert.deepEqual(input.lastQuestion?.requirements, [{ id: 'item.photo', itemIndex: 0 }]);
      return { moveDetails: { items: [{
        type: 'refrigerator', photoStatus: 'NOT_AVAILABLE', dimensionsAvailable: true,
      }] } };
    }
    assert.equal(calls, 3);
    assert.deepEqual(input.lastQuestion?.requirements.map(r => r.id), ['item.width', 'item.height', 'item.depth']);
    assert.equal(input.lead.moveDetails.items[0].dimensionsAvailable, true);
    assert.equal(input.lead.messages.at(-1)?.sender, 'AGENT');
    return { moveDetails: { items: [{ type: 'refrigerator', dimensions: { width: 70, height: 180, depth: 70 } }] } };
  });
  let response = await api.post('message', { message:
    'מקרר גדול ו-15 ארגזים מרמת גן ביאליק 20 קומה 2 בלי מעלית לתל אביב סלמה 67 קומה 5 עם מעלית ב-25/09/2026' });
  assert.equal(response.status, 200);
  response = await api.post('message', { message: 'אין לי כרגע, אבל יש לי את המידות' });
  assert.equal(response.status, 200);
  const offered = await response.json() as DemoSnapshot;
  assert.equal(offered.lead.moveDetails.items[0].photoStatus, 'NOT_AVAILABLE');
  assert.match(offered.responseText, /המידות יעזרו/);
  assert.equal(offered.lead.messages.at(-1)?.text, offered.responseText);
  assert.deepEqual(await (await api.get()).json(), offered);
  response = await api.post('message', { message: '70 רוחב, 180 גובה, 70 עומק' });
  assert.equal(response.status, 200);
  const completed = await response.json() as DemoSnapshot;
  assert.equal(calls, 3);
  assert.equal(completed.nextQuestion, null);
  assert.deepEqual(completed.lead.moveDetails.items[0].dimensions, { width: 70, height: 180, depth: 70 });
  assert.equal(completed.lead.moveDetails.items[1].quantity, 15);
  assert.equal(completed.lead.messages.at(-1)?.text, completed.responseText);
  assert.match(completed.responseText, /בדיקה ותמחור/);
  assert.deepEqual(await (await api.get()).json(), completed);
});

test('HTTP binds removal to the displayed question across tabs and rejects stale, missing or replayed answers', async t => {
  let calls = 0;
  const api = await demo(t, () => ++calls === 1 ? { moveDetails: { items: [{ type: 'dresser', quantity: 2 }] } } : {});
  async function send(message: string, confirmationId?: string) {
    const response = await api.post('message', { message, confirmationId });
    assert.equal(response.status, 200);
    return await response.json() as DemoSnapshot;
  }
  await send('יש לי שידה אדומה ושידה צהובה');
  const open = await send('תסירו את השידה');
  const first = await send('הראשונה', open.nextQuestion!.confirmationId);
  const second = await send('השנייה', first.nextQuestion!.confirmationId);
  assert.match(second.nextQuestion!.text, /הצהובה/u);
  for (const confirmationId of [undefined, open.nextQuestion!.confirmationId, first.nextQuestion!.confirmationId]) {
    const conflict = await api.post('message', { message: 'כן', confirmationId });
    assert.equal(conflict.status, 409);
    assert.deepEqual(await (await api.get()).json(), second);
  }
  const token = second.nextQuestion!.confirmationId;
  const completed = await send('כן', token);
  assert.deepEqual(completed.lead.moveDetails.items.map(i => i.description), ['אדומה']);
  assert.equal((await api.post('message', { message: 'כן', confirmationId: token })).status, 409);
  assert.deepEqual(await (await api.get()).json(), completed);
  assert.equal(calls, 2);
});
