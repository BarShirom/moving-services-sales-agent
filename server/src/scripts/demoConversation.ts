import express from 'express';
import { fileURLToPath } from 'node:url';
import { createApp } from '../app.js';
import { recoveryEpisodes } from '../evals/conversationRecoveryCases.js';

// Opt-in local walkthrough only. Fixtures supply facts, never replies, prices or actions.
// Unlisted messages produce an empty patch so recovery can be exercised without a provider.
const examples = recoveryEpisodes.filter(episode => episode.split === 'development');
const turns = examples.flatMap(episode => episode.turns);
const app = createApp({
  now: () => new Date('2026-12-17T10:00:00Z'),
  extractor: ({ text }) => {
    const patch = turns.find(turn => turn.reply === text.trim())?.patch;
    return patch ? { moveDetails: structuredClone(patch) } : {};
  },
});
app.use(express.static(fileURLToPath(new URL('../../../client/dist/', import.meta.url))));
app.listen(3102, '127.0.0.1', () => {
  console.log('Offline walkthrough on http://localhost:3102/ — use only synthetic data. No live extraction.');
  for (const turn of examples.find(example => example.id === 'reconstruction')!.turns) console.log(turn.reply);
  console.log('אין לי כרגע');
  console.log('כן');
});
