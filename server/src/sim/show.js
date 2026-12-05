// Prints the games of a simulator run as readable transcripts: who played, every hint, the votes and
// the result, and with --thoughts the private thought behind each move.
// Run `npm run sim:show -- --help` for the options.

import { createReadStream, existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const RUNS_DIR = fileURLToPath(new URL('../../data/sim/', import.meta.url));
const OUTCOMES = ['caught', 'tie', 'missed', 'no_votes'];

const HELP = `Usage: npm run sim:show -- [run] [options]

Prints the games of a simulator run as transcripts: who played, every hint, the votes and the result.
[run] is a run id from server/data/sim, "latest" for the newest run, or the path to a run's folder.
With no run, lists the runs in server/data/sim.

Options:
  --game N | N-M     only these games, by their number in the run
  --outcome X        only games that ended this way: caught, tie, missed or no_votes
  --failed           only the games that were dropped, with every rejected move and why
  --thoughts         also show each agent's private thought behind its moves, and its rejected moves
  --limit N          most games to print (default 20; 0 prints them all)

To page through a long run, add "| more" at the end; to keep it, add "> games.txt".
`;

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

let opt;
let positionals;
try {
  ({ values: opt, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      game: { type: 'string' },
      outcome: { type: 'string' },
      failed: { type: 'boolean', default: false },
      thoughts: { type: 'boolean', default: false },
      limit: { type: 'string', default: '20' },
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

let gameRange = null;
if (opt.game !== undefined) {
  const parts = opt.game.split('-').map(Number);
  const [lo, hi = lo] = parts;
  if (parts.length > 2 || !Number.isInteger(lo) || !Number.isInteger(hi) || lo < 1 || hi < lo) {
    fail('--game must be a game number or a range like 3-10.');
  }
  gameRange = [lo, hi];
}
if (opt.outcome !== undefined && !OUTCOMES.includes(opt.outcome)) fail(`--outcome must be one of: ${OUTCOMES.join(', ')}.`);
if (opt.outcome !== undefined && opt.failed) fail("Failed games have no outcome, so --outcome and --failed can't be used together.");
const limit = Number(opt.limit);
if (!Number.isInteger(limit) || limit < 0) fail('--limit must be a whole number, 0 or more.');
if (positionals.length > 1) fail(`Give one run at a time (got ${positionals.join(', ')}).`);

// Someone paging with `| head` may close the pipe early; that's not an error.
process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(0);
  throw err;
});

// ------------------------------------------------------------------ output helpers

// Colors only on a terminal, so piped or saved output stays plain text. What this script adds around
// the agents' text is ASCII for the same reason: Windows PowerShell mangles other characters when it
// pipes or saves output.
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (text) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = paint(1);
const dim = paint(2);
const red = paint(31);
const width = Math.max(60, Math.min(process.stdout.columns || 100, 120));

/** Prints text word-wrapped to the terminal, every line starting at the given indent. */
function note(text, indent, style) {
  const lines = [];
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && indent + last.length + 1 + word.length <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  for (const line of lines) console.log(style(' '.repeat(indent) + line));
}

function when(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const modelsOf = (run) => `${run.models.join(', ')}${run.reasoningEffort ? ` (reasoning ${run.reasoningEffort})` : ''}`;

// ------------------------------------------------------------------ reading runs

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

let skippedLines = 0;
/** Yields each line of a .jsonl file as an object, skipping (and counting) any that don't parse, like the end of a line still being written. */
async function* jsonLines(path) {
  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      skippedLines++;
      continue;
    }
    yield value;
  }
}

/** The runs in server/data/sim, oldest first. */
async function listRuns() {
  if (!existsSync(RUNS_DIR)) return [];
  const dirs = (await readdir(RUNS_DIR, { withFileTypes: true })).filter((d) => d.isDirectory());
  const runs = await Promise.all(dirs.map(async ({ name }) => ({
    id: name,
    run: await readJson(join(RUNS_DIR, name, 'run.json')),
    summary: await readJson(join(RUNS_DIR, name, 'summary.json')),
  })));
  return runs.sort((a, b) => (a.run?.started_at ?? '').localeCompare(b.run?.started_at ?? ''));
}

async function findRun(arg) {
  if (arg === 'latest') {
    const runs = await listRuns();
    if (runs.length === 0) fail(`There are no runs in ${RUNS_DIR} yet. Start one with: npm run sim -- --games 20`);
    return join(RUNS_DIR, runs.at(-1).id);
  }
  // npm runs this from server/, so a relative path is read from where the command was typed.
  for (const dir of [join(RUNS_DIR, arg), resolve(process.env.INIT_CWD ?? process.cwd(), arg)]) {
    if (existsSync(join(dir, 'games.jsonl')) || existsSync(join(dir, 'trace.jsonl'))) return dir;
  }
  fail(`There is no run "${arg}" in ${RUNS_DIR}. Run "npm run sim:show" without a run to list them.`);
}

// ------------------------------------------------------------------ printing

async function printRuns() {
  const runs = await listRuns();
  if (runs.length === 0) {
    console.log(`There are no runs in ${RUNS_DIR} yet. Start one with: npm run sim -- --games 20`);
    return;
  }
  const idWidth = Math.max(...runs.map((r) => r.id.length));
  console.log(`Runs in ${RUNS_DIR}, oldest first:\n`);
  for (const { id, run, summary } of runs) {
    let result = dim('no summary: still running, or stopped before it could write one');
    if (summary) {
      const o = summary.vote_outcomes;
      result = `${summary.games_finished} games${summary.games_failed ? ` (+${summary.games_failed} failed)` : ''}: ` +
        `caught ${o.caught}, tie ${o.tie}, missed ${o.missed}${o.no_votes ? `, no votes ${o.no_votes}` : ''}`;
    }
    console.log(`  ${bold(id.padEnd(idWidth))}  ${run ? when(run.started_at) : ' '.repeat(16)}  ${result}  ${run ? dim(modelsOf(run)) : ''}`);
  }
  console.log('\nShow one with: npm run sim:show -- <run id>   ("latest" shows the newest)');
}

function printGame(g) {
  const r = g.record;
  const bySeat = new Map(g.seats.map((s) => [s.seat, s]));
  const bySeatName = new Map(g.seats.map((s) => [s.name, s.seat]));
  const label = (seat) => `${bySeat.get(seat).name}${bySeat.get(seat).role === 'larper' ? ' (larper)' : ''}`;
  const nameWidth = Math.max(...g.seats.map((s) => label(s.seat).length));
  const widest = (key) => Math.max(...g.seats.map((s) => String(s[key] ?? '').length));
  const style = (s) => [s.persona, s.typing].filter(Boolean).join(', ');
  const styleWidth = Math.max(...g.seats.map((s) => style(s).length));

  const rounds = r ? `, ${r.num_rounds} round${r.num_rounds === 1 ? '' : 's'}` : '';
  const end = g.ok ? bold(g.vote_outcome.replace('_', ' ')) : red(`FAILED, ${g.error}`);
  console.log(`${bold(`== Game ${g.game}: "${g.word}" (${g.category}), ${g.seats.length} players${rounds}:`)} ${end}`);
  for (const s of g.seats) {
    const temperature = typeof s.temperature === 'number' ? `temp ${s.temperature.toFixed(2)}` : '';
    console.log(dim(`  ${label(s.seat).padEnd(nameWidth)}  ${s.model.padEnd(widest('model'))}  ${style(s).padEnd(styleWidth)}  ${temperature}`));
  }

  // Every model call for one move: the rejected tries, then the accepted one.
  const attempts = Map.groupBy(g.calls, (c) => `${c.kind} ${c.seat} ${c.round}`);
  let moves;
  if (r) {
    moves = [
      ...r.hints.map((h) => ({ kind: 'hint', seat: h.seat, round: h.round, text: h.text })),
      ...r.players.filter((p) => p.vote_for_seat != null)
        .map((p) => ({ kind: 'vote', seat: p.seat, round: null, text: `-> ${label(p.vote_for_seat)}` })),
      ...(r.larper_guess != null
        ? [{ kind: 'guess', seat: r.larper_seat, round: null, text: `"${r.larper_guess}" (${r.larper_guess_correct ? 'right' : 'wrong'})` }]
        : []),
    ];
  } else {
    // A failed game has no record, so its moves come from the trace, with none where no try was legal.
    moves = [...attempts.values()].map((calls) => {
      const { kind, seat, round } = calls[0];
      const move = calls.find((c) => !c.error)?.move;
      const text = move === undefined ? null : kind === 'vote' ? `-> ${label(bySeatName.get(move))}` : kind === 'guess' ? `"${move}"` : move;
      return { kind, seat, round, text };
    });
  }

  const indent = 4 + nameWidth + 2;
  const sections = Map.groupBy(moves, (m) => (m.kind === 'hint' ? `Round ${m.round}` : m.kind === 'vote' ? 'Votes' : "The larper's guess"));
  for (const [title, list] of sections) {
    console.log(`\n  ${title}`);
    for (const m of list) {
      console.log(`    ${label(m.seat).padEnd(nameWidth)}  ${m.text ?? red(`no legal ${m.kind}`)}`);
      const calls = attempts.get(`${m.kind} ${m.seat} ${m.round}`) ?? [];
      if (opt.thoughts || !g.ok) {
        for (const c of calls.filter((c) => c.error)) note(`rejected: ${c.error}`, indent, red);
      }
      const thought = calls.find((c) => !c.error)?.thought;
      if (opt.thoughts && thought) note(`thought: ${thought}`, indent, dim);
    }
  }
  console.log();
}

// ------------------------------------------------------------------ main

async function showRun(dir) {
  const run = await readJson(join(dir, 'run.json'));
  const records = new Map();
  if (existsSync(join(dir, 'games.jsonl'))) {
    for await (const r of jsonLines(join(dir, 'games.jsonl'))) records.set(r.session_id, r);
  }

  const wanted = (g) =>
    (opt.failed ? !g.ok : g.ok) &&
    (!opt.outcome || g.vote_outcome === opt.outcome) &&
    (!gameRange || (g.game >= gameRange[0] && g.game <= gameRange[1]));
  let total = 0;
  let failed = 0;
  const matching = [];
  const consider = (g) => {
    total++;
    if (!g.ok) failed++;
    if (!wanted(g)) return;
    g.record = records.get(g.session_id) ?? null;
    // Keep only what gets printed: the full model replies of a long run take hundreds of MB.
    g.calls = opt.thoughts || !g.record ? g.calls.map(({ content, reasoning, ...call }) => call) : [];
    matching.push(g);
  };

  // trace.jsonl has every game, failed ones too, numbered in the order they started. Without it
  // (deleted to save space, say) the saved games are numbered in the order they finished.
  const hasTrace = existsSync(join(dir, 'trace.jsonl'));
  if (hasTrace) {
    for await (const t of jsonLines(join(dir, 'trace.jsonl'))) consider(t);
  } else {
    [...records.values()].forEach((r, i) => consider({
      game: i + 1,
      ok: true,
      session_id: r.session_id,
      vote_outcome: r.vote_outcome,
      word: r.word,
      category: r.category,
      seats: r.players.map((p) => ({
        seat: p.seat,
        name: `Player ${p.seat + 1}`,
        model: p.agent_model ?? 'human',
        persona: p.agent_config?.persona,
        typing: p.agent_config?.typing,
        temperature: p.agent_config?.temperature,
        role: p.is_larper ? 'larper' : 'innocent',
      })),
      calls: [],
    }));
  }

  matching.sort((a, b) => a.game - b.game);
  const shown = limit ? matching.slice(0, limit) : matching;

  console.log(`Run ${bold(run?.run_id ?? basename(dir))}: ${total} games, ${total - failed} finished and ${failed} failed` +
    `${run ? `, ${modelsOf(run)}` : ''}\n`);
  shown.forEach(printGame);

  if (matching.length === 0) console.log(`No ${opt.failed ? 'failed' : 'finished'} games match.`);
  else if (shown.length < matching.length) {
    console.log(`Showed ${shown.length} of ${matching.length} games. --limit 0 shows them all; --game N-M picks others.`);
  }
  if (!opt.failed && failed > 0) {
    console.log(`${failed} failed game${failed === 1 ? ' was' : 's were'} left out; see ${failed === 1 ? 'it' : 'them'} with --failed.`);
  }
  if (opt.thoughts && !hasTrace) console.log('This run has no trace.jsonl, so there are no thoughts or rejected moves to show.');
  if (skippedLines > 0) {
    console.log(`Skipped ${skippedLines} line${skippedLines === 1 ? '' : 's'} that didn't parse (a run still in progress may be mid-write).`);
  }
}

if (positionals.length === 0) await printRuns();
else await showRun(await findRun(positionals[0]));
