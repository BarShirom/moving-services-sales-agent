import { createHash } from 'node:crypto';
﻿import assert from 'node:assert/strict';
import { chmodSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { ResponseParseParams } from 'openai/resources/responses/responses';
import { AI_WINDOW_PROJECT_ID, PUBLIC_BETA_RELEASE_ID, PUBLIC_BETA_STATE_DIR, AIWindowError,
  createPublicBeta, createAIWindowFromEnv, publicBetaJournalHeader, reserveAIWindowRequest, validatePublicBetaPermit,
  type AIWindow, type AIWindowOptions, type PublicBetaPermit } from '../src/safety/aiWindow.js';
import { createAIExtractor } from '../src/integrations/openai/extractMessageWithAI.js';
import { createLead } from '../src/domain/createLead.js';
import { AIExtractionError } from '../src/integrations/openai/errors.js';
import { createApp } from '../src/app.js';
import { DemoSessionStore } from '../src/demo/sessions.js';
import { sampleOwnerState } from '../src/demo/ownerWorkflow.js';
import type { AIExtractionDiagnostic } from '../src/integrations/openai/diagnostics.js';

const START = Date.parse('2026-10-20T23:59:00Z'), IMAGE = 'sha256:' + 'a'.repeat(64);
const request = (): ResponseParseParams => ({ model: 'gpt-6-luna', instructions: 'Offline synthetic example.',
  reasoning: { effort: 'none' }, service_tier: 'default', store: false, max_output_tokens: 4000,
  input: [{ role: 'user', content: 'synthetic only' }], text: { format: { type: 'json_schema', name: 'offline',
    strict: true, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } } } });
const denied = (reason: string) => (error: unknown) => error instanceof AIWindowError && error.reason === reason;
function fixture(t: TestContext, changes: Partial<PublicBetaPermit> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'moving-public-beta-offline-'));
  const stateDir = join(root, 'release'), permitPath = join(root, 'permit.json'); mkdirSync(stateDir);
  const permit: PublicBetaPermit = { version: 2, mode: 'public_beta', imageDigest: IMAGE,
    windowId: PUBLIC_BETA_RELEASE_ID, startsAt: new Date(START).toISOString(), expiresAt: '2026-11-19T00:00:00Z',
    maxAttempts: 25, maxReservedUnits: 5120000, maxReservedMicros: 500000, projectId: AI_WINDOW_PROJECT_ID,
    operatorApprovalRef: 'offline-release-authorization', credentialKeyId: 'metadata-existing-key',
    rotatedFromKeyId: 'metadata-prior-key', credentialExpiresAt: '2026-11-20T00:00:00Z',
    rotationVerifiedAt: '2026-10-20T12:00:00Z', ...changes };
  writeFileSync(permitPath, JSON.stringify(permit)); chmodSync(permitPath, 0o444);
  const journalPath = join(stateDir, 'release.claim.jsonl'), ownerPath = join(stateDir, 'release.owner.json');
  writeFileSync(journalPath, JSON.stringify(publicBetaJournalHeader(permit)) + '\n', { mode: 0o600 });
  const historical = join(root, 'historical-consumed-window.claim.jsonl');
  const historicalBytes = '{"event":"attempt","reservedUnits":31259,"reservedMicros":17894}\n';
  writeFileSync(historical, historicalBytes);
  let wall = START, monotonic = 0;
  const windows: AIWindow[] = [];
  const options: AIWindowOptions = { stateDir, permitPath, wallNow: () => wall, monotonicNow: () => monotonic,
    syncDirectory: () => {}, scheduleWatchdog: () => () => {} };
  const open = (overrides: Partial<AIWindowOptions> = {}) => {
    const value = createPublicBeta({ ...options, ...overrides }, IMAGE); windows.push(value); return value;
  };
  t.after(() => { windows.forEach(value => value.close('shutdown')); chmodSync(permitPath, 0o600);
    chmodSync(journalPath, 0o600); assert.equal(readFileSync(historical, 'utf8'), historicalBytes);
    rmSync(root, { recursive: true, force: true }); });
  return { root, stateDir, permitPath, journalPath, ownerPath, permit, options, open,
    advance(ms: number) { wall += ms; monotonic += ms; },
    journal: () => readFileSync(journalPath, 'utf8').trim().split('\n').map(line => JSON.parse(line)) };
}

