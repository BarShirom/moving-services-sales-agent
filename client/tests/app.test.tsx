import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { act, StrictMode } from 'react';
import { createMoveItem } from '../../server/src/domain/createMoveItem';
import { createLead } from '../../server/src/domain/createLead';
import { evaluateRequirements } from '../../server/src/domain/requirements/evaluateRequirements';
import type { DemoSnapshot } from '../src/api';
import { messageRecovery } from '../../server/src/demo/messageRecovery';
import { quoteDemoMessages, quoteFixtureExtractor } from '../../server/src/demo/quoteFixture';
import { processCustomerMessageWithExtractor } from '../../server/src/domain/conversation/processCustomerMessage';
import {
  acceptCustomerResult, applyOwnerAction, freshOwnerState, generatePricing, handleQuoteReply, ownerSnapshot, sampleOwnerState,
} from '../../server/src/demo/ownerWorkflow';

// Set up a real DOM before importing ReactDOM, so native input events exercise React handlers.
const dom = new JSDOM('<!doctype html><html lang="he" dir="rtl"><body></body></html>', { url: 'http://localhost/' });
for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document,
  navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
// jsdom does not yet implement native dialog methods or layout.
dom.window.HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
  this.querySelector('button')?.focus();
};
dom.window.HTMLDialogElement.prototype.close = function () {
  this.open = false;
  this.dispatchEvent(new dom.window.Event('close'));
};
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
Object.defineProperty(dom.window, 'matchMedia', { value: () => ({ matches: false }) });
const { createRoot } = await import('react-dom/client');
const { default: App } = await import('../src/App');
const { currentStage, nextStepFootnote, nextStepLabel, statusLabel } = await import('../src/leadPresentation');

function snapshot(withMessages = false): DemoSnapshot {
  const lead = createLead();
  const requirements = evaluateRequirements(lead);
  const responseText = 'הבנתי, עדכנתי את הפרטים. מה כתובת הפריקה?';
  if (withMessages) lead.messages.push(
    { id: 'customer', sender: 'CUSTOMER', timestamp: lead.createdAt, text: 'צריך להעביר מקרר' },
    { id: 'agent', sender: 'AGENT', timestamp: lead.createdAt, text: responseText },
  );
  return { lead, requirements, extraction: {}, unappliedItems: [], responseText, nextQuestion: requirements.nextQuestion };
}
function ownerResponse(customer: DemoSnapshot, revision = 0) {
  return Response.json(ownerSnapshot({ ...freshOwnerState(), customer, revision }));
}
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
async function mount(t: TestContext, fetcher: (url: string, init?: RequestInit) => Promise<Response>, strictMode = false) {
  t.mock.method(globalThis, 'fetch', fetcher);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  t.after(async () => { await act(async () => root.unmount()); container.remove(); });
  await act(async () => root.render(strictMode ? <StrictMode><App /></StrictMode> : <App />));
  return container;
}
function element<T extends Element>(container: Element, selector: string): T {
  const found = container.querySelector<T>(selector);
  assert.ok(found, `Missing element: ${selector}`);
  return found;
}
async function draft(container: Element, value: string) {
  const composer = element<HTMLFormElement>(container, '#composer');
  if (composer.hidden) await buttonNamed(container, 'עדכון פרטים');
  assert.equal(composer.hidden, false);
  await fill(container, '#customer-message', value);
}
async function click(container: Element, selector: string) {
  await act(async () => element<HTMLButtonElement>(container, selector).click());
}

test('one RTL screen shows both roles and labelled messages without tabs, debug data or technical footer', async t => {
  const container = await mount(t, async () => ownerResponse(snapshot(true)));
  assert.equal(container.querySelectorAll('h1').length, 1);
  assert.match(element(container, 'h1').textContent!, /סוכן הובלות/);
  assert.equal(container.querySelector('footer, .view-switch, .workflow-guide, .debug-panel, pre'), null);
  assert.doesNotMatch(container.textContent!, /rick\s*(?:&|and|&amp;)\s*go/i);
  assert.match(element(container, '.message.out').textContent!, /לקוח.*צריך להעביר מקרר/);
  assert.match(element(container, '.message.agent').textContent!, /סוכן.*הבנתי/);
  assert.equal(element(container, '.customer h2').textContent, 'הלקוח');
  assert.equal(element(container, '.owner h2').textContent, 'בעל העסק');
  assert.ok(element<HTMLTextAreaElement>(container, '#customer-message').labels?.length);
  assert.equal(element(container, '.app-shell').getAttribute('dir'), 'rtl');
  assert.equal(container.querySelector('.owner textarea'), null);
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<title>סוכן מכירות להובלות/);
  assert.doesNotMatch(html, /Rick/i);
});

test('initial loading disables controls, failed connection is announced, and reconnect restores the demo', async t => {
  const request = deferred();
  let calls = 0;
  const container = await mount(t, async () => ++calls === 1 ? request.promise : ownerResponse(snapshot()));
  assert.match(container.textContent!, /טוענים את השיחה/);
  assert.equal(element<HTMLTextAreaElement>(container, 'textarea').disabled, true);
  assert.equal(element<HTMLButtonElement>(container, '.reset-button').disabled, true);
  await act(async () => request.resolve(new Response('', { status: 503 })));
  assert.match(element(container, '[role="alert"]').textContent!, /השרת אינו זמין/);
  assert.doesNotMatch(container.textContent!, /טוענים את השיחה/);
  await click(container, '.error-banner button');
  assert.equal(calls, 2);
  assert.equal(container.querySelector('[role="alert"]'), null);
  assert.equal(element<HTMLTextAreaElement>(container, 'textarea').disabled, false);
});

test('opening and updating a conversation never scrolls the whole page past the introduction', async t => {
  const pageScroll = t.mock.method(dom.window.HTMLElement.prototype, 'scrollIntoView', () => {});
  const transport = ownerTransport(freshOwnerState());
  const container = await mount(t, transport.fetch);
  assert.equal(pageScroll.mock.callCount(), 0);
  await draft(container, quoteDemoMessages.inventory);
  await click(container, '.send-button');
  assert.match(element(container, '#conversation').textContent!, /הדגמה 11/);
  assert.equal(pageScroll.mock.callCount(), 0, 'Conversation updates must scroll its own transcript rather than the page');
});

test('updates preserve the transcript reading position and announce unread messages until the reader jumps to the latest', async t => {
  const transport = ownerTransport(freshOwnerState());
  const container = await mount(t, transport.fetch);
  await draft(container, quoteDemoMessages.inventory);
  await click(container, '.send-button');
  const transcript = element<HTMLElement>(container, '#conversation');
  Object.defineProperties(transcript, { clientHeight: { value: 150 }, scrollHeight: { value: 700 } });
  transcript.scrollTop = 75;
  await act(async () => transcript.dispatchEvent(new dom.window.Event('scroll')));
  await draft(container, quoteDemoMessages.dropoff);
  await click(container, '.send-button');
  assert.ok(element(container, '#conversation') === transcript);
  assert.equal(transcript.scrollTop, 75);
  assert.match(element(container, '.new-messages').textContent!, /הודעות חדשות/);
  await click(container, '.new-messages');
  assert.equal(transcript.scrollTop, transcript.scrollHeight);
  assert.equal(container.querySelector('.new-messages'), null);
  assert.ok(document.activeElement === transcript);
});

test('sending shows pending feedback and renders the full backend response before clearing the draft', async t => {
  const request = deferred();
  const ownerRead = deferred();
  const sent: Array<{ url: string; init?: RequestInit }> = [];
  const initial = snapshot();
  const response = snapshot(true);
  response.lead.id = initial.lead.id;
  const container = await mount(t, async (url, init) => {
    sent.push({ url, init });
    if (url.endsWith('/message')) return request.promise;
    return sent.length === 1 ? ownerResponse(initial) : ownerRead.promise;
  });
  await draft(container, 'צריך להעביר מקרר');
  assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, false);
  await click(container, '.send-button');
  assert.equal(sent[1].url, '/api/demo/message');
  assert.equal(sent[1].init?.method, 'POST');
  assert.deepEqual(JSON.parse(sent[1].init!.body as string), { message: 'צריך להעביר מקרר' });
  assert.match(container.textContent!, /הסוכן מעבד את ההודעה/);
  assert.equal(element<HTMLTextAreaElement>(container, 'textarea').value, 'צריך להעביר מקרר');
  assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
  assert.equal(element<HTMLButtonElement>(container, '.reset-button').disabled, true);
  await click(container, '.send-button');
  assert.equal(sent.length, 2, 'A pending message cannot be submitted twice');
  await act(async () => request.resolve(Response.json(response)));
  assert.deepEqual(sent.map(call => call.url), ['/api/demo/owner', '/api/demo/message', '/api/demo/owner']);
  assert.equal(visibleText(container, '.intro'), 'מעדכנים את פרטי ההדגמה…');
  assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
  await act(async () => ownerRead.resolve(ownerResponse(response, 1)));
  assert.equal(visibleText(container, '.intro'), 'ענו לסוכן כלקוח.');
  assert.equal(element(container, '.message.agent .message-text').textContent, response.responseText);
  assert.notEqual(element(container, '.owner-next-action').textContent, response.responseText);
  assert.equal(element<HTMLTextAreaElement>(container, 'textarea').value, '');
  assert.equal(container.querySelector('.processing'), null);
});

test('send errors retain both the draft and conversation, and allow retry', async t => {
  let attempts = 0;
  const initial = snapshot(true);
  const container = await mount(t, async url => {
    if (!url.endsWith('/message')) return ownerResponse(initial, attempts);
    if (++attempts === 1) return Response.json({ error: { code: 'EXTRACTION_FAILED', message: 'לא הצלחנו לעבד את ההודעה כרגע.' } }, { status: 502 });
    return Response.json(initial);
  });
  await draft(container, 'טיוטה שמורה');
  await click(container, '.send-button');
  assert.match(element(container, '[role="alert"]').textContent!, /לא הצלחנו לעבד/);
  assert.equal(element<HTMLTextAreaElement>(container, 'textarea').value, 'טיוטה שמורה');
  assert.equal(element(container, '.message.agent .message-text').textContent, initial.responseText);
  assert.doesNotMatch(container.textContent!, /עיבוד ה-AI סגור/);
  assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, false);
  await click(container, '.send-button');
  assert.equal(attempts, 2);
  assert.equal(container.querySelector('[role="alert"]'), null);
  assert.equal(element<HTMLTextAreaElement>(container, 'textarea').value, '');
});

for (const code of ['EXTRACTION_FAILED', 'AI_WINDOW_CLOSED'] as const) {
  test('invalid output restores the trusted decision without re-sending or changing the transcript • ' + code, async t => {
    const sample = sampleOwnerState();
    const result = await processCustomerMessageWithExtractor(sample.customer.lead, 'לא צריך להעביר את המקרר', {
      lastQuestion: sample.customer.nextQuestion ?? undefined, extractor: () => ({}),
    });
    const held = acceptCustomerResult(sample, result);
    const question = held.customer.nextQuestion!;
    const feedback = messageRecovery(held.customer)[code].invalid;
    let posts = 0;
    const container = await mount(t, async (url, init) => {
      if (!url.endsWith('/message')) return Response.json(ownerSnapshot(held));
      posts++;
      assert.ok(!Object.hasOwn(JSON.parse(String(init?.body)), 'recoveryState'));
      const message = posts === 1 ? feedback : feedback + ' untrusted provider detail';
      return Response.json({ error: { code, message } }, { status: code === 'EXTRACTION_FAILED' ? 502 : 503 });
    });
    const transcript = () => Array.from(container.querySelectorAll('.message-text'), node => node.textContent);
    const prior = transcript();
    assert.ok(prior.at(-1)?.includes(question.text));
    const text = 'ביררתי והאיסוף מקומה 7';
    await draft(container, text);
    await click(container, '.send-button');
    const alert = element(container, '[role="alert"]').textContent!;
    assert.match(alert, /לא הצלחתי לוודא.*לא שיניתי.*הטיוטה נשמרה/);
    assert.ok(alert.includes(question.text));
    assert.equal(alert.includes('סגור'), code === 'AI_WINDOW_CLOSED');
    assert.doesNotMatch(alert, /EXTRACTION_FAILED|AI_WINDOW_CLOSED/);
    assert.equal(posts, 1);
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, text);
    assert.deepEqual(transcript(), prior);
    await click(container, '.send-button');
    assert.equal(posts, 2);
    assert.doesNotMatch(element(container, '[role="alert"]').textContent!, /untrusted|provider|לא הצלחתי לוודא/);
  });
}

test('reset keeps the existing draft while pending, then clears chat and draft on success', async t => {
  const request = deferred();
  let current = snapshot(true);
  const container = await mount(t, async (url, init) => {
    if (url.endsWith('/reset')) {
      assert.equal(init?.method, 'POST');
      assert.equal(init?.body, undefined);
      return request.promise;
    }
    return ownerResponse(current);
  });
  await draft(container, 'טיוטה לפני איפוס');
  await click(container, '.reset-button');
  assert.ok(container.querySelector('[role="alertdialog"]'));
  await click(container, '.confirm-replace');
  assert.match(element(container, '.reset-button').textContent!, /מאפסים/);
  assert.equal(element<HTMLButtonElement>(container, '.reset-button').disabled, true);
  assert.equal(element<HTMLTextAreaElement>(container, 'textarea').value, 'טיוטה לפני איפוס');
  current = snapshot();
  await act(async () => request.resolve(Response.json(current)));
  assert.equal(container.querySelector('.message.out'), null);
  assert.match(container.textContent!, /מה צריך להעביר/);
  assert.equal(element<HTMLTextAreaElement>(container, 'textarea').value, '');
  assert.equal(element<HTMLButtonElement>(container, '.reset-button').disabled, false);
});

test('failed reset preserves the current conversation and draft', async t => {
  const initial = snapshot(true);
  const container = await mount(t, async url => {
    if (url.endsWith('/reset')) throw new Error('offline');
    return ownerResponse(initial);
  });
  await draft(container, 'לא לאבד את הטיוטה');
  await click(container, '.reset-button');
  await click(container, '.confirm-replace');
  assert.match(element(container, '[role="alert"]').textContent!, /לא ניתן להתחבר/);
  assert.equal(element<HTMLTextAreaElement>(container, 'textarea').value, 'לא לאבד את הטיוטה');
  assert.equal(container.querySelectorAll('.message.out').length, 1);
  assert.equal(element<HTMLButtonElement>(container, '.reset-button').disabled, true, 'An uncertain mutation requires a fresh read');
  await click(container, '.error-banner button');
  assert.equal(element<HTMLButtonElement>(container, '.reset-button').disabled, false);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'לא לאבד את הטיוטה');
});

