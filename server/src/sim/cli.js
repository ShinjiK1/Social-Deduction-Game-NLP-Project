// Plays games between AI players and saves them like games played on the site, flagged as AI.
// Run `npm run sim -- --help` for the options.

import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkAiColumns, logGame } from '../db.js';
import { MAX_PLAYERS, MIN_PLAYERS, SETTING_RANGES } from '../rooms.js';
import { revealsWord, sameWord } from '../text.js';
import { CATEGORIES } from '../words.js';
import { PROMPT_VERSION } from './agent.js';
import { playGame } from './game.js';
import { createChat, listModels, LlmError } from './llm.js';

const HELP = `Usage: npm run sim -- [options]

Plays games between AI players. Each run writes to server/data/sim/<run id>/:
  games.jsonl   finished games, in the same shape as the records saved to Supabase
  trace.jsonl   every model call of every game: replies, reasoning and rejected moves
  run.json, summary.json

Options:
  --games N               games to play (default 10)
  --models a,b            models to seat, one picked at random per seat (default qwen3:8b).
                          "mock" plays random moves without a model, for testing.
  --players N | N-M       players per game, picked per game (default 3-5)
  --rounds N | N-M        hint rounds per game, picked per game (default 2)
  --temperature X | X-Y   sampling temperature, picked per seat (default 0.6-1.0)
  --reasoning-effort E    sent to the server as reasoning_effort; "none" turns off qwen3's thinking
                          (default: the model's own setting)
  --categories a,b        word categories to use (default: all)
  --concurrency N         games played at the same time (default 4)
  --base-url URL          OpenAI-compatible API (default $SIM_BASE_URL or http://localhost:11434/v1).
                          An API key, if needed, is read from $SIM_API_KEY.
  --max-tokens N          reply limit per model call, reasoning included (default 4096)
  --max-retries N         extra tries after an illegal move before the game is abandoned (default 3)
  --timeout S             seconds to wait for one model reply (default 300)
  --run-id ID             name for this run, saved in each AI player's agent_config (default: start time)
  --out DIR               folder for the run's files (default server/data/sim)
  --save                  also save finished games to Supabase, in the real tables, flagged as AI
  --dev                   with --save, save to the dev_* tables instead
`;

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

/** Parses "5" or "3-5" into [min, max] within the given bounds. */
function range(name, text, min, max, { integer = true } = {}) {
  const parts = String(text).split('-').map(Number);
  const [lo, hi = lo] = parts;
  const valid = parts.length <= 2 && parts.every((n) => Number.isFinite(n) && (!integer || Number.isInteger(n)));
  if (!valid || lo > hi || lo < min || hi > max) {
    fail(`--${name} must be a number or a range like ${integer ? '3-5' : '0.6-1.0'}, between ${min} and ${max}.`);
  }
  return [lo, hi];
}

const count = (name, text, min = 1) => range(name, text, min, Number.MAX_SAFE_INTEGER)[0];
const list = (text) => String(text).split(',').map((s) => s.trim()).filter(Boolean);