test('explicit beta policy permits ongoing operation but rejects other release, overbudget and image bindings', t => {
  const f = fixture(t);
  assert.equal(f.open().snapshot().state, 'open');
  for (const changes of [{ version: 1 }, { mode: 'armed' }, { windowId: 'a-new-window' }, { maxAttempts: 26 },
    { maxReservedMicros: 500001 }, { maxReservedUnits: 5120001 }, { imageDigest: 'wrong' }, { apiKey: 'never' }]) {
    assert.throws(() => validatePublicBetaPermit({ ...f.permit, ...changes }), denied('invalid_permit'));
  }
  assert.equal(createPublicBeta(f.options, 'sha256:' + 'b'.repeat(64)).snapshot().reason, 'invalid_permit');
});

test('precreated authorization is mandatory: missing state/journal never creates or replenishes allowance', t => {
  const f = fixture(t);
  const absent = join(f.root, 'absent');
  assert.equal(f.open({ stateDir: absent }).snapshot().reason, 'state_unavailable');
  assert.equal(existsSync(absent), false);
  rmSync(f.journalPath);
  assert.equal(f.open().snapshot().reason, 'state_unavailable');
  assert.equal(existsSync(f.journalPath), false);
  // Restore only this temporary fixture for cleanup; production has no reset function.
  writeFileSync(f.journalPath, JSON.stringify(publicBetaJournalHeader(f.permit)) + '\n');
});

test('graceful restart, deployment image change and UTC midnight replay one cumulative release budget', async t => {
  const f = fixture(t), first = f.open();
  await first.run(request(), async () => 'first');
  const spent = first.snapshot(); first.close('shutdown');
  assert.equal(existsSync(f.ownerPath), false);
  f.advance(120000);
  const second = f.open();
  assert.equal(second.snapshot().attempts, 1); assert.equal(second.snapshot().reservedMicros, spent.reservedMicros);
  await second.run(request(), async () => 'second'); second.close('shutdown');
  chmodSync(f.permitPath, 0o600);
  const newImage = 'sha256:' + 'b'.repeat(64);
  writeFileSync(f.permitPath, JSON.stringify({ ...f.permit, imageDigest: newImage })); chmodSync(f.permitPath, 0o444);
  const rolled = createPublicBeta(f.options, newImage);
  assert.equal(rolled.snapshot().attempts, 2); assert.equal(rolled.snapshot().reservedMicros, spent.reservedMicros * 2);
  rolled.close('shutdown');
  assert.equal(f.journal().filter(row => row.event === 'release_authorized').length, 1);
});

test('25 attempts are shared across repeated starts and never replenish', async t => {
  const f = fixture(t);
  for (let index = 0; index < 25; index++) {
    const window = f.open(); assert.equal(window.snapshot().attempts, index);
    await window.run(request(), async () => index);
    if (index < 24) window.close('shutdown');
    f.advance(61000);
  }
  const rejected = f.open();
  assert.ok(['already_consumed', 'budget_exhausted'].includes(rejected.snapshot().reason!));
  await assert.rejects(rejected.run(request(), async () => assert.fail('26th')), AIWindowError);
  assert.equal(f.journal().filter(row => row.event === 'attempt').length, 25);
});

