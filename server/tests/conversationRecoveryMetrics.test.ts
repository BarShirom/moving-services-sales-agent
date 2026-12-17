import assert from 'node:assert/strict';
import test from 'node:test';
import { recoveryEpisodes } from '../src/evals/conversationRecoveryCases.js';
import { processCustomerMessageWithExtractor } from '../src/domain/conversation/processCustomerMessage.js';
import { assertPublicEvalText } from '../src/evals/loadEvalCases.js';
import { runRecoveryMetrics } from '../src/evals/conversationRecoveryMetrics.js';

test('each recovery family stays within one split and exercises consecutive replies', () => {
  assert.equal(new Set(recoveryEpisodes.map(e => e.split)).size, 2);
  assert.equal(new Set(recoveryEpisodes.map(e => e.id)).size, recoveryEpisodes.length);
  for (const episode of recoveryEpisodes) {
    assert.ok(episode.turns.length >= 2);
    assert.ok(recoveryEpisodes.every(other => other.family !== episode.family || other.split === episode.split));
  }
});

test('multi-turn recovery preserves known facts, resolves or defers clarifications and makes no commitments', async () => {
  const { metrics, failures, transcript } = await runRecoveryMetrics({ showTurns: true });
  assert.equal(transcript?.length, metrics.turns);
  assertPublicEvalText(JSON.stringify(transcript));
  assert.deepEqual(failures, []);
  assert.equal(metrics.progress, metrics.clarificationFollowups);
  assert.ok(metrics.clarificationFollowups >= 4 && metrics.tvIntakes >= 2 && metrics.preservationTurns >= 20);
});

test('a repeated question, lost negative or false agreement makes the benchmark fail', async () => {
  const { metrics, failures } = await runRecoveryMetrics({
    processTurn: async (lead, text, options) => {
      const result = await processCustomerMessageWithExtractor(lead, text, options);
      if (text === 'כן') {
        result.responseText = options.lastQuestion!.text;
        result.lead.moveDetails.pickup.elevator = null;
        result.lead.status = 'WON';
      }
      return result;
    },
  });
  assert.ok(failures.length);
  assert.ok(metrics.unchangedQuestions && metrics.lostFacts && metrics.unsupportedCommitments);
  assert.ok(metrics.progress < metrics.clarificationFollowups);
});
