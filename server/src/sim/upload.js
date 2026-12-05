// Uploads the games of finished simulator runs to Supabase. Runs stay local until they're uploaded, so
// a run can be checked first, and runs played on another computer (sent as folders) can be added
// without sharing the Supabase key. Games already in Supabase are skipped, so it's safe to run twice.
// Run `npm run sim:upload -- --help` for the options.

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkAiColumns, findSavedGames, gameKey, saveGameOrThrow } from '../db.js';
import { PROMPT_VERSION } from './agent.js';

const RUNS_DIR = fileURLToPath(new URL('../../data/sim/', import.meta.url));
const CONCURRENCY = 4;

const HELP = `Usage: npm run sim:upload -- <run> [<run> ...] [options]

Uploads the finished games of simulator runs to Supabase, flagged as AI games. Each <run> is a run id
from server/data/sim or the path to a run's folder (for example one sent from another computer).
Games already in Supabase are skipped, so uploading a run twice is safe.

Options:
  --dev           upload to the dev_* tables instead of the real ones
  --dry-run       show what would be uploaded, without uploading
  --any-version   also upload games played with an older prompt version (such as old pilots)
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
      dev: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'any-version': { type: 'boolean', default: false },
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
if (positionals.length === 0) fail(`Name at least one run.\n\n${HELP}`);

function findRun(arg) {
  // npm runs this from server/, so a relative path is read from where the command was typed.
  for (const dir of [join(RUNS_DIR, arg), resolve(process.env.INIT_CWD ?? process.cwd(), arg)]) {
    if (existsSync(join(dir, 'games.jsonl'))) return dir;
  }
  fail(`There is no run "${arg}" with a games.jsonl, in ${RUNS_DIR} or as a folder path.`);
}

/** A run's finished games, checked to be simulator games. */
async function readRun(dir) {
  const games = [];
  let unreadable = 0;
  for (const line of (await readFile(join(dir, 'games.jsonl'), 'utf8')).split('\n')) {
    if (!line.trim()) continue;
    try {
      games.push(JSON.parse(line));
    } catch {
      unreadable++; // e.g. the last line of a run that was killed mid-write
    }
  }
  const notSimulated = games.filter((g) => !g.players?.length || !g.players.every((p) => p.is_ai === true && p.agent_config?.run_id));
  if (notSimulated.length) {
    fail(`${dir} has ${notSimulated.length} game(s) with human players or no run id. Only simulator runs can be uploaded.`);
  }
  const versions = [...new Set(games.flatMap((g) => g.players.map((p) => p.agent_config.prompt_version)))].sort();
  const models = [...new Set(games.flatMap((g) => g.players.map((p) => p.agent_model)))].sort();
  return { dir, games, unreadable, versions, models };
}

const runs = [];
for (const arg of positionals) runs.push(await readRun(findRun(arg)));

const problem = await checkAiColumns({ dev: opt.dev });
if (problem) fail(problem);

const tables = opt.dev ? 'dev tables' : 'real tables';
let toUpload = [];
for (const run of runs) {
  const oldVersions = run.versions.filter((v) => v !== PROMPT_VERSION);
  const saved = await findSavedGames(run.games, { dev: opt.dev });
  const fresh = run.games.filter((g) => !saved.has(gameKey(g)));
  console.log(`${basename(run.dir)}: ${run.games.length} games (${run.models.join(', ')}; prompt version ${run.versions.join(', ')}), ` +
    `${run.games.length - fresh.length} already in the ${tables}, ${fresh.length} to upload` +
    `${run.unreadable ? `; ${run.unreadable} unreadable line(s) skipped` : ''}`);
  if (oldVersions.length && !opt['any-version']) {
    fail(`${basename(run.dir)} was played with prompt version ${oldVersions.join(', ')}, but the current version is ${PROMPT_VERSION}. ` +
      'Older runs, like pilots, usually shouldn\'t go in the dataset. Add --any-version to upload it anyway.');
  }
  toUpload = toUpload.concat(fresh);
}

if (opt['dry-run'] || toUpload.length === 0) {
  console.log(opt['dry-run'] ? `\nDry run: nothing was uploaded.` : '\nNothing to upload.');
  process.exit(0);
}

console.log(`\nUploading ${toUpload.length} games to the ${tables}...`);
let uploaded = 0;
const failures = [];
let next = 0;
async function worker() {
  while (next < toUpload.length) {
    const game = toUpload[next++];
    try {
      await saveGameOrThrow(game, { dev: opt.dev });
      uploaded++;
      if (uploaded % 100 === 0) console.log(`  ${uploaded} of ${toUpload.length}`);
    } catch (err) {
      failures.push(err.message);
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

console.log(`Uploaded ${uploaded} of ${toUpload.length} games.`);
if (failures.length) {
  const reasons = Object.entries(Object.groupBy(failures, (m) => m)).map(([m, list]) => `  ${list.length} × ${m}`);
  console.error(`${failures.length} failed:\n${reasons.join('\n')}\nRun the same command again to retry them; uploaded games are skipped.`);
  process.exit(1);
}
process.exit(0);
