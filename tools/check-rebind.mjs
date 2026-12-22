// Offline compatibility probe. The grant already exists when the image changes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const emitReceipts = process.argv[3] === '--receipts';
assert.equal(process.argv.length, emitReceipts ? 4 : 3, 'Usage: node tools/check-rebind.mjs server/dist [--receipts]');
const moduleUrl = pathToFileURL(resolve(process.argv[2], 'safety/aiWindow.js'));
const { AI_WINDOW_PROJECT_ID, PUBLIC_BETA_RELEASE_ID, createPublicBeta, publicBetaJournalHeader,
  reserveAIWindowRequest } = await import(moduleUrl.href);

const original = 'sha256:' + 'a'.repeat(64), replacement = 'sha256:' + 'b'.repeat(64);
const permit = {
  version: 2, mode: 'public_beta', windowId: PUBLIC_BETA_RELEASE_ID, imageDigest: original,
  startsAt: '2031-01-01T23:59:00Z', expiresAt: '2031-01-03T00:00:00Z',
  maxAttempts: 25, maxReservedUnits: 5120000, maxReservedMicros: 500000,
  projectId: AI_WINDOW_PROJECT_ID, operatorApprovalRef: 'synthetic-release',
  credentialKeyId: 'synthetic-current', rotatedFromKeyId: 'synthetic-previous',
  rotationVerifiedAt: '2031-01-01T23:58:00Z', credentialExpiresAt: '2031-01-04T00:00:00Z',
};
const request = {
  model: 'gpt-6-luna', instructions: 'Offline only', store: false, max_output_tokens: 4000,
  reasoning: { effort: 'none' }, service_tier: 'default', input: [{ role: 'user', content: 'fixture' }],
  text: { format: { type: 'json_schema', name: 'fixture', strict: true,
    schema: { type: 'object', properties: {}, required: [], additionalProperties: false } } },
};
const cost = reserveAIWindowRequest(request);
const root = mkdtempSync(join(realpathSync(tmpdir()), 'moving-rebind-'));
const stateDir = join(root, 'state'), journal = join(stateDir, 'release.claim.jsonl');
const owner = join(stateDir, 'release.owner.json');
const read = () => readFileSync(journal, 'utf8');
const files = [], gates = [];
let now = Date.parse(permit.startsAt);
let receipts;

function appended(prefix, expected) {
  const history = read();
  assert.ok(history.startsWith(prefix), 'Earlier journal bytes changed');
  const line = history.slice(prefix.length);
  assert.match(line, /^[^\r\n]+\n$/);
  const row = JSON.parse(line);
  assert.deepEqual(row, expected);
  return row;
}

function provision(value) {
  const file = join(root, 'permit-' + files.length + '.json');
  writeFileSync(file, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
  files.push(file);
  chmodSync(file, 0o444);
  return file;
}

function open(permitPath, digest, at = () => now) {
  const gate = createPublicBeta({ stateDir, permitPath, wallNow: at, monotonicNow: () => now,
    ...(process.platform === 'win32' ? { syncDirectory: () => {} } : {}) }, digest);
  gates.push(gate);
  return gate;
}

async function spend(gate, count) {
  for (let n = 0; n < count; n++) {
    await gate.run(request, async () => true);
    now += 61000;
  }
}

try {
  mkdirSync(stateDir, { mode: 0o700 });
  writeFileSync(journal, JSON.stringify(publicBetaJournalHeader(permit)) + '\n', { flag: 'wx', mode: 0o600 });
  const initial = open(provision(permit), original);
  await spend(initial, 24);
  initial.close('shutdown');

  const grant = { operatorApprovalRef: 'synthetic-grant', attempts: 50, reservedMicros: 1000000,
    journalSha256: createHash('sha256').update(read()).digest('hex') };
  const funded = { ...permit, additionalAllowance: grant };
  const oldFile = provision(funded), active = open(oldFile, original);
  await spend(active, 2);
  const before = active.snapshot();
  assert.deepEqual(before, { state: 'open', reason: null, active: false, windowId: permit.windowId,
    expiresAt: permit.expiresAt, attempts: 26, reservedUnits: 26 * cost.units, reservedMicros: 26 * cost.micros });
  const running = read();
  assert.ok(existsSync(owner));
  active.close('shutdown');
  const ownerReleased = !existsSync(owner);
  assert.ok(ownerReleased, 'Graceful shutdown retained its lease');
  assert.deepEqual(active.snapshot(), { ...before, state: 'closed', reason: 'shutdown' });
  const closed = appended(running, { event: 'closed', reason: 'shutdown', at: now });

  const prefix = read(), newFile = provision({ ...funded, imageDigest: replacement });
  assert.equal(open(oldFile, replacement).snapshot().reason, 'invalid_permit');
  assert.equal(open(newFile, original).snapshot().reason, 'invalid_permit');
  assert.equal(open(newFile, replacement, () => Date.parse(permit.expiresAt)).snapshot().reason, 'expired');
  assert.ok(read() === prefix, 'Rejected binding or expiry changed history');
  const next = open(newFile, replacement);
  assert.deepEqual(next.snapshot(), before);
  const opened = appended(prefix, { event: 'opened', at: now, imageDigest: replacement });
  const lease = readFileSync(owner);
  await spend(next, 48);
  assert.equal(next.snapshot().attempts, 74);
  assert.equal(next.snapshot().reason, 'budget_exhausted');
  const terminal = read();
  await assert.rejects(next.run(request, async () => assert.fail('replenished grant')), { reason: 'budget_exhausted' });
  next.close('shutdown');
  assert.equal(next.snapshot().reason, 'budget_exhausted');
  assert.ok(readFileSync(owner).equals(lease), 'Terminal shutdown changed its lease');
  assert.equal(open(newFile, replacement).snapshot().reason, 'already_consumed');
  assert.ok(read() === terminal, 'Exhaustion must remain the final event');
  const events = terminal.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(events.at(-1).event, 'closed');
  assert.equal(events.at(-1).reason, 'budget_exhausted');
  assert.deepEqual(events.filter(row => row.event === 'allowance_activated').map(row => row.grant), [grant]);
  receipts = { closed, opened, ownerReleased };
} finally {
  for (const gate of gates) gate.close('shutdown');
  for (const file of files) if (existsSync(file)) chmodSync(file, 0o600);
  assert.equal(realpathSync(root), root);
  rmSync(root, { recursive: true, force: true });
}
console.log(emitReceipts ? JSON.stringify(receipts) : 'Synthetic image rebind passed.');
