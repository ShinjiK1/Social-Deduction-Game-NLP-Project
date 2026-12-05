import { createClient } from '@supabase/supabase-js';
import { appendFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const { SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;

const supabase =
  SUPABASE_URL && SUPABASE_SECRET_KEY
    ? createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, { auth: { persistSession: false } })
    : null;

const fallbackDir = fileURLToPath(new URL('../data/', import.meta.url));
const fallbackFile = `${fallbackDir}games.jsonl`;
const devFallbackFile = `${fallbackDir}games.dev.jsonl`;

if (!supabase) {
  console.warn(`Supabase not configured; finished games will be written to ${fallbackFile}`);
}

/**
 * Checks that Supabase is set up and has the AI player columns, which re-running the schema files adds.
 * Saving AI games before that would store their players as humans, because the old log_game ignores the flags.
 */
export async function checkAiColumns({ dev = false } = {}) {
  if (!supabase) return 'Supabase is not configured: set SUPABASE_URL and SUPABASE_SECRET_KEY in server/.env.';
  const table = dev ? 'dev_game_players' : 'game_players';
  const { error } = await supabase.from(table).select('is_ai, agent_model, agent_config').limit(1);
  if (!error) return null;
  return `${table} is missing the AI player columns (${error.message}). Re-run supabase/schema.sql` +
    `${dev ? ' and supabase/dev_schema.sql' : ''} in the Supabase SQL editor.`;
}

/** Identifies a game across the local files and Supabase: its room session and start time. */
export const gameKey = (game) => `${game.session_id} ${Date.parse(game.started_at)}`;

/** The gameKeys of those of `records` that are already in Supabase. */
export async function findSavedGames(records, { dev = false } = {}) {
  const table = dev ? 'dev_games' : 'games';
  const sessionIds = [...new Set(records.map((r) => r.session_id))];
  const saved = new Set();
  for (let i = 0; i < sessionIds.length; i += 100) {
    const { data, error } = await supabase.from(table).select('session_id, started_at').in('session_id', sessionIds.slice(i, i + 100));
    if (error) throw new Error(`Couldn't read ${table}: ${error.message}`);
    for (const row of data) saved.add(gameKey(row));
  }
  return saved;
}

/** Saves a finished game to Supabase like logGame, but throws if that fails instead of writing a fallback file. */
export async function saveGameOrThrow(record, { dev = false } = {}) {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { error } = await supabase.rpc(dev ? 'log_dev_game' : 'log_game', { payload: record });
  if (error) throw new Error(error.message);
}

/**
 * Saves a finished game. Writes to Supabase via the log_game RPC (one transaction),
 * falling back to a local JSONL file so no game is lost if Supabase is down or unset.
 * Dev games go to the dev_* tables through log_dev_game, and to their own fallback file.
 */
export async function logGame(record, { dev = false } = {}) {
  const rpc = dev ? 'log_dev_game' : 'log_game';
  if (supabase) {
    const { error } = await supabase.rpc(rpc, { payload: record });
    if (!error) return;
    console.error(`Supabase ${rpc} failed, writing to fallback file:`, error.message);
  }
  await mkdir(fallbackDir, { recursive: true });
  await appendFile(dev ? devFallbackFile : fallbackFile, `${JSON.stringify(record)}\n`);
}