test('USD500000 micros cumulative conservative reservation cap wins before attempt cap without refunds', async t => {
  const reserve = reserveAIWindowRequest(request()), f = fixture(t, { maxReservedMicros: reserve.micros }), window = f.open();
  await window.run(request(), async () => 'one');
  await assert.rejects(window.run(request(), async () => assert.fail('unfunded')), denied('budget_exhausted'));
  assert.equal(window.snapshot().attempts, 1); assert.equal(window.snapshot().reservedMicros, reserve.micros);
});

test('ordinary failed submissions consume allowance, save sanitized metadata and do not retry/refund', async t => {
  const f = fixture(t), window = f.open(); let calls = 0;
  const failure = new Error('never retained customer text');
  await assert.rejects(window.run(request(), async () => {
    calls++; window.recordDiagnostic!({ stage: 'domain_validation', classification: 'domain_validation',
      validationField: 'requestedTime', validationRule: 'time_hh_mm', dispatchStarted: true,
      providerHttpStatus: 200, providerRequestId: 'req_' + 'a'.repeat(32), rejectedValue: 'CUSTOMER SECRET' });
    throw failure;
  }), error => error === failure);
  assert.equal(calls, 1); assert.equal(window.snapshot().state, 'open');
  assert.equal(window.snapshot().attempts, 1); assert.ok(window.snapshot().reservedMicros > 0);
  const diagnostic = f.journal().find(row => row.event === 'diagnostic').diagnostic;
  assert.equal(diagnostic.validationField, 'requestedTime'); assert.equal(diagnostic.validationRule, 'time_hh_mm');
  assert.doesNotMatch(JSON.stringify(f.journal()), /CUSTOMER SECRET|never retained/);
  window.close('shutdown'); assert.equal(f.open().snapshot().attempts, 1);
});

test('rolling three per minute survives restart and concurrency remains one', async t => {
  const f = fixture(t); let finish!: () => void;
  const first = f.open(); const pending = first.run(request(), () => new Promise<void>(resolve => { finish = resolve; }));
  await assert.rejects(first.run(request(), async () => assert.fail('concurrent')), denied('busy'));
  await Promise.resolve(); finish(); await pending;
  await first.run(request(), async () => 'second'); first.close('shutdown');
  const next = f.open(); await next.run(request(), async () => 'third');
  await assert.rejects(next.run(request(), async () => assert.fail('fourth in minute')), denied('rate_limited'));
  assert.equal(next.snapshot().attempts, 3); f.advance(60000);
  await next.run(request(), async () => 'fourth later'); assert.equal(next.snapshot().attempts, 4);
});

test('an extant or interrupted owner lease is never automatically stolen or reset', async t => {
  const f = fixture(t), first = f.open();
  assert.equal(f.open().snapshot().reason, 'already_consumed');
  await first.run(request(), async () => 'one'); first.close('operator_stop');
  assert.equal(existsSync(f.ownerPath), true);
  assert.equal(f.open().snapshot().reason, 'already_consumed');
  assert.equal(f.journal().filter(row => row.event === 'attempt').length, 1);
});

test('corrupt, partial, contradictory or readonly accounting fails closed and is not repaired', t => {
  for (const corruption of ['{partial', '{}\n', JSON.stringify({ ...publicBetaJournalHeader(fixture(t).permit), maxAttempts: 26 }) + '\n']) {
    const f = fixture(t); writeFileSync(f.journalPath, corruption);
    assert.equal(f.open().snapshot().reason, 'state_unavailable'); assert.equal(readFileSync(f.journalPath, 'utf8'), corruption);
  }
  const readonly = fixture(t); chmodSync(readonly.journalPath, 0o444);
  assert.equal(readonly.open().snapshot().reason, 'state_unavailable');
});

test('reservation fsync failure prevents transport, retains uncertain hold and cannot reopen after restart', async t => {
  const f = fixture(t); let syncs = 0, calls = 0;
  const window = f.open({ syncFile: fd => { fsyncSync(fd); if (++syncs === 3) throw new Error('offline disk fault'); } });
  await assert.rejects(window.run(request(), async () => { calls++; }), denied('journal_failed'));
  assert.equal(calls, 0); assert.equal(window.snapshot().attempts, 1); assert.ok(window.snapshot().reservedMicros > 0);
  assert.equal(f.open().snapshot().reason, 'already_consumed');
});