test('example populates an editable draft, blank drafts cannot send, and the keyboard shortcut submits', async t => {
  const initial = snapshot();
  const before = structuredClone(initial);
  const requests: Array<{ url: string; body?: unknown }> = [];
  const container = await mount(t, async (url, init) => {
    requests.push({ url, ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) });
    if (url.endsWith('/message')) return Response.json(initial);
    return ownerResponse(initial, requests.length === 1 ? 0 : 1);
  });
  assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
  await draft(container, '  ');
  assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
  await click(container, '.example-button');
  const textarea = element<HTMLTextAreaElement>(container, 'textarea');
  assert.equal(textarea.value, quoteDemoMessages.inventory);
  assert.ok(document.activeElement === textarea);
  assert.deepEqual(requests, [{ url: '/api/demo/owner' }], 'The editable example cannot load a structured lead or call an API');
  assert.deepEqual(initial, before);
  assert.equal(container.querySelector('.message.out'), null);
  await draft(container, 'צריך להעביר שולחן קטן');
  assert.deepEqual(requests, [{ url: '/api/demo/owner' }], 'Editing the example still does not submit it');
  await act(async () => {
    textarea.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  });
  assert.deepEqual(requests, [
    { url: '/api/demo/owner' }, { url: '/api/demo/message', body: { message: 'צריך להעביר שולחן קטן' } }, { url: '/api/demo/owner' },
  ]);
  assert.equal(textarea.value, '');
});

test('status labels reflect existing backend states and distinguish temporarily pending information', () => {
  const state = snapshot();
  assert.equal(statusLabel(state), 'איסוף מידע');
  state.nextQuestion = null;
  assert.equal(statusLabel(state), 'ממתין למידע נוסף');
  for (const [status, expected] of [
    ['READY_FOR_PRICING', 'מוכן לבדיקה ותמחור'], ['AWAITING_REVIEW', 'ממתין לבדיקה'],
    ['QUOTE_SENT', 'הצעת המחיר נשלחה'], ['WON', 'הלקוח אישר את המחיר'], ['LOST', 'הפנייה נסגרה'],
  ] as const) {
    state.lead.status = status;
    assert.equal(statusLabel(state), expected);
    assert.equal(state.lead.status, status);
  }
});

// Run the real workflow behind an in-process HTTP transport, including the recorded offline extractor.
function ownerTransport(initial = sampleOwnerState()) {
  let current = initial;
  const messages: Array<Record<string, unknown>> = [];
  return {
    get current() { return current; },
    messages,
    fetch: async (url: string, init?: RequestInit) => {
      if (url === '/api/demo/owner') return Response.json(ownerSnapshot(current));
      if (url === '/api/demo/reset') { current = freshOwnerState(); return Response.json(current.customer); }
      if (url === '/api/demo/message') {
        const body = JSON.parse(init!.body as string);
        messages.push(body);
        const now = new Date('2026-10-07T10:00:00Z');
        const reply = handleQuoteReply(current, body.message, now,
          body.quoteId ? { quoteId: body.quoteId, quoteVersion: body.quoteVersion } : undefined);
        current = reply ?? acceptCustomerResult(current, await processCustomerMessageWithExtractor(current.customer.lead, body.message, {
          extractor: quoteFixtureExtractor, lastQuestion: current.customer.nextQuestion ?? undefined, referenceDate: '2026-10-07',
        }), now);
        return Response.json(current.customer);
      }
      if (url === '/api/demo/owner/pricing') {
        assert.deepEqual(JSON.parse(init!.body as string), { leadId: current.customer.lead.id, revision: current.revision });
        current = generatePricing(current);
        return Response.json(ownerSnapshot(current));
      }
      if (url === '/api/demo/owner/action') {
        try { current = applyOwnerAction(current, JSON.parse(init!.body as string)); return Response.json(ownerSnapshot(current)); }
        catch { return Response.json({ error: { code: 'INVALID_OWNER_ACTION', message: 'הסכום חייב להיות חיובי.' } }, { status: 400 }); }
      }
      throw new Error('Unexpected request: ' + url);
    },
  };
}
async function fill(container: Element, selector: string, value: string) {
  const field = element<HTMLInputElement | HTMLTextAreaElement>(container, selector);
  // The optional private reason is behind an explicit disclosure.
  const disclosure = field.closest('details');
  if (disclosure && !disclosure.open) await click(disclosure, 'summary');
  const prototype = field.tagName === 'INPUT' ? dom.window.HTMLInputElement.prototype : dom.window.HTMLTextAreaElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
}
async function buttonNamed(container: Element, label: string) {
  const button = [...container.querySelectorAll('button')].find(button => button.textContent === label);
  assert.ok(button, label);
  await act(async () => button.click());
}

async function openDetails(container: Element) {
  await click(container, '.owner .detail');
  return element<HTMLDialogElement>(container, 'dialog[open]');
}

async function openReview(container: Element) {
  await click(container, '.owner .approve-button');
  return element<HTMLDialogElement>(container, 'dialog[open]');
}

async function closeDialog(container: Element) {
  await click(container, 'dialog[open] .x');
  assert.equal(container.querySelector('dialog[open]'), null);
}

async function submitReview(container: Element) {
  await click(container, 'dialog[open] .finalization-form button[type="submit"]');
}

async function partialQuoteTransport(boxCount = 15) {
  const transport = ownerTransport();
  const state = freshOwnerState();
  const lead = state.customer.lead;
  lead.createdAt = lead.updatedAt = '2026-10-07T09:00:00.000Z';
  lead.moveDetails = {
    items: [
      { ...createMoveItem('refrigerator'), quantity: 1, sizeCategory: 'LARGE' },
      { ...createMoveItem('dresser'), quantity: 1, sizeCategory: 'SMALL' },
      { ...createMoveItem('box'), quantity: boxCount },
    ],
    pickup: { city: 'עיר הדגמה א', address: 'רחוב סינתטי 10', floor: 2, elevator: false },
    dropoff: { city: 'עיר הדגמה ב', address: 'רחוב סינתטי 20', floor: 1, elevator: false },
    requestedDate: '2026-11-08', requestedTime: null, specialAccessNotes: null,
  };
  state.customer.requirements = evaluateRequirements(lead);
  state.customer.nextQuestion = state.customer.requirements.nextQuestion;
  state.customer.responseText = state.customer.nextQuestion!.text;
  lead.messages = [{ id: 'synthetic-photo-question', sender: 'AGENT', timestamp: lead.createdAt, text: state.customer.responseText }];
  Object.assign(transport.current, generatePricing(state, new Date('2026-10-07T09:00:00Z')));
  return transport;
}

function visibleText(container: Element, selector: string) {
  // Ignore bidi isolation marks and non-breaking spaces used by currency formatters.
  return element(container, selector).textContent!.replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
}

test('recorded offline messages update both panels, with one owner read per customer submission and none after owner approval', async t => {
  const transport = ownerTransport(freshOwnerState());
  const requests: string[] = [];
  const container = await mount(t, async (url, init) => {
    requests.push(`${init?.method} ${url}`);
    return transport.fetch(url, init);
  }, true);
  const customer = element(container, '.customer');
  const owner = () => element(container, '.owner');
  const guidance = () => visibleText(container, '.intro');
  assert.equal(guidance(), 'מתחילים כלקוח. כתבו הודעה או נסו דוגמה.');
  await click(container, '.example-button');
  assert.deepEqual(requests, ['GET /api/demo/owner']);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, quoteDemoMessages.inventory);
  assert.equal(guidance(), 'מתחילים כלקוח. כתבו הודעה או נסו דוגמה.', 'An unsent draft cannot advance the workflow');
  await click(container, '.send-button');
  assert.equal(guidance(), 'ענו לסוכן כלקוח.');
  assert.match(owner().textContent!, /מקרר.*שידה.*15.*ארגזים/s);
  assert.match(owner().textContent!, /רמת גן.*הדגמה 11.*תל אביב/s);
  await draft(container, quoteDemoMessages.dropoff);
  await click(container, '.send-button');
  assert.match(owner().textContent!, /הדגמה 22/);
  await draft(container, quoteDemoMessages.date);
  await click(container, '.send-button');
  assert.equal(guidance(), 'ענו לסוכן כלקוח.');
  assert.equal(transport.current.customer.lead.moveDetails.requestedDate, '2026-11-08');
  assert.match(owner().textContent!, /08\/11\/2026/);
  await click(container, '.photo-help button');
  assert.equal(transport.messages.length, 3, 'Selecting the photo reply only fills the draft');
  await click(container, '.send-button');
  assert.match(owner().textContent!, /תורך לאשר/);
  assert.equal(guidance(), 'עכשיו בדקו את המחיר כבעל העסק.');
  assert.equal(visibleText(owner(), '.compactOwner .latest'), '950 ₪ בחישוב חלקי · נדרשת השלמת מחיר');
  assert.match(element(owner(), '.owner-price-summary').textContent!, /סכום חלקי.*950/s);
  assert.doesNotMatch(customer.textContent!, /950|מחיר מומלץ|סכום חלקי|תמחור ידני/);
  const beforeReview = ['GET /api/demo/owner', ...Array(4).fill(['POST /api/demo/message', 'GET /api/demo/owner']).flat()];
  assert.deepEqual(requests, beforeReview);
  await openReview(container);
  assert.equal(element<HTMLInputElement>(container, '#approved-amount').value, '');
  assert.equal(element<HTMLInputElement>(container, '#photo-confirmation-0').checked, false);
  assert.equal(element<HTMLInputElement>(container, '#scope-confirmation').checked, false);
  assert.match(visibleText(container, 'dialog label[for="photo-confirmation-0"]'), /תמונה.*מקרר/);
  await fill(container, '#approved-amount', '1200');
  await click(container, '#photo-confirmation-0');
  await submitReview(container);
  assert.deepEqual(requests, beforeReview, 'The omitted costs must also be acknowledged');
  await click(container, '#scope-confirmation');
  await submitReview(container);
  assert.deepEqual(requests, [...beforeReview, 'POST /api/demo/owner/action']);
  assert.equal(guidance(), 'חזרו ללקוח ובדקו את ההצעה.');
  assert.match(visibleText(owner(), '.owner-price-summary .amount'), /1,200/);
  assert.equal(visibleText(owner(), '.owner-price-summary summary'), 'פירוט החישוב החלקי (950 ₪)');
  assert.match(customer.textContent!, /1,200/);
  assert.doesNotMatch(customer.textContent!, /950|מחיר מומלץ|סכום חלקי|חישוב חלקי|החישוב החלקי/);
  assert.equal(ownerSnapshot(transport.current).coordinationSummary, null);
  await click(container, '.accept-quote-button');
  assert.deepEqual(requests, [...beforeReview, 'POST /api/demo/owner/action', 'POST /api/demo/message', 'GET /api/demo/owner']);
  assert.equal(transport.current.coordinationSummary?.status, 'PENDING');
  assert.equal(transport.current.coordinationSummary?.acceptedAmount, 1200);
  assert.equal(guidance(), 'ההצעה אושרה. נותר לתאם את ההובלה.');
  assert.equal(visibleText(owner(), '.owner-price-summary summary'), 'פירוט החישוב החלקי (950 ₪)');
  assert.match(customer.textContent!, /ההצעה אושרה · ממתינים לתיאום ידני/);
  assert.match(owner().textContent!, /1,200/);
});

test('possible TV and appliance removal stay in owner review until the TV is confirmed for manual pricing', async t => {
  const initial = freshOwnerState();
  const text = 'עשרה ארגזים ואולי טלוויזיה בתל אביב מרחוב דוגמה א 11 לרחוב דוגמה ב 22, בשני הצדדים קרקע בלי מעלית, 5/1/2027. אתם לוקחים גם את המקרר הישן?';
  const ground = { city: 'תל אביב', floor: 0, elevator: false };
  const result = await processCustomerMessageWithExtractor(initial.customer.lead, text, {
    extractor: () => ({ moveDetails: { items: [{ type: 'box', quantity: 10 }], requestedDate: '2027-01-05',
      pickup: { ...ground, address: 'רחוב דוגמה א 11' }, dropoff: { ...ground, address: 'רחוב דוגמה ב 22' } } }),
    lastQuestion: initial.customer.nextQuestion!, referenceDate: '2026-12-17',
  });
  const transport = ownerTransport(acceptCustomerResult(initial, result));
  const container = await mount(t, transport.fetch);
  assert.equal(container.querySelector('.approve-button'), null);
  const details = await openDetails(container);
  assert.doesNotMatch(visibleText(details, '.items-list'), /טלוויזיה/);
  assert.match(visibleText(details, '.review-list'), /טלוויזיה.*לברר אם לכלול/);
  assert.match(visibleText(details, '.review-list'), /פינוי פריט ישן.*טרם אושר/);
  await closeDialog(container);

  await draft(container, 'כן');
  await click(container, '.send-button');
  assert.match(visibleText(container, '.owner .items'), /טלוויזיה/);
  const review = await openReview(container);
  assert.match(visibleText(review, '.finalization-omissions'), /טלוויזיה.*תמחור ידני/);
  assert.match(visibleText(review, '.review-fields'), /פינוי פריט ישן.*אינו כלול בהצעה/);
  assert.doesNotMatch(visibleText(container, '.customer'), /לברר אם לכלול|תמחור ידני|אינו כלול בהצעה/);
});

test('both owner labels use the actual partial subtotal when box quantity changes', async t => {
  const transport = await partialQuoteTransport(25);
  const subtotal = transport.current.pricingEvaluation!.suggestedAmount!;
  assert.notEqual(subtotal, 950);
  const formatted = subtotal.toLocaleString('he-IL') + ' ₪';
  const container = await mount(t, transport.fetch);
  assert.equal(visibleText(container, '.compactOwner .latest'), formatted + ' בחישוב חלקי · נדרשת השלמת מחיר');
  await openReview(container);
  await fill(container, '#approved-amount', '1190');
  await click(container, '#scope-confirmation');
  await click(container, '#photo-confirmation-0');
  await submitReview(container);
  assert.equal(visibleText(container, '.owner-price-summary summary'), 'פירוט החישוב החלקי (' + formatted + ')');
  assert.match(visibleText(container, '.owner-price-summary .amount'), /1,190/);
  assert.ok(!visibleText(container, '.customer').includes(formatted));
});

