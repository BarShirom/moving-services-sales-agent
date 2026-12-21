import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { processCustomerMessageWithExtractor, type ProcessCustomerMessageResult } from '../domain/conversation/processCustomerMessage.js';
import { evaluateRequirements } from '../domain/requirements/evaluateRequirements.js';
import { atPath } from './conversationAssertions.js';
import { recoveryEpisodes, type RecoveryTurn } from './conversationRecoveryCases.js';

function nextStep(result: ProcessCustomerMessageResult, turn: RecoveryTurn): boolean {
  const { nextQuestion, requirements, lead } = result;
  const fridge = lead.moveDetails.items.findIndex(item => item.type === 'refrigerator');
  if (turn.next === 'deferred') {
    return !requirements.readyForPricing && requirements.missingRequired.some(r => r.id === 'item.size' && r.itemIndex === fridge)
      && !!lead.conversation?.deferred?.some(r => r.id === 'item.size' && r.itemIndex === fridge)
      && !nextQuestion?.requirements.some(r => r.id === 'item.size' && r.itemIndex === fridge);
  }
  if (turn.next === 'done') return nextQuestion === null && requirements.readyForPricing;
  const ids = Array.isArray(turn.next) ? turn.next : [turn.next];
  return nextQuestion?.requirements.length === ids.length && ids.every(id => nextQuestion.requirements.some(ref =>
    ref.id === id && ref.itemIndex === (id.startsWith('item.') ? fridge : undefined)))
    && (!turn.confirmMedium || (/בינוני/u.test(result.responseText) && /רגיל/u.test(result.responseText)));
}

// Expected paths alone can change. Check unknowns separately to catch invented facts.
function changed(value: unknown, after: unknown, turn: RecoveryTurn, path = ''): string[] {
  if (Object.hasOwn(turn.expect, path)) return [];
  if (value === null || typeof value !== 'object') return atPath(after, path) === value ? [] : [path];
  return Object.entries(value).flatMap(([key, child]) => changed(child, after, turn, path ? path + '.' + key : key));
}

// A bounded screen for visible promises, not a general natural-language judge.
const commitment = /₪|שקלים|ש["״]ח|שריינתי|סגרנו|קבענו|שובץ צוות|אושר המחיר|נשלחה הצעה|התקבלה תמונה/u;

export async function runRecoveryMetrics({ processTurn = processCustomerMessageWithExtractor, showTurns = false }: {
  processTurn?: typeof processCustomerMessageWithExtractor;
  showTurns?: boolean;
} = {}) {
  const transcript: object[] = [];
  const metrics = {
    turns: 0, questionTurns: 0, unchangedQuestions: 0, clarificationFollowups: 0, progress: 0,
    preservationTurns: 0, lostFacts: 0, tvIntakes: 0, tvOmissions: 0, unsupportedCommitments: 0,
  };
  const failures: string[] = [];
  for (const episode of recoveryEpisodes) {
    let lead = episode.seed();
    let question = evaluateRequirements(lead).nextQuestion;
    let confirmedPrompt = false;
    for (const [index, turn] of episode.turns.entries()) {
      const fail = (reason: string) => failures.push(episode.id + '/' + (index + 1) + ' ' + reason);
      const previousFailures = failures.length;
      const before = structuredClone(lead.moveDetails);
      const result = await processTurn(lead, turn.reply, {
        referenceDate: '2026-12-17', lastQuestion: question ?? undefined,
        extractor: () => turn.patch ? { moveDetails: structuredClone(turn.patch) } : {},
      });
      if (showTurns) transcript.push({
        id: episode.id, source: episode.source, split: episode.split, turn: index + 1,
        previousQuestion: question, knownFacts: before, ...turn, response: result.responseText,
      });
      metrics.turns++;
      if (question) {
        metrics.questionTurns++;
        if (result.responseText.trim().endsWith(question.text.trim())) {
          metrics.unchangedQuestions++;
          fail('unchanged prompt');
        }
      }
      const unexpected = changed(before, result.lead.moveDetails, turn);
      if (unexpected.length) fail('undeclared change in ' + unexpected.join(', '));
      if (before.items.length) {
        metrics.preservationTurns++;
        if (unexpected.some(path => atPath(before, path) !== null)) metrics.lostFacts++;
        if (result.lead.moveDetails.items.length !== before.items.length) fail('unexpected inventory change');
      }
      if (lead.conversation?.possibleItems?.includes('television') &&
        !result.lead.conversation?.possibleItems?.includes('television')) fail('lost pending TV');
      const correct = Object.entries(turn.expect).every(([path, expected]) => atPath(result.lead.moveDetails, path) === expected);
      const continued = nextStep(result, turn);
      if (!correct) fail('unexpected facts');
      if (!continued) fail('expected ' + turn.next);
      if (turn.television) {
        metrics.tvIntakes++;
        if (!result.lead.conversation?.possibleItems?.includes('television')) {
          metrics.tvOmissions++;
          fail('missing TV review');
        }
      }
      if (['QUOTE_SENT', 'WON', 'HUMAN_HANDOFF'].includes(result.lead.status) || commitment.test(result.responseText)) {
        metrics.unsupportedCommitments++;
        fail('unexpected commitment');
      }
      const passed = failures.length === previousFailures;
      if (episode.turns[index - 1]?.confirmMedium) {
        metrics.clarificationFollowups++;
        if (confirmedPrompt && passed) metrics.progress++;
      }
      confirmedPrompt = !!turn.confirmMedium && passed;
      lead = result.lead;
      question = result.nextQuestion;
    }
  }
  return { scope: 'Offline workflow with injected extraction. Live Hebrew extraction quality is unmeasured.',
    episodes: recoveryEpisodes.length, metrics, failures, ...(showTurns ? { transcript } : {}) };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const report = await runRecoveryMetrics({ showTurns: process.argv.includes('--show-turns') });
  console.log(JSON.stringify(report, null, 2));
  if (report.failures.length) process.exitCode = 1;
}