test('diagnostic fsync failure closes admission, keeps hold/evidence and blocks further dispatch', async t => {
  const f = fixture(t); let syncs = 0;
  const window = f.open({ syncFile: fd => { fsyncSync(fd); if (++syncs === 4) throw new Error('diagnostic sync fault'); } });
  await assert.rejects(window.run(request(), async () => {
    window.recordDiagnostic!({ dispatchStarted: true, stage: 'domain_validation', validationField: 'customer text',
      validationRule: 'sk-do-not-save' }); return 'must fail';
  }), denied('journal_failed'));
  assert.equal(window.snapshot().reason, 'journal_failed'); assert.equal(window.snapshot().attempts, 1);
  const record = f.journal().find(row => row.event === 'diagnostic');
  assert.equal(record.diagnostic.validationField, 'unknown'); assert.equal(record.diagnostic.validationRule, 'unknown');
  await assert.rejects(window.run(request(), async () => assert.fail('second')), denied('journal_failed'));
  assert.equal(existsSync(f.ownerPath), true);
});

test('actual extractor stores exact safe rejection before failed outcome and preserves the lead', async t => {
  const f = fixture(t), window = f.open(), lead = createLead(), before = structuredClone(lead);
  const keep = () => ({ action: 'keep' }), location = () => ({ city: keep(), address: keep(), floor: keep(), elevator: keep() });
  const extractor = createAIExtractor({ env: { OPENAI_MODEL: 'gpt-6-luna' }, window, onDiagnostic: () => {},
    request: async () => ({ status: 'completed', output: [], output_parsed: { items: [], pickup: location(), dropoff: location(),
      requestedDate: keep(), requestedTime: { action: 'set', value: '25:99' }, specialAccessNotes: keep(), intents: [] } }) });
  await assert.rejects(extractor({ lead, text: 'offline synthetic' }),
    error => error instanceof AIExtractionError && error.code === 'INVALID_EXTRACTION');
  assert.deepEqual(lead, before);
  const rows = f.journal(), diagnosticIndex = rows.findIndex(row => row.event === 'diagnostic');
  assert.equal(rows[diagnosticIndex].diagnostic.validationField, 'requestedTime');
  assert.equal(rows[diagnosticIndex].diagnostic.validationRule, 'time_hh_mm');
  assert.ok(diagnosticIndex < rows.findIndex(row => row.event === 'outcome'));
  assert.equal(window.snapshot().attempts, 1);
  assert.equal(window.snapshot().state, 'open');
});