test('a scope correction invalidates the offer until the owner recalculates and explicitly approves a new version', async t => {
  const transport = ownerTransport();
  const container = await mount(t, transport.fetch);
  await openReview(container);
  await click(container, '#photo-confirmation-0');
  await submitReview(container);
  const original = transport.current.customer.quote!;
  assert.equal(original.status, 'SENT');
  await draft(container, 'סגור, רק שהפריקה עכשיו בקומה 4');
  await click(container, '.send-button');
  assert.equal(transport.current.customer.quote!.status, 'INVALIDATED');
  assert.equal(transport.current.coordinationSummary, null);
  assert.doesNotMatch(visibleText(container, '.intro'), /חזרו ללקוח ובדקו את ההצעה|ההצעה אושרה/);
  assert.equal(container.querySelector('.accept-quote-button, .approve-button:enabled'), null);
  assert.match(element(container, '.owner').textContent!, /קומה 4/);
  await openDetails(container);
  await click(container, '.recalculate-button');
  assert.equal(transport.current.pricingStale, false);
  assert.equal(visibleText(container, '.intro'), 'עכשיו בדקו את המחיר כבעל העסק.');
  assert.equal(container.querySelector('.accept-quote-button'), null);
  if (container.querySelector('dialog[open]')) await closeDialog(container);
  await openReview(container);
  await click(container, '#photo-confirmation-0');
  await submitReview(container);
  const revised = transport.current.customer.quote!;
  assert.equal(revised.version, original.version + 1);
  assert.notEqual(revised.id, original.id);
  await click(container, '.accept-quote-button');
  assert.deepEqual(transport.messages.at(-1), { message: 'מאשר', quoteId: revised.id, quoteVersion: revised.version });
});

for (const finalAmount of [950, 1234]) {
  test(`partial subtotal requires explicit finalization before sending ${finalAmount}, contextual acceptance and coordination`, async t => {
    const transport = await partialQuoteTransport();
    const evaluation = structuredClone(transport.current.pricingEvaluation!);
    assert.equal(evaluation.suggestedAmount, 950);
    assert.equal(evaluation.completeness, 'PARTIAL_RECOMMENDATION');
    const container = await mount(t, transport.fetch);
    assert.match(element(container, '.message-area').textContent!, /תמונה/);
    assert.doesNotMatch(container.textContent!, /\u2014/u);
    await draft(container, 'טיוטה לפני בדיקת הבעלים');
    assert.doesNotMatch(element(container, '.customer').textContent!, /950/);
    await openReview(container);
    assert.equal(element<HTMLInputElement>(container, '#approved-amount').value, '');
    assert.doesNotMatch(container.textContent!, /\u2014/u);
    assert.match(element(container, 'dialog .calculated-subtotal').textContent!, /סכום חלקי.*950/s);
    assert.match(element(container, 'dialog .finalization-omissions').textContent!, /שידה.*הובלה דורשת תמחור ידני/);
    assert.match(element(container, 'dialog .finalization-omissions').textContent!, /מרחק/);
    assert.doesNotMatch(element(container, 'dialog .finalization-omissions').textContent!, /פירוק|הרכבה/);
    assert.equal(element<HTMLInputElement>(container, '#scope-confirmation').checked, false);
    assert.equal(element<HTMLInputElement>(container, '#photo-confirmation-0').checked, false);
    assert.equal(element<HTMLButtonElement>(container, '.finalization-form button[type="submit"]').disabled, true);
    assert.equal(transport.current.quotes.length, 0);
    await fill(container, '#approved-amount', String(finalAmount));
    await fill(container, '#internal-reason', 'החלטה פרטית לדוגמה');
    await click(container, '#scope-confirmation');
    assert.equal(element<HTMLButtonElement>(container, '.finalization-form button[type="submit"]').disabled, true);
    await click(container, '#photo-confirmation-0');
    assert.equal(element<HTMLButtonElement>(container, '.finalization-form button[type="submit"]').disabled, false);
    await submitReview(container);

    const sent = transport.current.customer.quote!;
    assert.equal(sent.approvedAmount, finalAmount);
    assert.equal(sent.status, 'SENT');
    assert.equal(transport.current.quotes.length, 1);
    assert.equal(transport.current.reviews[0].omittedCostsAcknowledged, true);
    assert.deepEqual(transport.current.reviews[0].reviewedPhotoItemIndices, [0]);
    assert.deepEqual(transport.current.pricingEvaluation, evaluation);
    assert.equal(transport.current.customer.lead.moveDetails.items[0].photoStatus, 'REQUIRED');
    assert.equal(transport.current.customer.requirements.pendingReview.find(requirement => requirement.id === 'item.photo')!.status, 'MISSING');
    assert.equal(container.querySelector('dialog[open]'), null);
    await openDetails(container);
    assert.match(element(container, '.final-quote-amount').textContent!, new RegExp(finalAmount.toLocaleString('he-IL')));
    assert.match(element(container, '.pricing-card h2').textContent!, /חישוב המנוע/);
    assert.match(element(container, '.suggested-price').textContent!, /950/);
    assert.doesNotMatch(element(container, '.pricing-card').textContent!, /בעל העסק נדרש לקבוע ולאשר מחיר סופי/);
    assert.match(element(container, '.pricing-card').textContent!, /המחיר הסופי נקבע ואושר בנפרד/);
    assert.equal(element(container, '.review-badge').textContent, 'הצעת המחיר נשלחה');
    assert.match(element(container, '.photo-decisions').textContent!, /אישר להמשיך ללא תמונה.*התמונה לא התקבלה/);
    assert.doesNotMatch(container.textContent!, /\u2014/u);
    await closeDialog(container);
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטה לפני בדיקת הבעלים');
    assert.match(element(container, '.customer').textContent!, /אישור ההצעה/);
    assert.match(element(container, '.message-area').textContent!, new RegExp(`${finalAmount.toLocaleString('he-IL')} ₪`));
    assert.doesNotMatch(element(container, '.customer').textContent!, /החלטה פרטית לדוגמה|confidence|omittedCostsAcknowledged|scopeFingerprint|pricingEvaluationId/);
    await draft(container, 'כן');
    await click(container, '.send-button');

    assert.deepEqual(transport.messages.at(-1), { message: 'כן', quoteId: sent.id, quoteVersion: sent.version });
    assert.equal(transport.current.customer.lead.status, 'WON');
    assert.equal(transport.current.customer.quote!.acceptance!.amount, finalAmount);
    assert.equal(transport.current.customer.quote!.acceptance!.quoteId, sent.id);
    assert.match(element(container, '.customer').textContent!, /ההצעה אושרה · ממתינים לתיאום ידני/);
    assert.equal(container.querySelector('.accept-quote-button'), null);
    assert.match(element(container, '.message-area').textContent!, /עדיין לא שוריין/);
    assert.doesNotMatch(container.textContent!, /\u2014/u);
    const accepted = structuredClone(transport.current.customer.quote!.acceptance);
    await draft(container, 'מאשר');
    await click(container, '.send-button');
    assert.deepEqual(transport.current.customer.quote!.acceptance, accepted);
    await openDetails(container);
    assert.equal(element(container, '.review-badge').textContent, 'הלקוח אישר את המחיר');
    const summary = element(container, '.coordination-summary');
    assert.match(summary.textContent!, /ממתין לתיאום/);
    assert.match(summary.textContent!, new RegExp(finalAmount.toLocaleString('he-IL')));
    assert.match(summary.textContent!, /מקרר.*שידה.*ארגזים/);
    assert.match(summary.textContent!, /רחוב סינתטי 10.*קומה: 2.*מעלית: לא/);
    assert.match(summary.textContent!, /רחוב סינתטי 20.*קומה: 1.*מעלית: לא/);
    assert.match(summary.textContent!, /2026-11-08.*נדרש תיאום סופי/);
    assert.match(summary.textContent!, /לא נמסרו שירותי פירוק או הרכבה שנדרשים במפורש/);
    assert.match(summary.textContent!, /התמונה עדיין חסרה/);
    assert.doesNotMatch(container.textContent!, /\u2014/u);
    assert.equal(container.querySelectorAll('.coordination-summary').length, 1);
    assert.equal(container.querySelector('.approve-button:enabled'), null);
    await closeDialog(container);
    await click(container, '.reset-button');
    await click(container, '.confirm-replace');
    assert.equal(transport.current.customer.quote, undefined);
    assert.equal(transport.current.coordinationSummary, null);
    assert.equal(transport.current.quotes.length, 0);
    assert.equal(transport.current.reviews.length, 0);
    await openDetails(container);
    assert.equal(container.querySelector('.coordination-summary'), null);
    assert.equal(container.querySelector('.final-quote-card'), null);
    assert.doesNotMatch(element(container, '.customer').textContent!, /ההצעה אושרה/);
  });
}

