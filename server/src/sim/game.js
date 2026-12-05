// Plays one game between AI players through the same Room the site uses, so the rules, word picks
// and the saved record are exactly those of a game played on the site.

import { randomInt } from 'node:crypto';
import { Room } from '../rooms.js';
import { act, AgentError, PERSONAS, pickExamples, PROMPT_VERSION, TYPING } from './agent.js';
import { LlmError } from './llm.js';

const PERSONA_NAMES = Object.keys(PERSONAS);
const TYPING_NAMES = Object.keys(TYPING);
const pick = (items) => items[randomInt(items.length)];
const between = ([min, max]) => min + randomInt(max - min + 1);

/**
 * Returns { record, dev, trace } for a finished game, or { error, reason, trace } when an agent couldn't make
 * a legal move or the model server failed. The trace has every model call, for debugging prompts.
 */
export async function playGame({ chat, runId, models, players, rounds, temperature, reasoningEffort, categories, maxRetries }) {
  const started = Date.now();
  let saved;
  const finished = new Promise((resolve) => (saved = resolve));
  const room = new Room('SIM', {
    emitTo() {},
    onEmpty() {},
    timers: false,
    saveGame: async (record, { dev }) => saved({ record, dev }),
  });

  const seats = [];
  const numPlayers = between(players);
  for (let i = 0; i < numPlayers; i++) {
    const seat = {
      seat: i,
      name: `Player ${i + 1}`,
      model: pick(models),
      persona: pick(PERSONA_NAMES),
      typing: pick(TYPING_NAMES),
      temperature: Math.round((temperature[0] + Math.random() * (temperature[1] - temperature[0])) * 100) / 100,
    };
    const config = {
      run_id: runId,
      prompt_version: PROMPT_VERSION,
      persona: seat.persona,
      typing: seat.typing,
      temperature: seat.temperature,
      ...(reasoningEffort && { reasoning_effort: reasoningEffort }),
    };
    seat.id = room.addPlayer(seat.name, `sim-${i}`, { agent: { model: seat.model, config } }).id;
    seats.push(seat);
  }
  const host = seats[0].id;
  room.updateSettings(host, { rounds: between(rounds), ...(categories && { categories }) });
  room.startGame(host);

  const g = room.game;
  // Each seat sees a few example games from other categories (kept in the trace, by word).
  for (const s of seats) s.examples = pickExamples(g.category);
  const calls = [];
  const trace = (extra) => ({
    run_id: runId,
    word: g.word,
    category: g.category,
    seats: seats.map(({ id, ...s }) => ({ ...s, role: id === g.larperId ? 'larper' : 'innocent' })),
    calls,
    ms: Date.now() - started,
    ...extra,
  });
  const move = (seat, kind, submit) =>
    act({ chat, seat, view: room.viewFor(seat.id), kind, submit, maxRetries, log: (call) => calls.push(call) });

  try {
    while (room.phase === 'hints') {
      const seat = seats.find((s) => s.id === room.currentTurnId());
      await move(seat, 'hint', (text) => room.submitHint(seat.id, text));
    }
    // Votes are secret until everyone has voted, so all agents vote at once on the same information.
    const votes = await Promise.allSettled(seats.map((s) => move(s, 'vote', (target) => room.submitVote(s.id, target))));
    const failed = votes.find((v) => v.status === 'rejected');
    if (failed) throw failed.reason;
    if (room.phase === 'guess') {
      const larper = seats.find((s) => s.id === g.larperId);
      await move(larper, 'guess', (text) => room.submitGuess(larper.id, text));
    }
  } catch (err) {
    if (err instanceof AgentError || err instanceof LlmError) {
      return { error: err.message, reason: err.reason ?? err.message, trace: trace({ ok: false, error: err.message }) };
    }
    throw err;
  }

  const { record, dev } = await finished;
  return { record, dev, trace: trace({ ok: true, error: null, session_id: record.session_id, vote_outcome: record.vote_outcome }) };
}