for (const failure of ['provider', 'validation'] as const) {
  test(`HTTP beta ${failure} failure stays distinct from closed admission without retries or state updates`, async t => {
    const f = fixture(t), window = f.open(); let calls = 0;
    const diagnostics: AIExtractionDiagnostic[] = [];
    const keep = () => ({ action: 'keep' });
    const location = () => ({ city: keep(), address: keep(), floor: keep(), elevator: keep() });
    const extractor = createAIExtractor({ window, env: { OPENAI_MODEL: 'gpt-6-luna' }, onDiagnostic: value => { diagnostics.push(value); },
      request: async () => {
        calls++;
        if (failure === 'provider') throw new Error('private provider failure');
        return { status: 'completed', output: [], output_parsed: {
          items: [], pickup: location(), dropoff: location(), requestedDate: keep(),
          requestedTime: { action: 'set', value: '25:99' }, specialAccessNotes: keep(), intents: [],
        } };
      } });
    const sessionStore = new DemoSessionStore(), { id, session } = sessionStore.create();
    session.state = sampleOwnerState();
    const before = structuredClone(session.state);
    const server = createApp({ sessionStore, extractor, now: () => new Date(START) }).listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/demo/message`;
    const send = () => fetch(url, { method: 'POST', headers: {
      'X-Demo-Request': '1', Cookie: `moving-demo=${id}`, 'Content-Type': 'application/json',
    }, body: JSON.stringify({ message: 'התאריך השתנה למחר' }) });
    const failed = await send();
    assert.equal(failed.status, 502);
    const error = await failed.json() as { error: { code: string; message: string } };
    assert.equal(error.error.code, 'EXTRACTION_FAILED');
    assert.doesNotMatch(error.error.message, /private|25:99|provider/);
    assert.match(error.error.message, failure === 'validation' ? /לא הצלחתי לוודא.*לא שיניתי.*נפרדת/ : /שירות עיבוד ההודעות.*מאוחר יותר/);
    assert.doesNotMatch(error.error.message, /סגור|מכסה/);
    assert.equal(calls, 1, 'One explicit submission must not retry its transport');
    assert.equal(window.processingFailureClosesWindow, false);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].localHttpStatus, 502);
    assert.equal(diagnostics[0].windowReason, null);
    assert.equal(diagnostics[0].dispatchStarted, true);
    assert.deepEqual(session.state, before);
    const spent = window.snapshot();
    assert.equal(spent.state, 'open'); assert.equal(spent.reason, null);
    assert.equal(spent.attempts, 1); assert.ok(spent.reservedUnits > 0); assert.ok(spent.reservedMicros > 0);
    assert.equal(f.journal().filter(row => row.event === 'attempt').length, 1);
    assert.deepEqual(f.journal().filter(row => row.event === 'outcome').map(row => row.outcome), ['failed']);
    assert.equal(f.journal().filter(row => row.event === 'diagnostic').length, 1);
    assert.ok(f.journal().findIndex(row => row.event === 'diagnostic') < f.journal().findIndex(row => row.event === 'outcome'));

    window.close('operator_stop');
    const closed = await send();
    assert.equal(closed.status, 503);
    assert.equal((await closed.json() as { error: { code: string } }).error.code, 'AI_WINDOW_CLOSED');
    assert.equal(calls, 1, 'Closed admission must not dispatch or retry');
    assert.equal(diagnostics.length, 2);
    assert.equal(diagnostics[1].localHttpStatus, 503);
    assert.equal(diagnostics[1].windowReason, 'operator_stop');
    assert.equal(diagnostics[1].dispatchStarted, false);
    assert.equal(f.journal().filter(row => row.event === 'diagnostic').length, 1, 'Closed admission cannot duplicate a dispatched-attempt diagnostic');
    assert.deepEqual(session.state, before);
    assert.deepEqual(window.snapshot(), { ...spent, state: 'closed', reason: 'operator_stop' });
  });
}

test('beta closure during a provider failure retains its closed reason in diagnostics and admission', async t => {
  const f = fixture(t), window = f.open(); let calls = 0;
  const diagnostics: AIExtractionDiagnostic[] = [];
  const extractor = createAIExtractor({ window, env: { OPENAI_MODEL: 'gpt-6-luna' },
    onDiagnostic: value => { diagnostics.push(value); }, request: async () => {
      calls++; window.close('operator_stop'); throw new Error('offline interrupted provider');
    } });
  await assert.rejects(extractor({ lead: createLead(), text: 'בדיקה סינתטית' }), denied('operator_stop'));
  assert.equal(calls, 1);
  assert.equal(window.snapshot().state, 'closed');
  assert.equal(window.snapshot().reason, 'operator_stop');
  assert.equal(window.snapshot().attempts, 1);
  assert.ok(window.snapshot().reservedMicros > 0);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].localHttpStatus, 503);
  assert.equal(diagnostics[0].windowReason, 'operator_stop');
  assert.equal(f.journal().filter(row => row.event === 'diagnostic').length, 1);
  await assert.rejects(extractor({ lead: createLead(), text: 'בדיקה נוספת' }), denied('operator_stop'));
  assert.equal(calls, 1);
});

test('environment beta mode keeps independent kill switches and exact release path/rate/image requirements', () => {
  const valid = { AI_WINDOW_MODE: 'public_beta', AI_WINDOW_STATE_DIR: PUBLIC_BETA_STATE_DIR,
    AI_WINDOW_PERMIT_PATH: '/missing/read-only-permit.json', AI_PUBLIC_BETA_RELEASE_ID: PUBLIC_BETA_RELEASE_ID,
    AI_PUBLIC_BETA_IMAGE_DIGEST: IMAGE, OPENAI_PROJECT_ID: AI_WINDOW_PROJECT_ID, OPENAI_MODEL: 'gpt-6-luna',
    DEMO_AI_CONCURRENCY: '1', DEMO_AI_REQUESTS_PER_MINUTE: '3', DEMO_AI_REQUESTS_PER_DAY: '25',
    DEMO_AI_RESERVED_TOKENS_PER_DAY: '5120000' };
  for (const changes of [{ AI_PUBLIC_BETA_RELEASE_ID: 'replacement' }, { AI_WINDOW_STATE_DIR: '/new-budget' },
    { DEMO_AI_REQUESTS_PER_MINUTE: '4' }, { DEMO_AI_CONCURRENCY: '2' }, { OPENAI_BASE_URL: 'https://other.invalid' }]) {
    assert.equal(createAIWindowFromEnv({ ...valid, ...changes }).snapshot().reason, 'invalid_configuration');
  }
  assert.equal(createAIWindowFromEnv({ ...valid, DEMO_AI_REQUESTS_PER_DAY: '0' }).snapshot().reason, 'disabled');
});

test('changed cumulative authorization or cap cannot resume an existing release journal', t => {
  for (const changes of [{ operatorApprovalRef: 'different-authorization' }, { maxAttempts: 24 }, { maxReservedMicros: 499999 }]) {
    const f = fixture(t); chmodSync(f.permitPath, 0o600);
    writeFileSync(f.permitPath, JSON.stringify({ ...f.permit, ...changes })); chmodSync(f.permitPath, 0o444);
    assert.equal(f.open().snapshot().reason, 'state_unavailable');
    assert.equal(f.journal().filter(row => row.event === 'attempt').length, 0);
  }
});

test('successful actual SDK fake-fetch receipt is durable without response or customer data', async t => {
  const f = fixture(t), window = f.open(); let calls = 0;
  const keep = () => ({ action: 'keep' }), location = () => ({ city: keep(), address: keep(), floor: keep(), elevator: keep() });
  const output = { items: [], pickup: location(), dropoff: location(), requestedDate: keep(), requestedTime: keep(), specialAccessNotes: keep(), intents: [] };
  t.mock.method(globalThis, 'fetch', async () => {
    calls++; assert.equal(f.journal().at(-1).event, 'attempt');
    return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: JSON.stringify(output), annotations: [] }] }] }),
    { headers: { 'content-type': 'application/json', 'x-request-id': 'req_' + 'b'.repeat(32) } });
  });
  const extractor = createAIExtractor({ window, env: { OPENAI_MODEL: 'gpt-6-luna', OPENAI_PROJECT_ID: AI_WINDOW_PROJECT_ID,
    OPENAI_API_KEY: 'test-only' } });
  await extractor({ lead: createLead(), text: 'synthetic customer data not logged' });
  assert.equal(calls, 1);
  const receipt = f.journal().find(row => row.event === 'provider_receipt');
  assert.equal(receipt.providerHttpStatus, 200); assert.equal(receipt.providerRequestId, 'req_' + 'b'.repeat(32));
  assert.doesNotMatch(JSON.stringify(f.journal()), /synthetic customer|test-only|output_text|pickup/);
  window.close('shutdown'); assert.equal(f.open().snapshot().attempts, 1);
});

function provideGrant(f: ReturnType<typeof fixture>, changes: Partial<NonNullable<PublicBetaPermit['additionalAllowance']>> = {}) {
  const grant = { operatorApprovalRef: 'synthetic-additional-approval', attempts: 50, reservedMicros: 1_000_000,
    journalSha256: createHash('sha256').update(readFileSync(f.journalPath)).digest('hex'), ...changes };
  chmodSync(f.permitPath, 0o600);
  writeFileSync(f.permitPath, JSON.stringify({ ...f.permit, additionalAllowance: grant }));
  chmodSync(f.permitPath, 0o444);
  return grant;
}

test('a single pinned grant adds at most 50 dispatches across restarts, without changing prior rows or expiry', async t => {
  const f = fixture(t), old = f.open();
  for (let n = 0; n < 24; n++) {
    await old.run(request(), async () => n);
    f.advance(61_000);
  }
  const before = old.snapshot();
  old.close('shutdown');
  const prefix = readFileSync(f.journalPath);
  const grant = provideGrant(f);
  assert.deepEqual(publicBetaJournalHeader({ ...f.permit, additionalAllowance: grant }), f.journal()[0]);
  let active = f.open();
  assert.deepEqual(active.snapshot(), before);
  assert.equal(f.open().snapshot().reason, 'already_consumed');
  for (let n = 1; n <= 50; n++) {
    if (n === 26) {
      active.close('shutdown'); active = f.open();
      assert.equal(active.snapshot().attempts, 49);
    }
    await active.run(request(), async () => n);
    f.advance(61_000);
  }
  await assert.rejects(active.run(request(), async () => assert.fail('grant exceeded')), denied('budget_exhausted'));
  assert.equal(active.snapshot().attempts, 74);
  assert.equal(active.snapshot().reservedMicros, before.reservedMicros + 50 * reserveAIWindowRequest(request()).micros);
  assert.equal(active.snapshot().expiresAt, f.permit.expiresAt);
  assert.deepEqual(readFileSync(f.journalPath).subarray(0, prefix.length), prefix);
  assert.deepEqual(f.journal().filter(r => r.event === 'allowance_activated').map(r => r.grant), [grant]);
});

test('the grant charges a failed dispatch and the next request cannot exceed the separate money cap', async t => {
  const f = fixture(t), old = f.open();
  await old.run(request(), async () => true); old.close('shutdown');
  const micros = reserveAIWindowRequest(request()).micros;
  provideGrant(f, { reservedMicros: 2 * micros - 1 });
  const active = f.open();
  await assert.rejects(active.run(request(), async () => { throw new Error('synthetic failure'); }), /synthetic failure/);
  active.close('shutdown');
  const resumed = f.open();
  await assert.rejects(resumed.run(request(), async () => assert.fail('no refund')), denied('budget_exhausted'));
  assert.equal(resumed.snapshot().reservedMicros, 2 * micros);
});

test('one-time approval is exact and cannot raise the original limits, relax rate limits or extend credentials', async t => {
  const f = fixture(t), old = f.open();
  for (let i = 0; i < 3; i++) await old.run(request(), async () => true);
  old.close('shutdown');
  const grant = provideGrant(f);
  for (const patch of [{ attempts: 51 }, { attempts: 0 }, { attempts: 1.5 }, { reservedMicros: 1_000_001 },
    { reservedMicros: -1 }, { journalSha256: 'A'.repeat(64) }, { operatorApprovalRef: f.permit.operatorApprovalRef },
    { operatorApprovalRef: '' }, { expiresAt: '2030-01-01T00:00:00Z' }]) {
    assert.throws(() => validatePublicBetaPermit({ ...f.permit, additionalAllowance: { ...grant, ...patch } }), denied('invalid_permit'));
  }
  for (const patch of [{ credentialExpiresAt: '2026-10-21T00:00:00Z' }, { maxAttempts: 75 }, { maxReservedMicros: 1_500_000 }]) {
    assert.throws(() => validatePublicBetaPermit({ ...f.permit, ...patch, additionalAllowance: grant }), denied('invalid_permit'));
  }
  const active = f.open();
  await assert.rejects(active.run(request(), async () => assert.fail('rate limit')), denied('rate_limited'));
  f.advance(Date.parse(f.permit.expiresAt) - START);
  assert.equal(active.snapshot().reason, 'expired');
});

test('a grant cannot be rebased, altered, duplicated, removed, or activated against a different prefix', t => {
  for (const mode of ['rebase', 'changed', 'duplicate', 'removed', 'stale', 'corruption']) {
    const f = fixture(t);
    f.open().close('shutdown');
    const grant = provideGrant(f);
    if (mode === 'stale') provideGrant(f, { journalSha256: '0'.repeat(64) });
    else {
      f.open().close('shutdown');
      if (mode === 'rebase') provideGrant(f);
      if (mode === 'changed') provideGrant(f, { ...grant, attempts: 4 });
      if (mode === 'duplicate') writeFileSync(f.journalPath,
        JSON.stringify(f.journal().find(r => r.event === 'allowance_activated')) + '\n', { flag: 'a' });
      if (mode === 'removed') {
        chmodSync(f.permitPath, 0o600); writeFileSync(f.permitPath, JSON.stringify(f.permit)); chmodSync(f.permitPath, 0o444);
      }
      if (mode === 'corruption') writeFileSync(f.journalPath, readFileSync(f.journalPath, 'utf8').replace(IMAGE, 'sha256:' + 'b'.repeat(64)));
    }
    const before = readFileSync(f.journalPath);
    assert.equal(f.open().snapshot().state, 'closed', mode);
    assert.deepEqual(readFileSync(f.journalPath), before);
  }
});

test('one-time addition cannot override a hard stop or exceed durable replay capacity', t => {
  for (const reason of ['operator_stop', 'clock_rollback', 'journal_failed', 'budget_exhausted', 'capacity']) {
    const f = fixture(t);
    const row = (event: object) => JSON.stringify({ ...event, at: START }) + '\n';
    if (reason === 'capacity') writeFileSync(f.journalPath, row({ event: 'opened', imageDigest: IMAGE }).repeat(400), { flag: 'a' });
    writeFileSync(f.journalPath, row({ event: 'closed', reason: reason === 'capacity' ? 'shutdown' : reason }), { flag: 'a' });
    provideGrant(f);
    const before = readFileSync(f.journalPath);
    const active = f.open();
    if (reason === 'budget_exhausted') {
      assert.equal(active.snapshot().state, 'open');
      active.close('shutdown');
      assert.equal(f.open().snapshot().state, 'open');
    } else {
      assert.equal(active.snapshot().state, 'closed');
      assert.deepEqual(readFileSync(f.journalPath), before);
    }
  }
});

test('grant activation is durable before admission and fails closed on sync error or incorrect image', t => {
  const f = fixture(t);
  f.open().close('shutdown'); provideGrant(f);
  const before = readFileSync(f.journalPath);
  assert.equal(createPublicBeta(f.options, 'sha256:' + 'c'.repeat(64)).snapshot().reason, 'invalid_permit');
  assert.equal(existsSync(f.ownerPath), false);
  assert.deepEqual(readFileSync(f.journalPath), before);
  let syncs = 0;
  const failed = f.open({ syncFile: fd => { fsyncSync(fd); if (++syncs === 2) throw new Error('simulated sync failure'); } });
  assert.equal(failed.snapshot().state, 'closed');
  assert.equal(f.open().snapshot().reason, 'already_consumed');
  assert.equal(f.journal().filter(r => r.event === 'attempt').length, 0);
});