test('manual pricing starts empty and invalid final totals cannot be submitted', async t => {
  const transport = await partialQuoteTransport();
  const state = transport.current;
  state.customer.lead.moveDetails.items = [{ ...createMoveItem('dresser'), quantity: 1 }];
  state.customer.requirements = evaluateRequirements(state.customer.lead);
  state.customer.nextQuestion = state.customer.requirements.nextQuestion;
  Object.assign(state, generatePricing(state, new Date('2026-10-07T09:00:00Z')));
  assert.equal(state.pricingEvaluation!.suggestedAmount, null);
  const container = await mount(t, transport.fetch);
  await openDetails(container);
  assert.match(element(container, '.price-metrics').textContent!, /לא זמין/);
  await closeDialog(container);
  await openReview(container);
  assert.equal(element<HTMLInputElement>(container, '#approved-amount').value, '');
  assert.match(element(container, 'dialog .calculated-subtotal').textContent!, /נדרש תמחור ידני/);
  assert.doesNotMatch(container.textContent!, /\u2014/u);
  await click(container, '#scope-confirmation');
  for (const invalid of ['', '0', '-10', '1.234', 'Infinity']) {
    await fill(container, '#approved-amount', invalid);
    assert.equal(element<HTMLButtonElement>(container, '.finalization-form button[type="submit"]').disabled, true);
    await act(async () => element(container, '.finalization-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
    assert.match(element(container, '[role="alert"]').textContent!, /מחיר סופי חיובי/);
    assert.equal(transport.current.quotes.length, 0);
  }
  await fill(container, '#approved-amount', '777');
  await submitReview(container);
  assert.equal(transport.current.customer.quote!.approvedAmount, 777);
  assert.equal(transport.current.pricingEvaluation!.suggestedAmount, null);
});

test('a rejected price input preserves the entered total and acknowledgements without creating a quote', async t => {
  const transport = await partialQuoteTransport();
  const container = await mount(t, async (url, init) => url === '/api/demo/owner/action'
    ? Response.json({ error: { code: 'INVALID_OWNER_ACTION', message: 'יש לבדוק את הסכום.' } }, { status: 400 })
    : transport.fetch(url, init));
  await openReview(container);
  await fill(container, '#approved-amount', '1200');
  await fill(container, '#internal-reason', 'הערה פרטית שנשמרת');
  await click(container, '#scope-confirmation');
  await click(container, '#photo-confirmation-0');
  await submitReview(container);
  assert.match(element(container, 'dialog [role="alert"]').textContent!, /יש לבדוק את הסכום/);
  assert.equal(element<HTMLInputElement>(container, '#approved-amount').value, '1200');
  assert.equal(element<HTMLInputElement>(container, '#internal-reason').value, 'הערה פרטית שנשמרת');
  assert.equal(element<HTMLInputElement>(container, '#scope-confirmation').checked, true);
  assert.equal(element<HTMLInputElement>(container, '#photo-confirmation-0').checked, true);
  assert.equal(transport.current.quotes.length, 0);
  assert.equal(transport.current.reviews.length, 0);
});

test('a stale review closes the outdated form and requires a read before any new decision', async t => {
  const transport = await partialQuoteTransport();
  let attempts = 0;
  const container = await mount(t, async (url, init) => {
    if (url === '/api/demo/owner/action') {
      attempts++;
      return Response.json({ error: { code: 'STALE_REVIEW', message: 'הפנייה השתנתה. יש לרענן לפני אישור.' } }, { status: 409 });
    }
    return transport.fetch(url, init);
  });
  await openReview(container);
  await fill(container, '#approved-amount', '1200');
  await click(container, '#scope-confirmation');
  await click(container, '#photo-confirmation-0');
  await submitReview(container);
  assert.match(element(container, '[role="alert"]').textContent!, /הפנייה השתנתה/);
  assert.equal(container.querySelector('dialog[open], .approve-button:enabled, .accept-quote-button'), null);
  await click(container, '.error-banner button');
  await openReview(container);
  assert.equal(element<HTMLInputElement>(container, '#approved-amount').value, '');
  assert.equal(element<HTMLInputElement>(container, '#scope-confirmation').checked, false);
  assert.equal(element<HTMLInputElement>(container, '#photo-confirmation-0').checked, false);
  assert.equal(attempts, 1);
  assert.equal(transport.current.quotes.length, 0);
});

test('explicit dresser disassembly is shown without claiming unknown assembly is required', async t => {
  const transport = await partialQuoteTransport();
  const state = transport.current;
  state.customer.lead.moveDetails.items[1].requiresDisassembly = true;
  state.customer.requirements = evaluateRequirements(state.customer.lead);
  state.customer.nextQuestion = state.customer.requirements.nextQuestion;
  Object.assign(state, generatePricing(state, new Date('2026-10-07T09:00:00Z')));
  const container = await mount(t, transport.fetch);
  await openDetails(container);
  assert.match(element(container, '.omitted-list').textContent!, /פירוק של השידה: נדרש תמחור ידני/);
  assert.doesNotMatch(element(container, '.omitted-list').textContent!, /הרכבה/);
  assert.match(element(container, '.review-reasons').textContent!, /שידה: נדרש תמחור ידני עבור פירוק/);
  assert.equal(state.customer.lead.moveDetails.items[1].requiresAssembly, null);
});

test('unknown relevant wardrobe services remain a clarification rather than a declared requirement', async t => {
  const transport = await partialQuoteTransport();
  const state = transport.current;
  state.customer.lead.moveDetails.items[1] = { ...createMoveItem('wardrobe'), quantity: 1, sizeCategory: 'LARGE' };
  state.customer.requirements = evaluateRequirements(state.customer.lead);
  state.customer.nextQuestion = state.customer.requirements.nextQuestion;
  Object.assign(state, generatePricing(state, new Date('2026-10-07T09:00:00Z')));
  const container = await mount(t, transport.fetch);
  await openDetails(container);
  assert.match(element(container, '.omitted-list').textContent!, /צורך בפירוק \/ הרכבה של הארון: נדרש בירור/);
  assert.doesNotMatch(element(container, '.omitted-list').textContent!, /פירוק והרכבה של הארון: נדרש תמחור ידני/);
  assert.match(element(container, '.review-reasons').textContent!, /ארון: צורך בפירוק או בהרכבה טרם הובהר/);
});

test('complete recommendation with its photo received is sent only after the explicit owner click', async t => {
  const transport = ownerTransport();
  const state = transport.current;
  state.customer.lead.moveDetails.items[0].photoStatus = 'RECEIVED';
  state.customer.requirements = evaluateRequirements(state.customer.lead);
  state.customer.nextQuestion = state.customer.requirements.nextQuestion;
  Object.assign(state, generatePricing(state, new Date('2026-10-07T09:00:00Z')));
  const container = await mount(t, transport.fetch);
  await openReview(container);
  assert.equal(transport.current.quotes.length, 0);
  assert.equal(container.querySelector('#photo-confirmation-0'), null);
  await submitReview(container);
  assert.equal(transport.current.quotes.length, 1);
  assert.equal(transport.current.customer.quote!.status, 'SENT');
  await openDetails(container);
  assert.equal(element(container, '.review-badge').textContent, 'הצעת המחיר נשלחה');
});

test('the owner alone sees the recommendation, breakdown, omissions and review reasons', async t => {
  const transport = ownerTransport();
  const container = await mount(t, transport.fetch);
  assert.equal(container.querySelector('.pricing-card'), null);
  assert.doesNotMatch(element(container, '.customer').textContent!, /900|suggestedAmount|internalReason|מחיר מומלץ/);
  await openDetails(container);
  assert.ok(container.querySelector('.pricing-card'));
  assert.match(element(container, '.suggested-price').textContent!, /900/);
  assert.match(element(container, '.price-metrics').textContent!, /75%/);
  assert.equal(container.querySelectorAll('.price-breakdown > li').length, 4);
  assert.equal(container.querySelectorAll('.omitted-list > li').length, 0);
  assert.match(container.textContent!, /המלצה מלאה/);
  assert.match(element(container, '.review-reasons').textContent!, /תעריף המרחק הוא הנחת עבודה זמנית/);
  assert.match(container.textContent!, /נדרש אישור בעל העסק/);
  await closeDialog(container);
  assert.equal(container.querySelector('.pricing-card'), null);
  assert.doesNotMatch(element(container, '.customer').textContent!, /900|suggestedAmount|מחיר מומלץ/);
});

test('reported large refrigerator and 15 boxes show a current full recommendation with synthetic distance and enabled owner actions', async t => {
  const transport = ownerTransport();
  const state = transport.current;
  const lead = state.customer.lead;
  const [refrigerator, boxes] = lead.moveDetails.items;
  refrigerator.quantity = null;
  refrigerator.dimensions = { width: null, height: null, depth: null };
  refrigerator.requiresDisassembly = refrigerator.requiresAssembly = null;
  boxes.requiresDisassembly = boxes.requiresAssembly = null;
  lead.moveDetails.pickup = { city: 'רמת גן', address: 'ביאליק 20', floor: 2, elevator: false };
  lead.moveDetails.dropoff = { city: 'תל אביב', address: 'סלמה 37', floor: 2, elevator: false };
  lead.moveDetails.requestedDate = '2026-11-08';
  lead.messages = [
    { id: 'customer-inventory', sender: 'CUSTOMER', timestamp: lead.createdAt,
      text: 'צריך להעביר מקרר גדול מרמת גן לתל אביב. האיסוף מביאליק 20, קומה 2 בלי מעלית. יש גם בערך 15 ארגזים.' },
    { id: 'customer-photo', sender: 'CUSTOMER', timestamp: lead.createdAt, text: 'אין לי כרגע' },
    { id: 'agent-review', sender: 'AGENT', timestamp: lead.createdAt, text: 'הפרטים ממתינים לבדיקה ותמחור אצל בעל העסק.' },
  ];
  state.customer.requirements = evaluateRequirements(lead);
  state.customer.nextQuestion = state.customer.requirements.nextQuestion;
  state.customer.responseText = lead.messages.at(-1)!.text;
  state.pricingContext = {};
  Object.assign(state, generatePricing(state));

  assert.equal(state.customer.lead.moveDetails.items[0].quantity, null);
  assert.equal(state.pricingEvaluation!.inputSnapshot.moveDetails.items[0].quantity, 1);
  assert.equal(state.pricingEvaluation!.suggestedAmount, 1150);
  assert.deepEqual(state.pricingEvaluation!.priceRange, { min: 950, max: 1350 });
  assert.equal(state.pricingEvaluation!.confidence, 60);
  assert.equal(state.pricingEvaluation!.status, 'MANUAL_REVIEW_REQUIRED');
  assert.equal(state.pricingEvaluation!.humanApprovalRequired, true);
  assert.equal(state.pricingEvaluation!.completeness, 'COMPLETE_RECOMMENDATION');

  const container = await mount(t, transport.fetch);
  assert.match(element(container, '.message-area').textContent!, /אין לי כרגע/);
  assert.doesNotMatch(element(container, '.message-area').textContent!, /₪|מחיר ההובלה הוא/);
  assert.equal(container.querySelector('.pricing-card'), null);
  await openDetails(container);
  assert.match(element(container, '.suggested-price').textContent!, /1,150/);
  assert.match(element(container, '.price-metrics').textContent!, /950.*1,350.*60%/);
  assert.equal(container.querySelector('.stale-banner'), null);
  assert.match(element(container, '.pricing-card').textContent!, /המלצה מלאה/);
  assert.match(element(container, '.pricing-card').textContent!, /מרחק הדגמה סינתטי: 20 ק״מ \(נתון זמני, לא מדידת מפה\)/);
  const rows = [...container.querySelectorAll('.price-breakdown > li')];
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map(row => row.querySelector('strong')!.textContent), [
    'מקרר גדול', '15 ארגזים', 'מרחק המסלול', 'קומות ללא מעלית באיסוף', 'קומות ללא מעלית בפריקה',
  ]);
  assert.deepEqual(rows.map(row => row.querySelector('b')!.textContent!.replace(/[^\d]/g, '')), ['425', '150', '75', '250', '250']);
  assert.equal(container.querySelectorAll('.omitted-list > li').length, 0);
  const reviewText = element(container, '.review-reasons').textContent!;
  assert.match(reviewText, /התמחור מניח מקרר אחד/);
  assert.match(reviewText, /מקרר: חסרים צילום או מידות מלאות/);
  assert.doesNotMatch(reviewText, /כמות הפריט חסרה|כמות המקררים חסרה|צורך בפירוק או בהרכבה טרם הובהר/);
  for (const action of ['שנה מחיר', 'בקש מידע נוסף', 'עצור אוטומציה לטיפול ידני']) {
    const button = [...container.querySelectorAll<HTMLButtonElement>('dialog button')].find(button => button.textContent === action);
    assert.equal(button?.disabled, false, action);
  }
  assert.equal(element<HTMLButtonElement>(container, '.approve-button').disabled, false);
  assert.equal(element<HTMLButtonElement>(container, '.recalculate-button').disabled, false);
  assert.deepEqual(state.reviews, []);
  assert.ok(state.customer.lead.messages.every(message => message.sender !== 'HUMAN'));
  await closeDialog(container);
  assert.doesNotMatch(element(container, '.customer').textContent!, /1,150|suggestedAmount|מרחק הדגמה סינתטי/);
  assert.doesNotMatch(element(container, '.message-area').textContent!, /₪|מחיר ההובלה הוא/);
});

test('owner review wording merges equivalent notes but preserves distinct item issues and all confidence deductions', async t => {
  const transport = ownerTransport();
  const evaluation = transport.current.pricingEvaluation!;
  // Rendering-only fixture: equivalent adapter notes can have different internal codes.
  evaluation.reviewReasons = [
    { code: 'ADAPTER_REVIEW_A', message: 'נדרש אישור לתנאי ההובלה', confidenceDeduction: 2 },
    { code: 'ADAPTER_REVIEW_B', message: 'נדרש אישור לתנאי ההובלה', confidenceDeduction: 3 },
    { code: 'ITEM_0_VISUAL_EVIDENCE', message: 'Missing visual evidence', confidenceDeduction: 4 },
    { code: 'ITEM_1_VISUAL_EVIDENCE', message: 'Missing visual evidence', confidenceDeduction: 6 },
  ];
  evaluation.confidence = 85;
  const container = await mount(t, transport.fetch);
  await openDetails(container);
  const notes = [...container.querySelectorAll('.review-reasons li')];
  assert.equal(notes.length, 3);
  assert.deepEqual(notes.map(note => note.textContent), [
    'נדרש אישור לתנאי ההובלה',
    'מקרר: חסרים צילום או מידות מלאות',
    'ארגזים: חסרים צילום או מידות מלאות',
  ]);
  const confidence = element<HTMLDetailsElement>(container, '.confidence-details');
  assert.equal(confidence.open, false);
  assert.deepEqual([...confidence.querySelectorAll('small')].map(note => note.textContent), [
    'הפחתה בציון: 5', 'הפחתה בציון: 4', 'הפחתה בציון: 6',
  ]);
  assert.match(element(container, '.price-metrics').textContent!, /85%/);
  assert.equal(evaluation.reviewReasons.length, 4);
  assert.deepEqual(evaluation.reviewReasons.map(reason => reason.confidenceDeduction), [2, 3, 4, 6]);
});

for (const assembly of [null, true]) {
  test(`mixed refrigerator, wardrobe and boxes separate supported pricing from manual work with assembly ${assembly}`, async t => {
    const transport = ownerTransport();
    const state = transport.current;
    const lead = state.customer.lead;
    lead.moveDetails.items = [
      { ...createMoveItem('refrigerator'), sizeCategory: 'LARGE', photoStatus: 'NOT_AVAILABLE' },
      { ...createMoveItem('wardrobe'), sizeCategory: 'די גדול', dimensionsAvailable: false,
        requiresDisassembly: true, requiresAssembly: assembly },
      { ...createMoveItem('box'), quantity: 15 },
    ];
    lead.moveDetails.pickup = { city: 'רמת גן', address: 'ביאליק 20', floor: 2, elevator: false };
    lead.moveDetails.dropoff = { city: 'תל אביב', address: 'סלמה 37', floor: 3, elevator: true };
    lead.moveDetails.requestedDate = '2026-11-08';
    lead.messages = [
      { id: 'customer-mixed-inventory', sender: 'CUSTOMER', timestamp: lead.createdAt,
        text: 'מקרר גדול, ארון די גדול לפירוק ו-15 ארגזים. אין לי מידות או תמונה כרגע.' },
      { id: 'agent-review', sender: 'AGENT', timestamp: lead.createdAt,
        text: 'הפרטים יעברו לבדיקה ותמחור אצל בעל העסק.' },
    ];
    state.customer.requirements = evaluateRequirements(lead);
    state.customer.nextQuestion = state.customer.requirements.nextQuestion;
    state.customer.responseText = lead.messages.at(-1)!.text;
    state.pricingContext = {};
    Object.assign(state, generatePricing(state));

    const evaluation = state.pricingEvaluation!;
    assert.equal(evaluation.suggestedAmount, 900);
    assert.deepEqual(evaluation.priceRange, { min: 750, max: 1050 });
    assert.equal(evaluation.completeness, 'PARTIAL_RECOMMENDATION');
    assert.equal(evaluation.status, 'MANUAL_REVIEW_REQUIRED');
    assert.equal(evaluation.humanApprovalRequired, true);
    assert.ok(evaluation.confidence > 0);
    if (assembly === null) {
      assert.equal(state.customer.requirements.readyForPricing, false);
      assert.match(state.customer.nextQuestion!.text, /האם נדרשת הרכבה/);
    }
    assert.deepEqual(state.customer.lead.moveDetails.items.map(item => item.quantity), [null, null, 15]);
    assert.deepEqual(evaluation.inputSnapshot.moveDetails.items.map(item => item.quantity), [1, 1, 15]);
    assert.equal(new Set(evaluation.reviewReasons.map(reason => reason.code)).size, evaluation.reviewReasons.length);

    const container = await mount(t, transport.fetch);
    assert.match(element(container, '.message-area').textContent!, /ארון די גדול לפירוק/);
    assert.doesNotMatch(element(container, '.message-area').textContent!, /₪|מחיר ההובלה הוא/);
    await openDetails(container);
    const pricing = element(container, '.pricing-card');
    assert.match(element(container, '.suggested-price').textContent!, /900/);
    assert.match(element(container, '.price-metrics').textContent!, /750.*1,050/);
    assert.match(pricing.textContent!, /המלצה חלקית/);
    assert.match(pricing.textContent!, /נדרש אישור בעל העסק/);
    assert.equal(container.querySelector('.stale-banner'), null);
    assert.deepEqual([...pricing.querySelectorAll('h3')].map(heading => heading.textContent), [
      'תומחר', 'דורש תמחור ידני', 'מה דורש בדיקה',
    ]);
    const rows = [...container.querySelectorAll('.price-breakdown > li')];
    assert.deepEqual(rows.map(row => row.querySelector('strong')!.textContent), [
      'מקרר גדול', '15 ארגזים', 'מרחק המסלול', 'קומות ללא מעלית באיסוף',
    ]);
    assert.deepEqual(rows.map(row => row.querySelector('b')!.textContent!.replace(/[^\d]/g, '')), ['425', '150', '75', '250']);
    assert.match(element(container, '.pricing-scope').textContent!, /תמחור המדרגות כולל את הפריטים שתומחרו בלבד/);
    assert.match(pricing.textContent!, /מרחק הדגמה סינתטי: 20 ק״מ/);
    const omitted = element(container, '.omitted-list').textContent!;
    assert.match(omitted, /ארון: הובלה דורשת תמחור ידני/);
    assert.match(omitted, assembly ? /פירוק והרכבה של הארון: נדרש תמחור ידני/ : /פירוק של הארון: נדרש תמחור ידני/);
    assert.match(omitted, /מידות הארון: נדרשת השלמה או בדיקה/);
    assert.match(omitted, /נשיאה וגישה עבור הארון: דורשות בדיקה ותמחור ידני/);
    assert.doesNotMatch(pricing.textContent!, /REFRIGERATOR|UNSUPPORTED_ITEM|ASSEMBLY_DISASSEMBLY|ITEM_DIMENSIONS/);
    const review = element(container, '.review-reasons').textContent!;
    assert.match(review, /התמחור מניח מקרר אחד וארון אחד/);
    assert.doesNotMatch(review, /כמות הפריט חסרה|כמות המקררים חסרה|לא ידוע אם הפריט נכנס במעלית/);
    const wardrobeNotes = [...container.querySelectorAll('.review-reasons li')]
      .map(note => note.firstChild!.textContent).filter(label => label?.startsWith('ארון:'));
    assert.equal(wardrobeNotes.length, 3);
    assert.equal(new Set(wardrobeNotes).size, 3);
    assert.deepEqual(state.reviews, []);
    assert.ok(state.customer.lead.messages.every(message => message.sender !== 'HUMAN'));
    await closeDialog(container);
    assert.equal(container.querySelector('.pricing-card'), null);
    assert.doesNotMatch(element(container, '.message-area').textContent!, /₪|מחיר ההובלה הוא/);
  });
}

test('omitted refrigerator uses a Hebrew label even when no appliance price can be recommended', async t => {
  const transport = ownerTransport();
  const state = transport.current;
  state.customer.lead.moveDetails.items[0].quantity = null;
  state.pricingContext.inventoryComplete = false;
  Object.assign(state, generatePricing(state));
  const container = await mount(t, transport.fetch);
  await openDetails(container);
  const omitted = element(container, '.omitted-list').textContent!;
  assert.match(omitted, /מקרר: נדרש בירור לתמחור/);
  assert.doesNotMatch(omitted, /REFRIGERATOR/);
});

test('owner sees unavailable wardrobe dimensions as unresolved alongside both requested services', async t => {
  const transport = ownerTransport();
  const state = transport.current;
  state.customer.lead.moveDetails.items.push({ ...createMoveItem('wardrobe'), quantity: 1,
    dimensionsAvailable: false, requiresDisassembly: true, requiresAssembly: true });
  state.customer.requirements = evaluateRequirements(state.customer.lead);
  state.customer.nextQuestion = state.customer.requirements.nextQuestion;
  Object.assign(state, generatePricing(state));
  const container = await mount(t, transport.fetch);
  await openDetails(container);
  assert.match(element(container, '.items-list').textContent!, /מידות לא זמינות כרגע.*ממתינות להשלמה/);
  assert.match(element(container, '.items-list').textContent!, /פירוק: כן.*הרכבה: כן/);
  assert.match(element(container, '.missing-list').textContent!, /מידות הארון: לא זמינות כרגע/);
  assert.doesNotMatch(element(container, '.missing-card').textContent!, /בדיקת תמחור/);
  assert.match(element(container, '.owner-review-card').textContent!, /ארון: דורש בדיקת תמחור/);
  assert.doesNotMatch(container.textContent!, /בדיקת תמיכה בסוג הפריט/);
  assert.match(element(container, '.review-reasons').textContent!, /הלקוח אינו יכול למסור את כל המידות כרגע/);
  assert.match(element(container, '.pricing-card').textContent!, /המלצה חלקית/);
  assert.equal(state.customer.requirements.readyForPricing, false);
  assert.deepEqual(state.reviews, []);
});

test('approval updates both views immediately and exposes only the approved quote to the customer', async t => {
  const transport = ownerTransport();
  const container = await mount(t, transport.fetch);
  await draft(container, 'טיוטה נשמרת');
  await openReview(container);
  assert.equal(transport.current.quotes.length, 0);
  assert.equal(element<HTMLInputElement>(container, '#photo-confirmation-0').checked, false);
  await click(container, '#photo-confirmation-0');
  await submitReview(container);
  assert.equal(transport.current.reviews[0].decision, 'APPROVED');
  assert.equal(transport.current.customer.lead.status, 'QUOTE_SENT');
  assert.doesNotMatch(visibleText(container, '.owner-price-summary summary'), /חלקי/);
  await openDetails(container);
  assert.match(element(container, '.owner-history').textContent!, /900/);
  await closeDialog(container);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטה נשמרת');
  assert.match(element(container, '.message-area').textContent!, /900 ₪/);
  assert.doesNotMatch(container.textContent!, /suggestedAmount|internalReason|pricingEvaluationId|confidence/);
  assert.equal(transport.current.customer.quote!.approvedAmount, 900);
  await openDetails(container);
  assert.equal(container.querySelector('.approve-button:enabled'), null);
  assert.equal(transport.current.reviews.length, 1);
});

test('adjust form submits positive price and private reason while preserving suggestion', async t => {
  const transport = ownerTransport();
  const container = await mount(t, transport.fetch);
  await openDetails(container);
  await buttonNamed(container, 'שנה מחיר');
  assert.equal(element<HTMLInputElement>(container, '#approved-amount').value, '');
  assert.equal(element<HTMLInputElement>(container, '#scope-confirmation').checked, false);
  assert.equal(element<HTMLInputElement>(container, '#photo-confirmation-0').checked, false);
  await fill(container, '#approved-amount', '950');
  await fill(container, '#internal-reason', 'תוספת פנימית לבדיקה');
  await click(container, '#scope-confirmation');
  await click(container, '#photo-confirmation-0');
  await submitReview(container);
  assert.equal(transport.current.reviews[0].suggestedAmount, 900);
  assert.equal(transport.current.reviews[0].approvedAmount, 950);
  await openDetails(container);
  assert.match(element(container, '.owner-history').textContent!, /תוספת פנימית/);
  assert.doesNotMatch(element(container, '.customer').textContent!, /תוספת פנימית|suggestedAmount/);
  await closeDialog(container);
  assert.match(element(container, '.message-area').textContent!, /950 ₪/);
  assert.doesNotMatch(container.textContent!, /תוספת פנימית|suggestedAmount/);
});

test('invalid adjustment is blocked by form and handler validation while preserving the draft', async t => {
  const transport = ownerTransport();
  const container = await mount(t, transport.fetch);
  await openReview(container);
  await buttonNamed(container, 'שנה מחיר');
  assert.equal(element<HTMLInputElement>(container, '#approved-amount').value, '');
  assert.equal(element<HTMLButtonElement>(container, '.finalization-form button[type="submit"]').disabled, true);
  await fill(container, '#approved-amount', '-1');
  assert.equal(element<HTMLInputElement>(container, '#approved-amount').checkValidity(), false);
  await act(async () => element(container, '.owner-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
  assert.match(element(container, '[role="alert"]').textContent!, /חיובי/);
  assert.equal(element<HTMLInputElement>(container, '#approved-amount').value, '-1');
  assert.equal(transport.current.reviews.length, 0);
});

test('an owner question reaches the customer and blocks stale approval', async t => {
  const transport = ownerTransport();
  const container = await mount(t, transport.fetch);
  await openDetails(container);
  await buttonNamed(container, 'בקש מידע נוסף');
  await fill(container, '#owner-question', 'האם יש קושי בחניה?');
  await buttonNamed(container, 'שלח שאלה ללקוח');
  assert.equal(transport.current.reviews[0].decision, 'REQUEST_MORE_INFO');
  assert.match(element(container, '.owner-next-action').textContent!, /ממתינים/);
  await openDetails(container);
  assert.match(element(container, '.owner-history').textContent!, /אושר: טרם אושר/);
  assert.doesNotMatch(container.textContent!, /\u2014/u);
  assert.match(element(container, '.stale-banner').textContent!, /אינה עדכנית/);
  assert.equal(container.querySelector('.approve-button:enabled'), null);
  await closeDialog(container);
  assert.match(element(container, '.message-area').textContent!, /האם יש קושי בחניה/);
});

test('human takeover and reset are reflected across owner and customer views', async t => {
  const transport = ownerTransport();
  const container = await mount(t, transport.fetch);
  await openDetails(container);
  await buttonNamed(container, 'עצור אוטומציה לטיפול ידני');
  assert.notEqual(transport.current.customer.lead.status, 'HUMAN_HANDOFF');
  await buttonNamed(container, 'אשר עצירה והמשך ידני');
  assert.equal(transport.current.customer.lead.status, 'HUMAN_HANDOFF');
  assert.match(visibleText(container, '.intro'), /המשך הטיפול ידני מחוץ להדגמה/);
  assert.equal(container.querySelector('dialog[open]'), null);
  assert.match(container.textContent!, /האוטומציה נעצרה/);
  assert.match(element(container, '.message-area').textContent!, /האוטומציה בהדגמה נעצרה/);
  await click(container, '.reset-button');
  await click(container, '.confirm-replace');
  assert.equal(transport.current.pricingEvaluation, null);
  assert.equal(transport.current.reviews.length, 0);
  assert.equal(container.querySelector('.owner-history'), null);
  await openDetails(container);
  assert.match(container.textContent!, /ההמלצה תופיע לאחר השלמת/);
});

for (const acceptingQuote of [false, true]) {
  test(`expired ${acceptingQuote ? 'quote acceptance' : 'customer message'} clears stale bindings and recovers by explicit GET without replay`, async t => {
    let initial = sampleOwnerState();
    if (acceptingQuote) {
      const owner = ownerSnapshot(initial);
      initial = applyOwnerAction(initial, { action: 'APPROVE', leadId: owner.customer.lead.id,
        revision: owner.revision, pricingEvaluationId: owner.pricingEvaluation!.id,
        scopeConfirmed: true, reviewedPhotoItemIndices: owner.pendingPhotoItemIndices });
    }
    const oldQuote = initial.customer.quote;
    const fresh = freshOwnerState();
    const recovery = deferred();
    let expired = false;
    let recovered = false;
    const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    const container = await mount(t, async (url, init) => {
      requests.push({ url, method: init?.method ?? 'GET', ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) });
      if (url === '/api/demo/message') {
        if (!expired) {
          expired = true;
          return Response.json({ error: { code: 'SESSION_EXPIRED', message: 'תוקף ההדגמה הסתיים.' } }, { status: 401 });
        }
        assert.equal(recovered, true, 'A second mutation requires completed explicit recovery');
        fresh.revision++;
        return Response.json(fresh.customer);
      }
      assert.equal(url, '/api/demo/owner', 'No reset or other mutation may be used to recover');
      if (expired && !recovered) return recovery.promise;
      return Response.json(ownerSnapshot(recovered ? fresh : initial));
    });
    await openDetails(container);
    assert.ok(container.querySelector('.pricing-card'));
    await closeDialog(container);
    const savedDraft = acceptingQuote ? 'מאשר' : 'טיוטה שצריך לשמור';
    await draft(container, savedDraft);
    await click(container, '.send-button');
    const submissions = () => requests.filter(request => request.url === '/api/demo/message');
    assert.equal(submissions().length, 1);
    assert.deepEqual(submissions()[0].body, { message: savedDraft,
      ...(oldQuote ? { quoteId: oldQuote.id, quoteVersion: oldQuote.version } : {}) });
    assert.match(element(container, '.session-recovery').textContent!, /תוקף ההדגמה הסתיים/);
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, savedDraft);
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').disabled, true);
    assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
    assert.equal(element<HTMLButtonElement>(container, '.reset-button').disabled, true);
    assert.equal(container.querySelector('.message.out'), null);
    assert.equal(container.querySelector('.debug-panel'), null);
    assert.equal(container.querySelector('.pricing-card'), null);
    const beforeRecovery = requests.length;
    await click(container, '.reset-button');
    await click(container, '.send-button');
    assert.equal(requests.length, beforeRecovery);
    await buttonNamed(container, 'התחלת הדגמה חדשה');
    assert.equal(requests.length, beforeRecovery + 1);
    assert.deepEqual(requests.at(-1), { url: '/api/demo/owner', method: 'GET' });
    assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
    recovered = true;
    await act(async () => recovery.resolve(Response.json(ownerSnapshot(fresh))));
    assert.ok(!container.querySelector('.session-recovery'));
    assert.equal(submissions().length, 1, 'Recovery cannot replay a message or acceptance');
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, savedDraft);
    assert.equal(document.activeElement?.id, 'conversation', 'Recovery returns focus without opening the keyboard');
    await openDetails(container);
    assert.equal(container.querySelector('.final-quote-card'), null);
    assert.equal(container.querySelector('.coordination-summary'), null);
    assert.equal(container.querySelector('.owner-history'), null);
    assert.equal(container.querySelector('.owner-price-summary, .approve-button:enabled'), null);
    await closeDialog(container);
    assert.equal(submissions().length, 1);
    await click(container, '.send-button');
    assert.equal(submissions().length, 2);
    assert.deepEqual(submissions()[1].body, { message: savedDraft }, 'New manual submission has no stale quote ID or version');
  });
}

