# Catch The Larper

An online social deduction game used to collect hint data for training an imposter classifier.
Every player gets the same secret word except the **larper**, who only sees the category. Players
take turns giving short hints (25 characters max), then vote on who the larper is.

Play it at **https://catchthelarper.com**.

## How to play

1. Everyone gets the same secret word except one player, the **larper**, who only sees its category.
2. Players take turns giving a short hint (25 characters max) for a few rounds. Don't say the word itself.
3. Everyone votes for who they think the larper is.
4. If the larper alone gets the most votes, they're caught and each innocent scores +1. The larper then gets one guess at the word for +0.5.
5. Otherwise the larper scores +1. The larper wins ties.

## Rules and scoring (details)

- 3–5 players (the game plays very differently with more, so the cap keeps the data comparable). The turn order is shuffled once per game and kept for every round. The number of rounds can be set from 1 to 5.
- The host picks which word categories are in play (all of them by default, at least one).
- An innocent's hint can't contain the secret word. The larper's hints are never rejected, because a rejection would tell them they had hit the word (although the innocents would then know who the larper is from this anyways).
- Voting: you can't vote for yourself, and votes can't be changed once locked in.
- The larper is **caught** only if they alone have the most votes. **The larper wins ties.**
  - Caught: each innocent gets +1, and the larper gets one guess at the word (+0.5 if correct).
  - Not caught: the larper gets +1.

## Running locally

```bash
npm install
npm run dev   # server on :3001, client on http://localhost:5173 (also reachable on your LAN)
```

Open several browser tabs to play as several players. Each tab is its own player.
If you refresh a page, you go back to the same seat.

## Supabase setup

1. Create a Supabase project and run `supabase/schema.sql` in its SQL editor.
2. Copy `server/.env.example` to `server/.env`, then set `SUPABASE_URL` and `SUPABASE_SECRET_KEY`
   (Project Settings → API keys → secret key). Only the server uses this key.

When the schema changes, run `schema.sql` again (then `dev_schema.sql` if you use the dev tables) to
upgrade an existing database. Both files are safe to re-run and keep existing data.

If Supabase isn't configured or an insert fails, finished games are appended to
`server/data/games.jsonl`, so no data is lost.

### Dev tables

When the server runs with `npm run dev`, the lobby shows a **Save to dev tables** toggle (on by
default, host-only). While it's on, that room's games go to `dev_games`, `dev_game_players` and
`dev_hints` (plus the `dev_game_transcripts` view) instead of the real dataset, or to
`server/data/games.dev.jsonl` as the fallback. Run `supabase/dev_schema.sql` once, after
`schema.sql`, to create them. `npm start` never shows the toggle and always logs to the real tables.

## Data collected

Nicknames are never stored. Each finished game is written to three tables:

| Table | Contents |
|---|---|
| `games` | `session_id` (one per room, shared by all of that room's games), word, category, settings, `larper_seat`, `vote_outcome` (`caught` / `tie` / `missed` / `no_votes`), the larper's guess, `num_ai_players`, `has_ai_players` |
| `game_players` | one row per seat: `is_larper`, `turn_position`, `vote_for_seat`, `score_delta`, `anon_id`, `is_ai`, `agent_model`, `agent_config` |
| `hints` | `round`, `turn_index`, `seat`, `text`, `timed_out`, `ms_to_submit` (null if timed out). On a timeout, `text` is whatever was in the box, or `''` if it was empty (null before `rules_version` 2) |

`anon_id` stays the same for one player across all games in a room session. Use it to keep the
same people out of both the train and test sets. The `game_transcripts` view gives one row per
game with its hints in play order. If a rule change makes new games incomparable with older ones,
bump `RULES_VERSION` in `server/src/rooms.js`.

### AI players

A seat played by an AI agent has `is_ai = true`, the model that played it in `agent_model` (e.g.
`qwen3:8b`) and a free-form JSON description of the agent in `agent_config` (persona, prompt version,
sampling settings, run id, ...). Both are null for humans. Each game stores how many AI seats it had
(`num_ai_players`) and whether it had any (`has_ai_players`), so:

- human-only games: `where not has_ai_players`
- AI-only games: `where num_ai_players = num_players`
- mixed games: `where has_ai_players and num_ai_players < num_players`

The transcripts views include both columns, and every hint in them says whether an AI wrote it.
Only server-side code can seat an AI player (`room.addPlayer(name, socketId, { agent: { model, config } })`);
everyone who joins from the browser is logged as human.

## Simulated games

AI agents can play each other to generate training data. The simulator plays through the same `Room`
code as the site (no browser or sockets), so the rules, word picks and saved records are identical,
with every seat flagged as AI.

### Setup

1. Install [Ollama](https://ollama.com) and download a model: `ollama pull qwen3:8b`. Any server with
   an OpenAI-compatible chat API also works (llama.cpp, LM Studio, vLLM or a hosted API): pass
   `--base-url`, and set `SIM_API_KEY` if it needs a key.
2. To let Ollama answer several requests at once, set the `OLLAMA_NUM_PARALLEL` environment variable
   (e.g. `4`) and restart Ollama. To mix models in one run, also set `OLLAMA_MAX_LOADED_MODELS` so they
   all stay loaded (they have to fit in GPU memory together).

### Running

```bash
npm run sim -- --games 20                            # a pilot, saved only to server/data/sim/<run id>/
npm run sim -- --games 20 --reasoning-effort none    # qwen3 without its thinking step: much faster
npm run sim -- --games 20 --models mock              # random moves, no model needed: tests the pipeline
npm run sim -- --games 5000 --models qwen3:8b,gemma3:12b --save   # also save to Supabase
npm run sim -- --help                                # every option
```

Each run writes `games.jsonl` (the game records), `trace.jsonl` (every model call: the agent's
reasoning, its move, and why any move was rejected), `run.json` (the settings) and `summary.json`
(outcomes and speed) to `server/data/sim/<run id>/`. Read some games with their thoughts (below)
before starting a big run. Ctrl+C stops after the games in progress finish.

### Reading the results

`sim:show` prints a run's games as transcripts: who played (model, play style, typing style,
temperature, and who was the larper), every hint by round, the votes, and the larper's guess.

```bash
npm run sim:show                                  # list the runs, with their outcomes
npm run sim:show -- latest                        # the newest run's first 20 games
npm run sim:show -- <run id> --thoughts           # also each agent's private thought and rejected moves
npm run sim:show -- latest --outcome missed       # only games where the larper got away
npm run sim:show -- latest --failed               # the dropped games, and why each move was rejected
npm run sim:show -- latest --game 40-60 --limit 0
npm run sim:show -- --help                        # every option
```

Add `| more` at the end to page through a long run, or `> games.txt` to save it.

How the games are played:

- Each seat gets a model (from `--models`), a play style, a typing style (casual or neat) and a
  temperature at random, before roles are dealt. All four are saved in `agent_model` and
  `agent_config`, with the run id and `prompt_version`. Bump `PROMPT_VERSION` in
  `server/src/sim/agent.js` whenever the prompts, play styles or example games change.
- Each seat is also shown 3 example games, picked at random from `server/src/sim/examples.js` and
  never from the category being played, so its hints look like people's. The words in those games
  must not be in the word list (the simulator checks this when it starts), and they shouldn't come
  from the human games, which are the test set for the classifier.
- Agents see only what a human in their seat would see (`Room.viewFor`), and reply in JSON with a
  short private thought and their move.
- An illegal move (too long, contains the word, not valid JSON, a vote for someone who can't be voted
  for, a hint that repeats an earlier one or copies one from the agent's example games) is explained
  to the agent, which tries again up to `--max-retries` times. If it still fails, the game is
  dropped, so only complete games are saved.
- Turn timers are off, so for AI games `timed_out` is always false and `ms_to_submit` is how long the
  model took. Don't use either as a feature for AI games.
- `--save` saves to the real tables and `--save --dev` to the dev tables. Either refuses to start
  until the database has the AI player columns.

### Uploading runs to Supabase

Runs stay on your computer unless they were started with `--save`. `sim:upload` sends a finished
run's games to Supabase later, so you can check a run first, or add runs played on another computer
(send the run's folder; whoever uploads needs the Supabase key in `server/.env`).

```bash
npm run sim:upload -- <run id> --dry-run          # how many games would be uploaded, and which are already there
npm run sim:upload -- <run id> <run id>           # upload to the real tables
npm run sim:upload -- path/to/run-folder --dev    # a folder from elsewhere, to the dev tables
```

Games already in Supabase are skipped, so uploading a run twice, or retrying after a failure, is
safe. Only simulator games are accepted. Runs played with an older `PROMPT_VERSION` (such as old
pilots) are refused unless you add `--any-version`.

## Layout

```
server/src/index.js   Socket.IO event handlers and the static file server
server/src/rooms.js   room and game state machine, per-player views, building the logged record
server/src/text.js    hint and guess cleanup and word matching
server/src/words.js   word list (15 categories, ~640 words) with alternate names blocked in hints
server/src/db.js      Supabase logging with a local file fallback
server/src/sim/       the simulator: cli.js (options, runs, summary), game.js (one game),
                      agent.js (prompts and personas), examples.js (example games shown to agents),
                      llm.js (model client and the mock model), show.js (prints a run's games),
                      upload.js (sends finished runs to Supabase)
client/src/           React app (Home → Lobby → Game → Results)
supabase/schema.sql   tables, the log_game RPC, and the transcripts view
supabase/dev_schema.sql  dev_* copies of the tables, the log_dev_game RPC, and its transcripts view
```