let opt;
try {
  ({ values: opt } = parseArgs({
    options: {
      games: { type: 'string', default: '10' },
      models: { type: 'string', default: 'qwen3:8b' },
      players: { type: 'string', default: '3-5' },
      rounds: { type: 'string', default: '2' },
      temperature: { type: 'string', default: '0.6-1.0' },
      'reasoning-effort': { type: 'string' },
      categories: { type: 'string' },
      concurrency: { type: 'string', default: '4' },
      'base-url': { type: 'string', default: process.env.SIM_BASE_URL ?? 'http://localhost:11434/v1' },
      'max-tokens': { type: 'string', default: '4096' },
      'max-retries': { type: 'string', default: '3' },
      timeout: { type: 'string', default: '300' },
      'run-id': { type: 'string' },
      out: { type: 'string' },
      save: { type: 'boolean', default: false },
      dev: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  }));
} catch (err) {
  fail(`${err.message}\n\n${HELP}`);
}
if (opt.help) {
  console.log(HELP);
  process.exit(0);
}

const settings = {
  games: count('games', opt.games),
  models: list(opt.models),
  players: range('players', opt.players, MIN_PLAYERS, MAX_PLAYERS),
  rounds: range('rounds', opt.rounds, ...SETTING_RANGES.rounds),
  temperature: range('temperature', opt.temperature, 0, 2, { integer: false }),
  reasoningEffort: opt['reasoning-effort'] ?? null,
  categories: opt.categories ? list(opt.categories) : null,
  concurrency: count('concurrency', opt.concurrency),
  maxRetries: count('max-retries', opt['max-retries'], 0),
};
const server = {
  baseUrl: opt['base-url'],
  apiKey: process.env.SIM_API_KEY,
  maxTokens: count('max-tokens', opt['max-tokens']),
  timeoutSeconds: count('timeout', opt.timeout),
  reasoningEffort: settings.reasoningEffort,
};
const runId = opt['run-id'] ?? `sim-${new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}`;
const outDir = join(opt.out ?? fileURLToPath(new URL('../../data/sim/', import.meta.url)), runId);

if (settings.models.length === 0) fail('--models needs at least one model.');
const unknownCategories = (settings.categories ?? []).filter((c) => !CATEGORIES.some((k) => k.name === c));
if (unknownCategories.length > 0) {
  fail(`Unknown categories: ${unknownCategories.join(', ')}. Choose from: ${CATEGORIES.map((c) => c.name).join(', ')}.`);
}
if (opt.dev && !opt.save) console.warn('Note: --dev only matters with --save.');

// ------------------------------------------------------------------ checks before playing

const realModels = settings.models.filter((m) => m !== 'mock');
if (realModels.length > 0) {
  let available;
  try {
    available = await listModels(server);
  } catch (err) {
    fail(err instanceof LlmError ? err.message : String(err));
  }
  const missing = realModels.filter((m) => !available.includes(m));
  if (missing.length > 0) {
    fail(`The model server doesn't have ${missing.join(', ')} (it has: ${available.join(', ') || 'nothing'}). ` +
      `With Ollama, run: ollama pull ${missing[0]}`);
  }
}
if (opt.save) {
  const problem = await checkAiColumns({ dev: opt.dev });
  if (problem) fail(problem);
}

// ------------------------------------------------------------------ play

await mkdir(outDir, { recursive: true });
const startedAt = new Date();
await writeFile(join(outDir, 'run.json'), `${JSON.stringify({
  run_id: runId,
  started_at: startedAt.toISOString(),
  prompt_version: PROMPT_VERSION,
  base_url: server.baseUrl,
  max_tokens: server.maxTokens,
  save: opt.save ? (opt.dev ? 'dev tables' : 'real tables') : 'local only',
  ...settings,
}, null, 2)}\n`);

console.log(`Run ${runId}: ${settings.games} games with ${settings.models.join(', ')}, ` +
  `${settings.concurrency} at a time. Saving to ${opt.save ? `Supabase (${opt.dev ? 'dev' : 'real'} tables) and ` : ''}${outDir}`);

const chat = createChat(server);
const results = [];
let started = 0;
let stopping = false;
let failuresInARow = 0;

process.on('SIGINT', () => {
  if (stopping) process.exit(130);
  stopping = true;
  console.log('\nStopping after the games in progress finish. Press Ctrl+C again to quit now.');
});

const width = String(settings.games).length;
async function worker() {
  while (!stopping && started < settings.games) {
    const game = ++started;
    const result = await playGame({ chat, runId, ...settings });
    await appendFile(join(outDir, 'trace.jsonl'), `${JSON.stringify({ game, ...result.trace })}\n`);
    const calls = result.trace.calls;
    const rejected = calls.filter((c) => c.error).length;
    const label = `[${String(game).padStart(width)}/${settings.games}]`;
    if (result.record) {
      await appendFile(join(outDir, 'games.jsonl'), `${JSON.stringify(result.record)}\n`);
      if (opt.save) await logGame(result.record, { dev: result.dev });
      failuresInARow = 0;
      const r = result.record;
      console.log(`${label} ${r.vote_outcome.padEnd(8)} ${r.num_players} players, ${r.num_rounds} round${r.num_rounds === 1 ? '' : 's'}, ` +
        `"${r.word}"  ${(result.trace.ms / 1000).toFixed(1)}s, ${calls.length} calls, ${rejected} rejected`);
    } else {
      failuresInARow++;
      console.log(`${label} FAILED   ${result.error}`);
      if (failuresInARow >= 5 && !stopping) {
        stopping = true;
        console.error('5 games in a row failed, so the run is stopping. Check the model server and trace.jsonl.');
      }
    }
    results.push(result);
  }
}
await Promise.all(Array.from({ length: Math.min(settings.concurrency, settings.games) }, worker));

// ------------------------------------------------------------------ summary

const wallMs = Date.now() - startedAt.getTime();
const finished = results.filter((r) => r.record).map((r) => r.record);
const calls = results.flatMap((r) => r.trace.calls);
const caught = finished.filter((r) => r.vote_outcome === 'caught');
const hints = finished.flatMap((r) => r.hints);
// Signs of unrealistic play, worth watching when changing prompts or models.
const repeatedHints = finished.flatMap((r) => r.hints.filter((h, i) => r.hints.slice(0, i).some((e) => sameWord(e.text, h.text))));
const larperSaidWord = finished.filter((r) => r.hints.some((h) => h.seat === r.larper_seat && revealsWord(h.text, r.word)));
const gamesPerHour = finished.length / (wallMs / 3_600_000);
const summary = {
  run_id: runId,
  games_finished: finished.length,
  games_failed: results.length - finished.length,
  failures: Object.entries(Object.groupBy(results.filter((r) => r.error), (r) => r.reason)).map(([reason, rs]) => ({ reason, count: rs.length })),
  wall_seconds: Math.round(wallMs / 1000),
  games_per_hour: Math.round(gamesPerHour),
  hours_for_5000_games: finished.length ? Math.round((5000 / gamesPerHour) * 10) / 10 : null,
  vote_outcomes: Object.fromEntries(['caught', 'tie', 'missed', 'no_votes'].map((o) => [o, finished.filter((r) => r.vote_outcome === o).length])),
  larper_guessed_word: `${caught.filter((r) => r.larper_guess_correct).length}/${caught.length}`,
  model_calls: calls.length,
  rejected_moves: calls.filter((c) => c.error).length,
  avg_call_seconds: calls.length ? Math.round(calls.reduce((s, c) => s + c.ms, 0) / calls.length / 100) / 10 : null,
  prompt_tokens: calls.reduce((s, c) => s + c.prompt_tokens, 0),
  completion_tokens: calls.reduce((s, c) => s + c.completion_tokens, 0),
  avg_hint_length: hints.length ? Math.round((hints.reduce((s, h) => s + h.text.length, 0) / hints.length) * 10) / 10 : null,
  avg_hint_words: hints.length ? Math.round((hints.reduce((s, h) => s + h.text.split(' ').length, 0) / hints.length) * 10) / 10 : null,
  repeated_hints: repeatedHints.length,
  games_where_larper_said_word: larperSaidWord.length,
};
await writeFile(join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);

const pct = (n) => (finished.length ? ` (${Math.round((n / finished.length) * 100)}%)` : '');
const o = summary.vote_outcomes;
console.log(`
Finished ${summary.games_finished} of ${results.length} games in ${(wallMs / 60_000).toFixed(1)} min` +
  `${summary.games_failed ? ` (${summary.games_failed} failed)` : ''}.
  Votes:   caught ${o.caught}${pct(o.caught)}, tie ${o.tie}${pct(o.tie)}, missed ${o.missed}${pct(o.missed)}` +
  `${o.no_votes ? `, no votes ${o.no_votes}` : ''}; the larper guessed the word ${summary.larper_guessed_word} times when caught
  Hints:   ${summary.avg_hint_words} words (${summary.avg_hint_length} characters) on average; ` +
  `${summary.repeated_hints} repeated an earlier hint; the larper said the word in ${summary.games_where_larper_said_word} ` +
  `game${summary.games_where_larper_said_word === 1 ? '' : 's'}
  Calls:   ${summary.model_calls} (${summary.rejected_moves} rejected moves), ${summary.avg_call_seconds}s each on average, ` +
  `${summary.prompt_tokens} prompt + ${summary.completion_tokens} completion tokens
  Speed:   ${summary.games_per_hour} games/hour at this concurrency` +
  `${summary.hours_for_5000_games !== null ? `, about ${summary.hours_for_5000_games} hours for 5,000 games` : ''}
  Files:   ${outDir}`);
for (const { reason, count: n } of summary.failures) console.log(`  Failed:  ${n} game${n === 1 ? '' : 's'}, ${reason}`);
process.exit(0);