test('recovery keeps a cancellation draft without rebinding it to a resumed quote', async t => {
  const sample = sampleOwnerState();
  const offer = applyOwnerAction(sample, { action: 'APPROVE', leadId: sample.customer.lead.id,
    revision: sample.revision, pricingEvaluationId: sample.pricingEvaluation!.id,
    reviewedPhotoItemIndices: ownerSnapshot(sample).pendingPhotoItemIndices });
  async function turn(state: typeof offer, text: string) {
    return acceptCustomerResult(state, await processCustomerMessageWithExtractor(state.customer.lead, text, {
      lastQuestion: state.customer.nextQuestion!, extractor: () => ({}),
    }));
  }
  const cancelling = await turn(offer, 'אני רוצה לבטל את ההובלה');
  const resumed = ownerTransport(await turn(cancelling, 'לא'));
  const confirmationId = cancelling.customer.nextQuestion!.confirmationId;
  assert.ok(confirmationId);
  const attempts: unknown[] = [];
  const container = await mount(t, async (url, init) => {
    if (attempts.length) return resumed.fetch(url, init);
    if (url === '/api/demo/owner') return Response.json(ownerSnapshot(cancelling));
    attempts.push(JSON.parse(init!.body as string));
    return Response.json({ error: { code: 'STALE_REVIEW', message: 'השאלה השתנתה.' } }, { status: 409 });
  });
  await draft(container, 'כן');
  await click(container, '.send-button');
  assert.deepEqual(attempts, [{ message: 'כן', confirmationId }]);
  await buttonNamed(container, 'רענון השיחה');
  const field = element<HTMLTextAreaElement>(container, '#customer-message');
  assert.equal(field.value, 'כן');
  assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
  assert.match(element(container, '#composer').textContent!, /השאלה השתנתה/);
  await act(async () => {
    field.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  });
  assert.deepEqual(resumed.messages, []);
  assert.equal(ownerSnapshot(resumed.current).coordinationSummary, null);
  await draft(container, 'אני מאשר את ההצעה');
  await click(container, '.send-button');
  assert.deepEqual(resumed.messages, [{ message: 'אני מאשר את ההצעה',
    quoteId: offer.customer.quote!.id, quoteVersion: offer.customer.quote!.version }]);
  assert.equal(resumed.current.coordinationSummary?.status, 'PENDING');
});

test('an expired owner mutation clears finalization and is never replayed after explicit session recovery', async t => {
  const initial = sampleOwnerState();
  const fresh = freshOwnerState();
  const before = structuredClone(initial);
  let expired = false;
  const actions: Array<Record<string, unknown>> = [];
  const requests: string[] = [];
  const container = await mount(t, async (url, init) => {
    requests.push(url);
    if (url === '/api/demo/owner/action') {
      actions.push(JSON.parse(init!.body as string));
      expired = true;
      return Response.json({ error: { code: 'SESSION_EXPIRED', message: 'תוקף ההדגמה הסתיים.' } }, { status: 401 });
    }
    assert.equal(url, '/api/demo/owner');
    return Response.json(ownerSnapshot(expired ? fresh : initial));
  });
  await draft(container, 'טיוטת לקוח שלא נשלחה');
  await openDetails(container);
  await buttonNamed(container, 'שנה מחיר');
  await fill(container, '#approved-amount', '1234');
  await click(container, '#scope-confirmation');
  await click(container, '#photo-confirmation-0');
  await submitReview(container);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].action, 'ADJUST_PRICE');
  assert.ok(container.querySelector('.session-recovery'));
  assert.equal(container.querySelector('.finalization-form'), null);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטת לקוח שלא נשלחה');
  assert.deepEqual(initial, before, 'Rejected owner request cannot create a quote or review');
  const beforeRecovery = requests.length;
  await buttonNamed(container, 'התחלת הדגמה חדשה');
  assert.equal(requests.length, beforeRecovery + 1);
  assert.equal(requests.at(-1), '/api/demo/owner');
  assert.equal(actions.length, 1);
  await openDetails(container);
  assert.equal(container.querySelector('.finalization-form'), null);
  assert.equal(container.querySelector('.owner-history'), null);
  assert.equal(container.querySelector('.final-quote-card'), null);
  assert.equal(actions.length, 1, 'Neither reconnect nor opening details can replay the owner mutation');
  assert.equal(fresh.reviews.length, 0);
});

test('the public entry flow starts with an empty customer conversation and offers no prepared-lead action in either role', async t => {
  const transport = ownerTransport(freshOwnerState());
  const initial = structuredClone(transport.current);
  const calls: Array<{ url: string; method: string }> = [];
  const container = await mount(t, async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    return transport.fetch(url, init);
  });
  assert.equal(container.querySelector('.view-switch'), null);
  assert.match(element(container, '#conversation').textContent!, /מה צריך להעביר ומאיפה\?/);
  assert.match(element(container, '.customer .status').textContent!, /תורך לענות/);
  assert.match(element(container, '.owner .status').textContent!, /איסוף פרטים/);
  assert.equal(container.querySelector('.demo-start'), null);
  assert.equal(container.querySelector('.sample-button'), null);
  assert.doesNotMatch(container.textContent!, /פנייה מוכנה|רוצים להכיר את התהליך בלי לכתוב הודעות/);
  assert.equal(container.querySelector('.accept-quote-button'), null);
  await openDetails(container);
  assert.doesNotMatch(element(container, 'dialog').textContent!, /פנייה מוכנה|טעינת/);
  await closeDialog(container);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, '');
  assert.deepEqual(transport.current, initial);
  assert.deepEqual(calls, [{ url: '/api/demo/owner', method: 'GET' }], 'Opening details uses the existing snapshot');
});

test('resetting a progressed conversation requires confirmation; cancellation preserves facts, quote and draft', async t => {
  const sample = sampleOwnerState();
  const owner = ownerSnapshot(sample);
  const approved = applyOwnerAction(sample, { action: 'APPROVE', leadId: owner.customer.lead.id,
    revision: owner.revision, pricingEvaluationId: owner.pricingEvaluation!.id,
    scopeConfirmed: true, reviewedPhotoItemIndices: owner.pendingPhotoItemIndices });
  const transport = ownerTransport(approved);
  const before = structuredClone(transport.current);
  const posts: Array<{ url: string; body: unknown }> = [];
  const container = await mount(t, async (url, init) => {
    if (init?.method === 'POST') posts.push({ url, body: init.body ? JSON.parse(init.body as string) : undefined });
    return transport.fetch(url, init);
  });
  await draft(container, 'טיוטה שלא לאבד');
  await click(container, '.reset-button');
  assert.ok(container.querySelector('[role="alertdialog"]'));
  assert.match(element(container, '[role="alertdialog"]').textContent!, /שיחה.*טיוטה/s);
  assert.doesNotMatch(element(container, '[role="alertdialog"]').textContent!, /פנייה מוכנה/);
  assert.equal(posts.length, 0);
  await click(container, '.cancel-reset');
  assert.equal(container.querySelector('[role="alertdialog"]'), null);
  assert.equal(posts.length, 0);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטה שלא לאבד');
  assert.deepEqual(transport.current, before);
  assert.match(element(container, '.message-area').textContent!, /900 ₪/);
  await click(container, '.reset-button');
  await click(container, '.confirm-replace');
  assert.deepEqual(posts, [{ url: '/api/demo/reset', body: undefined }]);
  assert.equal(transport.messages.length, 0);
  assert.notEqual(transport.current.customer.lead.id, before.customer.lead.id);
  assert.equal(transport.current.customer.quote, undefined);
});

test('exhausted shared AI budget preserves progress and permits existing deterministic review and contextual approval', async t => {
  const transport = ownerTransport();
  const before = structuredClone(transport.current);
  const posts: string[] = [];
  let messages = 0;
  const container = await mount(t, async (url, init) => {
    if (init?.method === 'POST') posts.push(url);
    if (url === '/api/demo/message' && !transport.current.customer.quote) {
      messages++;
      return Response.json({ error: { code: 'AI_BUDGET_EXHAUSTED', message: 'not forwarded' } }, { status: 503, headers: { 'Retry-After': '86400' } });
    }
    return transport.fetch(url, init);
  });
  await draft(container, 'מידע שלא נשלח בהצלחה');
  await click(container, '.send-button');
  assert.equal(messages, 1);
  assert.match(element(container, '.error-banner').textContent!, /אינו מתחדש אוטומטית/);
  assert.match(element(container, '.error-banner').textContent!, /תקציב.*משותף/);
  assert.doesNotMatch(element(container, '.error-banner').textContent!, /מחר|86400|not forwarded|פנייה מוכנה/);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'מידע שלא נשלח בהצלחה');
  assert.deepEqual(transport.current, before);
  await openReview(container);
  assert.ok(container.querySelector('.finalization-form'));
  assert.equal(messages, 1, 'Reviewing existing information cannot retry the failed message');
  await click(container, '#photo-confirmation-0');
  await submitReview(container);
  const quote = transport.current.customer.quote!;
  await click(container, '.accept-quote-button');
  assert.equal(transport.current.customer.lead.status, 'WON');
  assert.equal(transport.current.customer.quote!.acceptance!.quoteId, quote.id);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'מידע שלא נשלח בהצלחה');
  assert.deepEqual(transport.messages, [{ message: 'מאשר', quoteId: quote.id, quoteVersion: quote.version }]);
  assert.deepEqual(posts, ['/api/demo/message', '/api/demo/owner/action', '/api/demo/message']);
});

for (const code of ['AI_NOT_CONFIGURED', 'AI_BUDGET_EXHAUSTED', 'AI_WINDOW_CLOSED']) {
  test(`an empty conversation with ${code} retains its draft without promising information collection or a prepared shortcut`, async t => {
    const transport = ownerTransport(freshOwnerState());
    const before = structuredClone(transport.current);
    const calls: Array<{ url: string; method: string }> = [];
    const container = await mount(t, async (url, init) => {
      calls.push({ url, method: init?.method ?? 'GET' });
      if (url === '/api/demo/message') return Response.json({ error: { code, message: 'private provider detail' } }, { status: 503 });
      return transport.fetch(url, init);
    });
    await draft(container, 'טיוטה שנשמרת');
    await click(container, '.send-button');
    assert.equal(visibleText(container, '.intro'), 'עיבוד ההודעות אינו זמין כרגע.');
    assert.equal(container.querySelector('.status.act'), null);
    const assertNoCollectionPromise = () => {
      assert.match(element(container, '.customer').textContent!, /עיבוד[^.]*AI/);
      assert.doesNotMatch(element(container, '#conversation').textContent!, /הסוכן יאסוף את המידע/);
    };
    assertNoCollectionPromise();
    assert.doesNotMatch(container.textContent!, /פנייה מוכנה|private provider detail/);
    assert.equal(container.querySelector('.approve-button:enabled'), null);
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטה שנשמרת');
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').disabled, false);
    assert.deepEqual(transport.current, before);
    await draft(container, 'אפשר עדיין לערוך');
    assert.equal(calls.filter(call => call.method === 'POST').length, 1, 'An unavailable response or draft edit cannot dispatch another provider request');
    await openDetails(container);
    await closeDialog(container);
    assertNoCollectionPromise();
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'אפשר עדיין לערוך');
    await click(container, '.reset-button');
    assert.match(element(container, '[role="alertdialog"]').textContent!, /איפוס.*אינו מחדש.*תקציב/);
    await click(container, '.confirm-replace');
    assertNoCollectionPromise();
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, '');
    assert.deepEqual(calls.filter(call => call.method === 'POST'), [
      { url: '/api/demo/message', method: 'POST' }, { url: '/api/demo/reset', method: 'POST' },
    ], 'Opening details and confirming reset cannot retry the failed message or restore known AI availability');
  });
}

test('photo unavailability quick reply only fills an editable draft and never marks a photo received', async t => {
  const transport = await partialQuoteTransport();
  assert.ok(transport.current.customer.nextQuestion?.requirements.some(requirement => requirement.id === 'item.photo'));
  const originalPhotos = transport.current.customer.lead.moveDetails.items.map(item => item.photoStatus);
  const sent: Array<Record<string, unknown>> = [];
  const container = await mount(t, async (url, init) => {
    if (url === '/api/demo/message') sent.push(JSON.parse(init!.body as string));
    return transport.fetch(url, init);
  });
  assert.match(element(container, '.photo-help').textContent!, /תמונה|תמונות/);
  await click(container, '.photo-help button');
  assert.equal(sent.length, 0);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'אין לי כרגע');
  assert.equal(document.activeElement?.id, 'customer-message');
  assert.deepEqual(transport.current.customer.lead.moveDetails.items.map(item => item.photoStatus), originalPhotos);
  await draft(container, 'אין לי כרגע');
  await click(container, '.send-button');
  assert.deepEqual(sent, [{ message: 'אין לי כרגע' }]);
  assert.equal(transport.current.customer.lead.moveDetails.items[0].photoStatus, 'NOT_AVAILABLE');
  assert.ok(transport.current.customer.lead.moveDetails.items.every(item => item.photoStatus !== 'RECEIVED'));
});

test('resetting an empty conversation with no draft needs no destructive-action confirmation', async t => {
  const transport = ownerTransport(freshOwnerState());
  const requests: Array<{ url: string; method: string }> = [];
  const container = await mount(t, async (url, init) => {
    requests.push({ url, method: init?.method ?? 'GET' });
    return transport.fetch(url, init);
  });
  await click(container, '.reset-button');
  assert.equal(container.querySelector('[role="alertdialog"]'), null);
  assert.deepEqual(requests.filter(request => request.method === 'POST'), [{ url: '/api/demo/reset', method: 'POST' }]);
  assert.equal(transport.messages.length, 0);
});

for (const replacementSource of ['expired session', 'another tab'] as const) {
  test(`owner refresh HTTP 200 replacing the lead after ${replacementSource} clears quote bindings and preserves the unsent draft`, async t => {
    const sample = sampleOwnerState();
    const owner = ownerSnapshot(sample);
    const previous = applyOwnerAction(sample, { action: 'APPROVE', leadId: owner.customer.lead.id,
      revision: owner.revision, pricingEvaluationId: owner.pricingEvaluation!.id,
      scopeConfirmed: true, reviewedPhotoItemIndices: owner.pendingPhotoItemIndices });
    const replacement = replacementSource === 'expired session' ? freshOwnerState() : sampleOwnerState();
    const recovery = deferred();
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    let ownerGets = 0;
    const container = await mount(t, async (url, init) => {
      requests.push({ url, method: init?.method ?? 'GET', ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) });
      if (url === '/api/demo/owner') {
        if (++ownerGets === 3) return recovery.promise;
        return Response.json(ownerSnapshot(ownerGets === 1 ? previous : replacement));
      }
      assert.equal(url, '/api/demo/message', 'No reset, acceptance or owner mutation can recover the session');
      replacement.revision++;
      return Response.json(replacement.customer);
    });
    const savedDraft = 'טיוטת לקוח שלא נשלחה';
    await draft(container, savedDraft);
    await openDetails(container);
    assert.ok(container.querySelector('.final-quote-card'));
    assert.ok(container.querySelector('.owner-history'));
    await buttonNamed(container, 'רענון הפנייה');
    assert.ok(container.querySelector('.session-recovery'));
    for (const selector of ['dialog[open]', '.final-quote-card', '.owner-history', '.coordination-summary', '.pricing-card', '.message.out', '.debug-panel']) {
      assert.equal(container.querySelector(selector), null, `Stale session data must be removed: ${selector}`);
    }
    assert.doesNotMatch(container.textContent!, /המידע מעודכן/);
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, savedDraft);
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').disabled, true);
    assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
    assert.deepEqual(requests, [
      { url: '/api/demo/owner', method: 'GET' },
      { url: '/api/demo/owner', method: 'GET' },
    ]);
    await buttonNamed(container, 'התחלת הדגמה חדשה');
    assert.deepEqual(requests.at(-1), { url: '/api/demo/owner', method: 'GET' });
    assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
    await act(async () => recovery.resolve(Response.json(ownerSnapshot(replacement))));
    assert.equal(container.querySelector('.session-recovery'), null);
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, savedDraft);
    assert.equal(document.activeElement?.id, 'conversation');
    await openDetails(container);
    assert.equal(container.querySelector('.final-quote-card'), null);
    assert.equal(container.querySelector('.owner-history'), null);
    await closeDialog(container);
    assert.ok(requests.every(request => request.method === 'GET'), 'Neither recovery nor opening details may replay a mutation');
    await click(container, '.send-button');
    assert.deepEqual(requests.filter(request => request.method === 'POST'), [
      { url: '/api/demo/message', method: 'POST', body: { message: savedDraft } },
    ], 'Only a new manual submission is sent, without the previous quote ID or version');
  });
}

test('same-lead owner refresh updates the displayed pricing and shows the ordinary success notice without mutation', async t => {
  const initial = sampleOwnerState();
  const changed = structuredClone(initial);
  changed.customer.lead.moveDetails.items[1].quantity = 25;
  const refreshed = generatePricing(changed);
  assert.equal(refreshed.customer.lead.id, initial.customer.lead.id);
  assert.notEqual(refreshed.pricingEvaluation!.suggestedAmount, initial.pricingEvaluation!.suggestedAmount);
  const requests: Array<{ url: string; method: string }> = [];
  let ownerGets = 0;
  const container = await mount(t, async (url, init) => {
    requests.push({ url, method: init?.method ?? 'GET' });
    assert.equal(url, '/api/demo/owner');
    return Response.json(ownerSnapshot(++ownerGets === 1 ? initial : refreshed));
  });
  await draft(container, 'טיוטה שנשארת גם אחרי רענון');
  await openDetails(container);
  const originalPricing = element(container, '.suggested-price').textContent;
  await buttonNamed(container, 'רענון הפנייה');
  assert.equal(container.querySelector('.session-recovery'), null);
  if (!container.querySelector('dialog[open]')) await openDetails(container);
  assert.notEqual(element(container, '.suggested-price').textContent, originalPricing);
  assert.match(element(container, '.suggested-price').textContent!, new RegExp(refreshed.pricingEvaluation!.suggestedAmount!.toLocaleString('he-IL')));
  assert.match(container.textContent!, /המידע מעודכן/);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטה שנשארת גם אחרי רענון');
  assert.ok(requests.every(request => request.method === 'GET'));
  assert.equal(ownerGets, 2);
});

test('a failed owner refresh after a successful customer message disables decisions and recovers with a read only', async t => {
  const transport = ownerTransport(freshOwnerState());
  const requests: string[] = [];
  const container = await mount(t, async (url, init) => {
    requests.push(`${init?.method} ${url}`);
    if (requests.length === 3) throw new Error('offline');
    return transport.fetch(url, init);
  });
  await click(container, '.example-button');
  await click(container, '.send-button');
  assert.deepEqual(requests, ['GET /api/demo/owner', 'POST /api/demo/message', 'GET /api/demo/owner']);
  assert.match(element(container, '#conversation').textContent!, /הדגמה 11/);
  assert.doesNotMatch(visibleText(container, '.intro'), /ענו לסוכן|בדקו את המחיר|בדקו את ההצעה/);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, '');
  assert.equal(container.querySelector('.approve-button:enabled, .accept-quote-button:enabled'), null);
  assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
  assert.ok(container.querySelector('[role="alert"]'));
  await click(container, '.error-banner button');
  assert.deepEqual(requests, ['GET /api/demo/owner', 'POST /api/demo/message', 'GET /api/demo/owner', 'GET /api/demo/owner']);
  assert.equal(visibleText(container, '.intro'), 'ענו לסוכן כלקוח.');
  assert.match(element(container, '.owner').textContent!, /הדגמה 11/);
  assert.equal(container.querySelectorAll('.message.out').length, 1);
  assert.equal(container.querySelector('[role="alert"]'), null);
});


test('a draft-only conversation requires deliberate reset and Escape preserves the unsent example without mutation', async t => {
  const transport = ownerTransport(freshOwnerState());
  const initial = structuredClone(transport.current);
  const requests: Array<{ url: string; method: string }> = [];
  const container = await mount(t, async (url, init) => {
    requests.push({ url, method: init?.method ?? 'GET' });
    return transport.fetch(url, init);
  });
  await click(container, '.example-button');
  const savedDraft = element<HTMLTextAreaElement>(container, '#customer-message').value;
  const reset = element<HTMLButtonElement>(container, '.reset-button');
  reset.focus();
  await click(container, '.reset-button');
  const panel = element<HTMLElement>(container, '[role="alertdialog"]');
  assert.ok(panel.contains(document.activeElement));
  await act(async () => panel.dispatchEvent(new dom.window.Event('cancel', { cancelable: true })));
  assert.ok(document.activeElement === reset);
  assert.equal(container.querySelector('[role="alertdialog"]'), null);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, savedDraft);
  assert.deepEqual(transport.current, initial);
  assert.ok(requests.every(request => request.method === 'GET'), 'Loading an editable draft and cancelling reset cannot change structured information');
});

test('one short instruction and synthetic data warning accompany the two roles', async t => {
  const container = await mount(t, async () => ownerResponse(snapshot()));
  assert.equal(container.querySelector('.how-it-works, .engineering-note, .demo-start, .sample-button'), null);
  assert.equal(container.querySelectorAll('.intro').length, 1);
  assert.equal(visibleText(container, '.intro'), 'מתחילים כלקוח. כתבו הודעה או נסו דוגמה.');
  const privacy = visibleText(container, '#privacy');
  assert.match(privacy, /השתמשו בפרטים בדויים בלבד/);
  assert.doesNotMatch(privacy, /פרטים סינתטיים בלבד/);
  assert.match(privacy, /אין.*הזמנה בפועל/);
  assert.match(privacy, /AI.*משותף.*מצטבר/);
  assert.equal(element(container, '#customer-message').getAttribute('aria-describedby'), 'privacy');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const head = new JSDOM(html).window.document.head;
  const sharingDescription = head.querySelector('meta[property="og:description"]')?.getAttribute('content') ?? '';
  assert.match(sharingDescription, /שיחת לקוח.*אשרו מחיר.*אשרו את ההצעה.*תיאום ידני/);
  assert.doesNotMatch(html + container.textContent, /פנייה מוכנה|רוצים להכיר את התהליך בלי לכתוב הודעות/);
  assert.equal(head.querySelector('link[rel="canonical"]')?.getAttribute('href'), 'https://sales.barshirom.com/');
  assert.doesNotMatch(html + container.textContent, /ללא AI|ללא שיחת AI|ללא שימוש ב-AI/u);
  assert.doesNotMatch(html + container.textContent, /\u2014/u);
});

test('an injected collected lead completes review with deliberate customer quote approval and preserves a separate draft', async t => {
  const transport = ownerTransport();
  const posts: Array<{ url: string; body: unknown }> = [];
  const container = await mount(t, async (url, init) => {
    if (init?.method === 'POST') posts.push({ url, body: init.body ? JSON.parse(init.body as string) : undefined });
    return transport.fetch(url, init);
  });
  assert.equal(container.querySelector('.accept-quote-button'), null, 'No approval exists before owner review');
  element<HTMLButtonElement>(container, '.approve-button').focus();
  const dialog = await openReview(container);
  assert.ok(dialog.contains(document.activeElement));
  assert.equal(transport.messages.length, 0);
  assert.equal(element<HTMLButtonElement>(container, '.finalization-form button[type="submit"]').disabled, true);
  assert.equal(posts.length, 0, 'Missing-photo acknowledgement still blocks sending');
  await click(container, '#photo-confirmation-0');
  await submitReview(container);
  assert.ok(document.activeElement?.matches('.accept-quote-button'), 'Approval moves focus to the delivered quote');
  const quote = structuredClone(transport.current.customer.quote!);
  assert.equal(quote.status, 'SENT');
  assert.deepEqual(transport.current.quotes[0].reviewedPhotoItemIndices, [0]);
  await buttonNamed(container, 'פרטי ההצעה');
  assert.match(element(container, 'dialog').textContent!, /900.*מקרר.*ארגזים.*איסוף.*פריקה.*לא שוריינו מועד או צוות/s);
  await closeDialog(container);
  assert.equal(transport.messages.length, 0, 'Rendering and inspecting the quote cannot approve');
  await draft(container, 'טיוטה נפרדת שלא נשלחת עם האישור');
  await click(container, '.accept-quote-button');
  assert.deepEqual(transport.messages, [{ message: 'מאשר', quoteId: quote.id, quoteVersion: quote.version }]);
  assert.equal(transport.current.customer.lead.status, 'WON');
  assert.equal(transport.current.customer.quote!.acceptance!.quoteId, quote.id);
  assert.equal(transport.current.customer.quote!.acceptance!.quoteVersion, quote.version);
  assert.equal(container.querySelector('.accept-quote-button'), null);
  assert.match(element(container, '.customer').textContent!, /ההצעה אושרה · ממתינים לתיאום ידני/);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטה נפרדת שלא נשלחת עם האישור');
  await buttonNamed(container, 'פרטי ההצעה');
  assert.match(element(container, 'dialog .quote-coordination').textContent!, /תיאום ידני מחוץ להדגמה.*לא שוריינו מועד או צוות/);
  await closeDialog(container);
  await openDetails(container);
  await closeDialog(container);
  assert.equal(transport.messages.length, 1, 'Inspecting accepted details does not replay acceptance');
  assert.deepEqual(posts.map(post => post.url), ['/api/demo/owner/action', '/api/demo/message']);
});

test('explicit approval uses the displayed current token and stale server rejection cannot become acceptance or retry', async t => {
  const sample = sampleOwnerState();
  const snapshot = ownerSnapshot(sample);
  const approved = applyOwnerAction(sample, { action: 'APPROVE', leadId: snapshot.customer.lead.id, revision: snapshot.revision,
    pricingEvaluationId: snapshot.pricingEvaluation!.id, scopeConfirmed: true, reviewedPhotoItemIndices: snapshot.pendingPhotoItemIndices });
  const original = structuredClone(approved);
  const submissions: Array<Record<string, unknown>> = [];
  const container = await mount(t, async (url, init) => {
    if (url === '/api/demo/message') {
      submissions.push(JSON.parse(init!.body as string));
      return Response.json({ error: { code: 'STALE_REVIEW', message: 'הצעת המחיר השתנתה. יש לבדוק את ההצעה העדכנית לפני האישור.' } }, { status: 409 });
    }
    return Response.json(ownerSnapshot(approved));
  });
  await click(container, '.accept-quote-button');
  assert.deepEqual(submissions, [{ message: 'מאשר', quoteId: approved.customer.quote!.id, quoteVersion: approved.customer.quote!.version }]);
  assert.match(element(container, '.error-banner').textContent!, /הצעת המחיר השתנתה/);
  assert.equal(container.querySelector('.accept-quote-button:enabled, .approve-button:enabled'), null);
  assert.equal(approved.customer.quote!.status, 'SENT');
  assert.deepEqual(approved, original);
  assert.equal(submissions.length, 1);
});

test('expired explicit approval clears quote context and recovery never replays it or sends the saved draft', async t => {
  const sample = sampleOwnerState();
  const snapshot = ownerSnapshot(sample);
  const approved = applyOwnerAction(sample, { action: 'APPROVE', leadId: snapshot.customer.lead.id, revision: snapshot.revision,
    pricingEvaluationId: snapshot.pricingEvaluation!.id, scopeConfirmed: true, reviewedPhotoItemIndices: snapshot.pendingPhotoItemIndices });
  const fresh = freshOwnerState();
  const calls: Array<{ url: string; method: string }> = [];
  let expired = false;
  const container = await mount(t, async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url === '/api/demo/message') { expired = true; return Response.json({ error: { code: 'SESSION_EXPIRED', message: 'תוקף ההדגמה הסתיים.' } }, { status: 401 }); }
    return Response.json(ownerSnapshot(expired ? fresh : approved));
  });
  await draft(container, 'טיוטה חשובה');
  await click(container, '.accept-quote-button');
  assert.ok(container.querySelector('.session-recovery'));
  assert.equal(container.querySelector('.customer-quote-summary'), null);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטה חשובה');
  await buttonNamed(container, 'התחלת הדגמה חדשה');
  assert.equal(container.querySelector('.accept-quote-button'), null);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטה חשובה');
  assert.deepEqual(calls, [{ url: '/api/demo/owner', method: 'GET' }, { url: '/api/demo/message', method: 'POST' }, { url: '/api/demo/owner', method: 'GET' }]);
});

test('handoff explains temporary storage and reset remains deliberate and cancellable', async t => {
  const sample = sampleOwnerState();
  const initial = ownerSnapshot(sample);
  const stopped = applyOwnerAction(sample, { action: 'TAKE_OVER_CONVERSATION', leadId: initial.customer.lead.id, revision: initial.revision });
  const transport = ownerTransport(stopped);
  const before = structuredClone(transport.current);
  const container = await mount(t, transport.fetch);
  assert.match(element(container, '.customer').textContent!, /האוטומציה בהדגמה נעצרה.*מחוץ להדגמה.*שיחת ההדגמה הזמנית.*אינם נשלחים לנציג/s);
  await draft(container, 'טיוטה לפני איפוס');
  assert.doesNotMatch(element(container, '.customer').textContent!, /פנייה מוכנה/);
  await click(container, '.reset-button');
  assert.ok(container.querySelector('[role="alertdialog"]'));
  await click(container, '.cancel-reset');
  assert.deepEqual(transport.current, before);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטה לפני איפוס');
  assert.equal(transport.messages.length, 0);
  await click(container, '.reset-button');
  await click(container, '.confirm-replace');
  assert.equal(transport.current.customer.lead.status, 'COLLECTING_INFORMATION');
});

test('session-creation Retry-After blocks reconnect without automatic requests or prepared shortcuts', async t => {
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  let tick!: () => void;
  t.mock.method(dom.window, 'setInterval', (callback: TimerHandler) => { tick = callback as () => void; return 101; });
  t.mock.method(dom.window, 'clearInterval', () => {});
  let calls = 0;
  const container = await mount(t, async () => {
    calls++;
    return calls === 1 ? Response.json({ error: { code: 'SESSION_RATE_LIMITED', message: 'legacy copy' } }, { status: 429, headers: { 'Retry-After': '5' } }) : ownerResponse(snapshot());
  });
  assert.match(element(container, '.error-banner').textContent!, /מגבלת יצירת שיחות.*5 שניות/s);
  assert.doesNotMatch(element(container, '.error-banner').textContent!, /פנייה מוכנה/);
  assert.equal(container.querySelector('.sample-button'), null);
  assert.equal(element<HTMLButtonElement>(container, '.error-banner button').disabled, true);
  assert.equal(container.querySelector('.error-actions'), null, 'No unavailable-session promise or AI fallback CTA');
  await buttonNamed(container, 'ניסיון חיבור נוסף');
  assert.equal(calls, 1);
  clock += 6000;
  await act(async () => tick());
  assert.equal(calls, 1, 'Expiry changes availability only; it cannot create an automatic request');
  await buttonNamed(container, 'ניסיון חיבור נוסף');
  assert.equal(calls, 2);
  assert.equal(container.querySelector('.sample-button'), null);
});

test('AI Retry-After preserves the draft and prevents another dispatch or automatic retry', async t => {
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  let tick!: () => void;
  t.mock.method(dom.window, 'setInterval', (callback: TimerHandler) => { tick = callback as () => void; return 102; });
  t.mock.method(dom.window, 'clearInterval', () => {});
  const transport = ownerTransport(freshOwnerState());
  let messages = 0;
  const container = await mount(t, async (url, init) => {
    if (url === '/api/demo/message') { messages++; return Response.json({ error: { code: 'AI_RATE_LIMITED', message: 'יש להמתין לפני עיבוד AI נוסף.' } }, { status: 429, headers: { 'Retry-After': '5' } }); }
    return transport.fetch(url, init);
  });
  await draft(container, 'טיוטה');
  await click(container, '.send-button');
  assert.equal(messages, 1);
  assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
  assert.equal(container.querySelector('.sample-button'), null);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטה');
  assert.doesNotMatch(container.textContent!, /פנייה מוכנה/);
  await click(container, '.send-button');
  assert.equal(messages, 1);
  clock += 6000;
  await act(async () => tick());
  assert.equal(messages, 1, 'Cooldown expiry cannot resubmit the failed draft');
  assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, false);
});

test('StrictMode bootstrap has a single owner read and editing an example or inspecting details does not issue another request', async t => {
  const transport = ownerTransport(freshOwnerState());
  const bootstrap = deferred();
  const requests: Array<{ url: string; method: string }> = [];
  const container = await mount(t, async (url, init) => {
    requests.push({ url, method: init?.method ?? 'GET' });
    if (requests.length === 1) return bootstrap.promise;
    return transport.fetch(url, init);
  }, true);
  assert.deepEqual(requests, [{ url: '/api/demo/owner', method: 'GET' }]);
  await act(async () => bootstrap.resolve(Response.json(ownerSnapshot(transport.current))));
  await buttonNamed(container, 'טעינת הודעה לדוגמה');
  const exampleDraft = element<HTMLTextAreaElement>(container, '#customer-message').value;
  assert.match(exampleDraft, /צריך להעביר מקרר/);
  await draft(container, exampleDraft + ' תוספת לטיוטה');
  const trigger = element<HTMLButtonElement>(container, '.owner .detail');
  trigger.focus();
  await openDetails(container);
  await closeDialog(container);
  assert.ok(document.activeElement === trigger);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, exampleDraft + ' תוספת לטיוטה');
  assert.deepEqual(requests, [{ url: '/api/demo/owner', method: 'GET' }]);
  assert.equal(transport.current.customer.lead.messages.length, 0);
  assert.equal(transport.current.quotes.length, 0);
});

test('a reset in another tab closes the open owner decision and preserves only the customer draft through recovery', async t => {
  const transport = ownerTransport();
  const replacement = freshOwnerState();
  let receive!: (event: { data: unknown }) => void;
  class Channel {
    set onmessage(listener: typeof receive) { receive = listener; }
    postMessage() {}
    close() {}
  }
  Object.defineProperty(dom.window, 'BroadcastChannel', { value: Channel, configurable: true });
  t.after(() => { Reflect.deleteProperty(dom.window, 'BroadcastChannel'); });

  const requests: string[] = [];
  const container = await mount(t, async (url, init) => {
    requests.push(`${init?.method} ${url}`);
    return requests.length === 1 ? transport.fetch(url, init) : Response.json(ownerSnapshot(replacement));
  });
  await draft(container, 'טיוטת לקוח שלא נשלחה');
  await openDetails(container);
  await buttonNamed(container, 'שנה מחיר');
  await fill(container, '#approved-amount', '1350');
  await click(container, '#scope-confirmation');
  await act(async () => receive({ data: { leadId: replacement.customer.lead.id, revision: replacement.revision } }));
  assert.ok(container.querySelector('.session-recovery'));
  assert.equal(container.querySelector('dialog[open], .finalization-form, .pricing-card, .customer-quote-summary'), null);
  assert.deepEqual(requests, ['GET /api/demo/owner']);
  await buttonNamed(container, 'התחלת הדגמה חדשה');
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטת לקוח שלא נשלחה');
  await openDetails(container);
  assert.equal(container.querySelector('.finalization-form, .final-quote-card, .owner-price-summary, .approve-button:enabled'), null);
  assert.deepEqual(requests, ['GET /api/demo/owner', 'GET /api/demo/owner']);
});

test('AI cooldown blocks message processing while current deterministic quote approval preserves the draft', async t => {
  const initial = sampleOwnerState();
  const owner = ownerSnapshot(initial);
  const sent = applyOwnerAction(initial, {
    action: 'APPROVE', leadId: owner.customer.lead.id, revision: owner.revision,
    pricingEvaluationId: owner.pricingEvaluation!.id, scopeConfirmed: true,
    reviewedPhotoItemIndices: owner.pendingPhotoItemIndices,
  });
  const transport = ownerTransport(sent);
  let messages = 0;
  const container = await mount(t, async (url, init) => {
    if (url === '/api/demo/message' && ++messages === 1) {
      return Response.json({ error: { code: 'AI_BUSY', message: 'עיבוד AI אינו זמין כרגע.' } },
        { status: 503, headers: { 'Retry-After': '30' } });
    }
    return transport.fetch(url, init);
  });
  await draft(container, 'טיוטה נפרדת מהאישור');
  await click(container, '.send-button');
  assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
  assert.equal(element<HTMLButtonElement>(container, '.accept-quote-button').disabled, false);
  assert.equal(visibleText(container, '.intro'), 'חזרו ללקוח ובדקו את ההצעה.');
  await click(container, '.accept-quote-button');
  assert.equal(messages, 2);
  assert.deepEqual(transport.messages, [{ message: 'מאשר', quoteId: sent.customer.quote!.id, quoteVersion: sent.customer.quote!.version }]);
  assert.equal(transport.current.customer.lead.status, 'WON');
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'טיוטה נפרדת מהאישור');
  assert.equal(element<HTMLButtonElement>(container, '.send-button').disabled, true);
  assert.match(element(container, '.customer').textContent!, /טיוטת ההודעה נשמרה/);
});

test('reopening finalization starts a fresh local draft and explicit cancellation sends no owner action', async t => {
  const transport = await partialQuoteTransport();
  let ownerActions = 0;
  const container = await mount(t, async (url, init) => {
    if (url === '/api/demo/owner/action') ownerActions++;
    return transport.fetch(url, init);
  });
  await openReview(container);
  await fill(container, '#approved-amount', '1350');
  await fill(container, '#internal-reason', 'טיוטת החלטה פנימית');
  await click(container, '#scope-confirmation');
  await click(container, '#photo-confirmation-0');
  await click(container, 'dialog .cancel-action');
  assert.equal(container.querySelector('dialog[open]'), null);
  await openReview(container);
  assert.equal(element<HTMLInputElement>(container, '#approved-amount').value, '');
  assert.equal(element<HTMLInputElement>(container, '#internal-reason').value, '');
  assert.equal(element<HTMLInputElement>(container, '#scope-confirmation').checked, false);
  assert.equal(element<HTMLInputElement>(container, '#photo-confirmation-0').checked, false);
  assert.equal(element<HTMLButtonElement>(container, '.finalization-form button[type="submit"]').disabled, true);
  await closeDialog(container);
  assert.equal(container.querySelector('.finalization-form'), null);
  assert.equal(ownerActions, 0);
});

for (const [status, stage, guidance] of [
  ['COLLECTING_INFORMATION', 0, 'המשך איסוף הפרטים מהלקוח.'],
  ['READY_FOR_PRICING', 1, 'המשך לבדיקת בעל העסק ולתמחור.'],
  ['AWAITING_REVIEW', 1, 'המשך לבדיקת בעל העסק ולתמחור.'],
  ['QUOTE_SENT', 2, 'ממתינים לתשובת הלקוח להצעה.'],
  ['WON', 3, 'ממתין לתיאום'],
  ['LOST', null, 'הפנייה נסגרה.'],
  ['HUMAN_HANDOFF', null, 'המשך טיפול ידני מחוץ להדגמה.'],
] as const) {
  test(`lifecycle ${status} keeps its workflow stage and next action`, () => {
    const state = snapshot();
    state.lead.status = status;
    if (status === 'READY_FOR_PRICING' || status === 'AWAITING_REVIEW') state.nextQuestion = null;
    assert.equal(currentStage(state), stage);
    assert.equal(nextStepLabel(state), guidance);
    const footnote = status === 'WON' ? 'אישור המחיר אינו שריון מועד ההובלה.'
      : status === 'QUOTE_SENT' ? 'המועד המבוקש עדיין לא שוריין.' : 'כל הצעת מחיר מחייבת אישור של בעל העסק.';
    assert.equal(nextStepFootnote(state), footnote);
  });
}

for (const code of ['AI_BUDGET_EXHAUSTED', 'AI_WINDOW_CLOSED', 'EXTRACTION_FAILED', 'NETWORK_ERROR'] as const) {
  test(`${code} preserves draft, transcript, lead, pricing and owner approval without replay or reset`, async t => {
    let approved = sampleOwnerState();
    const review = ownerSnapshot(approved);
    approved = applyOwnerAction(approved, {
      action: 'ADJUST_PRICE', leadId: review.customer.lead.id, revision: review.revision,
      pricingEvaluationId: review.pricingEvaluation!.id, amount: 1234, scopeConfirmed: true,
      reviewedPhotoItemIndices: review.pendingPhotoItemIndices,
    });
    const transport = ownerTransport(approved);
    const before = structuredClone(transport.current);
    const requests: Array<{ url: string; method: string }> = [];
    const container = await mount(t, async (url, init) => {
      requests.push({ url, method: init?.method ?? 'GET' });
      if (url === '/api/demo/message') {
        assert.deepEqual(JSON.parse(init!.body as string), {
          message: 'יש גם קרטון נוסף', quoteId: before.customer.quote!.id, quoteVersion: before.customer.quote!.version,
        });
        if (code === 'NETWORK_ERROR') throw new Error('offline');
        return Response.json({ error: { code, message: 'private provider details' } }, { status: 503 });
      }
      return transport.fetch(url, init);
    });
    const transcript = [...container.querySelectorAll('.message')].map(message => message.textContent);
    await draft(container, 'יש גם קרטון נוסף');
    await click(container, '.send-button');
    const closed = code === 'AI_BUDGET_EXHAUSTED' || code === 'AI_WINDOW_CLOSED';
    const errorMessage = closed ? /עיבוד ה-AI סגור/ : code === 'NETWORK_ERROR' ? /לא ניתן להתחבר/ : /לא הצלחנו לעבד את ההודעה/;
    assert.match(element(container, '.error-banner').textContent!, errorMessage);
    assert.match(element(container, '.error-banner').textContent!, /הטיוטה נשמרה ולא נשלחה שוב אוטומטית/);
    assert.doesNotMatch(element(container, '.error-banner').textContent!, /private provider|הודענו|נציג יחזור/);
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'יש גם קרטון נוסף');
    assert.deepEqual([...container.querySelectorAll('.message')].map(message => message.textContent), transcript, 'A rejected send must not append a question or acknowledgement');
    assert.equal(container.querySelector('.processing'), null);
    assert.equal(container.querySelector('.debug-panel'), null);
    assert.deepEqual(transport.current, before);
    assert.deepEqual(requests, [{ url: '/api/demo/owner', method: 'GET' }, { url: '/api/demo/message', method: 'POST' }]);
    if (code === 'NETWORK_ERROR') {
      assert.equal(container.querySelector('.accept-quote-button:enabled, .approve-button:enabled'), null);
      await click(container, '.error-banner button');
      assert.deepEqual(requests.at(-1), { url: '/api/demo/owner', method: 'GET' });
    }
    await openDetails(container);
    assert.match(element(container, '.owner-price-summary').textContent!, /1,234/);
    assert.match(element(container, '.suggested-price').textContent!, /900/);
    assert.equal(container.querySelector('.approve-button:enabled'), null);
    assert.deepEqual(transport.current, before);
    await closeDialog(container);
    assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, 'יש גם קרטון נוסף');
    assert.deepEqual(requests.filter(request => request.method === 'POST'), [{ url: '/api/demo/message', method: 'POST' }]);
  });
}

test('successful unresolved reply renders the clarification, retains missing date and known facts, and clears only the submitted draft', async t => {
  const initial = structuredClone(sampleOwnerState().customer);
  initial.lead.status = 'COLLECTING_INFORMATION';
  initial.lead.moveDetails.requestedDate = null;
  initial.requirements = evaluateRequirements(initial.lead);
  initial.nextQuestion = { text: 'באיזה תאריך תרצו לבצע את ההובלה?', requirements: [{ id: 'requestedDate' }] };
  initial.lead.messages = [{ id: 'date-question', sender: 'AGENT', timestamp: initial.lead.createdAt, text: initial.nextQuestion.text }];
  const response = structuredClone(initial);
  response.responseText = 'לא ברור איזה תאריך ביקשתם. כתבו תאריך אחד להובלה, למשל 24/10/2026.';
  response.lead.messages.push(
    { id: 'ambiguous-date', sender: 'CUSTOMER', timestamp: initial.lead.createdAt, text: 'מחר או מחרתיים' },
    { id: 'date-clarification', sender: 'AGENT', timestamp: initial.lead.createdAt, text: response.responseText },
  );
  const requests: Array<{ url: string; method: string }> = [];
  const container = await mount(t, async (url, init) => {
    requests.push({ url, method: init?.method ?? 'GET' });
    if (url.endsWith('/message')) return Response.json(response);
    return requests.length === 1 ? ownerResponse(initial) : ownerResponse(response, 1);
  });
  await draft(container, 'מחר או מחרתיים');
  await click(container, '.send-button');
  assert.equal(container.querySelector('.error-banner'), null);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, '');
  assert.equal([...container.querySelectorAll('.message.agent .message-text')].at(-1)!.textContent, response.responseText);
  assert.equal(container.querySelectorAll('.message.out').length, 1);
  await openDetails(container);
  assert.match(element(container, '.missing-list').textContent!, /תאריך/);
  assert.deepEqual(response.lead.moveDetails, initial.lead.moveDetails);
  assert.equal(response.requirements.readyForPricing, false);
  assert.equal(container.querySelector('.approve-button:enabled, .owner .tag'), null);
  assert.match(element(container, '.owner .summary').textContent!, /מקרר.*15 ארגזים.*רחוב דוגמה 1.*רחוב דוגמה 2/s);
  assert.deepEqual(requests, [{ url: '/api/demo/owner', method: 'GET' }, { url: '/api/demo/message', method: 'POST' }, { url: '/api/demo/owner', method: 'GET' }]);
});

test('a successful local date reply does not imply reopened AI or replay the failed submission', async t => {
  const initial = structuredClone(sampleOwnerState().customer);
  initial.lead.status = 'COLLECTING_INFORMATION';
  initial.lead.moveDetails.requestedDate = null;
  initial.requirements = evaluateRequirements(initial.lead);
  initial.nextQuestion = { text: 'באיזה תאריך תרצו לבצע את ההובלה?', requirements: [{ id: 'requestedDate' }] };
  initial.lead.messages = [{ id: 'date-question', sender: 'AGENT', timestamp: initial.lead.createdAt, text: initial.nextQuestion.text }];
  const recorded = structuredClone(initial);
  recorded.lead.moveDetails.requestedDate = '2026-10-24';
  recorded.requirements = evaluateRequirements(recorded.lead);
  recorded.nextQuestion = recorded.requirements.nextQuestion;
  recorded.responseText = 'רשמתי את תאריך ההובלה המבוקש: 24/10/2026. הפרטים ממתינים לבדיקת בעל העסק.';
  recorded.lead.messages.push(
    { id: 'local-date', sender: 'CUSTOMER', timestamp: initial.lead.createdAt, text: 'מחר' },
    { id: 'date-recorded', sender: 'AGENT', timestamp: initial.lead.createdAt, text: recorded.responseText },
  );
  const submissions: string[] = [];
  const container = await mount(t, async (url, init) => {
    if (!url.endsWith('/message')) return submissions.length ? ownerResponse(recorded, 1) : ownerResponse(initial);
    const message = JSON.parse(init!.body as string).message as string;
    submissions.push(message);
    return message === 'מחר' ? Response.json(recorded) : Response.json({ error: { code: 'AI_WINDOW_CLOSED' } }, { status: 503 });
  });
  await draft(container, 'מחר בבוקר ויש גם שני ארגזים');
  await click(container, '.send-button');
  assert.equal(element(container, '.error-banner strong').textContent, 'עיבוד ה-AI סגור');
  await draft(container, 'מחר');
  await click(container, '.send-button');
  assert.equal(container.querySelector('.error-banner[role="alert"]'), null);
  assert.match(element(container, '.feedback[role="status"]').textContent!, /בניסיון קודם עיבוד ה-AI לא היה זמין.*איפוס.*אינו מחדש/s);
  assert.doesNotMatch(element(container, '.feedback[role="status"]').textContent!, /אינו זמין כרגע/);
  assert.equal([...container.querySelectorAll('.message.agent .message-text')].at(-1)!.textContent, recorded.responseText);
  assert.equal(element<HTMLTextAreaElement>(container, '#customer-message').value, '');
  assert.deepEqual(submissions, ['מחר בבוקר ויש גם שני ארגזים', 'מחר']);
});
