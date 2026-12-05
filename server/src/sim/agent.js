// How an AI player sees the game and makes a move. Prompts are built only from the player's own
// view of the room (Room.viewFor), so an agent never knows more than a human in the same seat would.

import { randomInt } from 'node:crypto';
import { GameError, MAX_HINT_LENGTH } from '../rooms.js';
import { cleanHint, revealsWord, sameWord } from '../text.js';
import { WORDS } from '../words.js';
import { EXAMPLE_GAMES } from './examples.js';

// Bump whenever the prompts, personas, example games or the checks on agents' moves change, so games
// played with different versions can be told apart.
// 2: larpers told that saying the word gives them away; guided thoughts; a hint that repeats an
//    earlier one is sent back (small models copy the hint before theirs, which people rarely do).
// 3: told how people play (mostly one word; associations, details, opinions, references) instead of
//    "a few words"; new play styles, three of which allow short phrases; a typing style per seat;
//    each seat is shown example games (examples.js).
// 4: a hint copied from one of the seat's example games is sent back.
export const PROMPT_VERSION = 4;

const EXAMPLES_PER_SEAT = 3;

// Play styles. Each seat gets one at random before roles are dealt, so a style never gives away a role.
export const PERSONAS = {
  plain: 'Your hints are the first obvious thing that comes to mind.',
  references: 'You love pop-culture references: shows, games, movies, celebrities and memes.',
  everyday: 'You think of your own life: places, stores, brands and moments where you would run into it.',
  jokester: 'You joke around: puns, opinions and slightly edgy takes ("overrated"). A short phrase is fine for these.',
  cautious: 'You play it safe with broad hints and try not to stand out.',
  sideways: 'You give sideways hints that only make sense if you already know the word.',
  detail: 'You pick one telling detail: a part, a material, a sound, a smell or how it is used. ' +
    'A short phrase is fine for these ("made of ___", "easy to ___").',
  feelings: 'You say how it makes you or the people around you feel, or what they think of it. ' +
    'A short phrase is fine for these ("___ hates this").',
  analytical: 'You read the other hints closely and look for anyone whose hints seem off.',
};

// The play styles that may give short phrases. Every other style is asked for one word.
const PHRASE_PERSONAS = new Set(['jokester', 'detail', 'feelings']);

// How a player types, picked per seat like the play style. Players are split between the two.
export const TYPING = {
  casual: 'You type casually: mostly lowercase, no punctuation.',
  neat: 'You type neatly, starting with a capital letter.',
};

const RULES = `You are playing Catch the Larper, a social deduction word game, with other people.

How it works:
- Every player is told the same secret word except one player, the larper, who is only told the word's category.
- Players take turns giving one hint about the secret word, at most ${MAX_HINT_LENGTH} characters. The turn order is the same every round.
- The game rejects any innocent hint that contains the secret word. So a hint that says the word can only come from the larper, and gives them away.
- After the last round, every player votes for who they think the larper is. You can't vote for yourself.
- If the larper alone gets the most votes, they are caught: every innocent scores 1 point, and the larper gets one guess at the word for 0.5 points. Otherwise the larper scores 1 point. The larper wins ties.
- Players only see each other's hints. There is no chat.

How people play it:
- Most hints are a single word. Short phrases of two to four words are less common, and nobody writes a full sentence.
- Hints come in many kinds: something that goes with the word (a related thing, place, person, brand, show or game), a detail of it, an opinion or feeling about it, or where or when you'd come across it.
- A hint only has to make sense to people who know the word. What players avoid is giving it away: a full definition, or a hint that, together with the hints already given, leaves only one or two possible words.
- People draw on their own lives and on pop culture: places and stores near them, slang, celebrities, memes, games and shows. Jokes and blunt opinions are common.
- Innocents pick hints that click for anyone who knows the word but mean little to someone who only knows the category. In later rounds they often get more specific or obscure, to prove they know it.
- The larper gives something vague enough to fit many words in the category, or something that goes with the theme of the earlier hints. They never give the word they suspect it is: innocents can't say the word, so if the guess is right it gives the larper away.
- Nobody repeats a hint that has already been given.`;

// The "thought" field comes before the move in every reply, so it works as a short reasoning step.
const thought = (about) => `<one or two sentences: ${about}>`;

// ------------------------------------------------------------------ example games

/** Stops the simulator at startup if an edit to examples.js broke one of its rules. */
function checkExamples() {
  const listed = new Set(Object.values(WORDS).flat(2).map((w) => w.toLowerCase()));
  const problems = [];
  for (const g of EXAMPLE_GAMES) {
    const name = `example "${g.word}"`;
    if (listed.has(g.word.toLowerCase())) problems.push(`${name}: the word is in the word list`);
    if (!WORDS[g.category]) problems.push(`${name}: there is no category "${g.category}"`);
    const players = g.rounds[0]?.length ?? 0;
    if (g.rounds.some((r) => r.length !== players)) problems.push(`${name}: every round needs one hint per player`);
    if (!(g.larper >= 1 && g.larper <= players)) problems.push(`${name}: larper must be a player number from 1 to ${players}`);
    if (!['caught', 'not caught'].includes(g.outcome)) problems.push(`${name}: outcome must be 'caught' or 'not caught'`);
    for (const round of g.rounds) {
      round.forEach((hint, i) => {
        if (cleanHint(hint).length > MAX_HINT_LENGTH) problems.push(`${name}: "${hint}" is over ${MAX_HINT_LENGTH} characters`);
        if (i + 1 !== g.larper && revealsWord(hint, g.word)) problems.push(`${name}: "${hint}" contains the word`);
      });
    }
  }
  if (problems.length) throw new Error(`server/src/sim/examples.js breaks its rules:\n  ${problems.join('\n  ')}`);
}
checkExamples();

/** Picks the example games a seat is shown: a few at random, none from the category being played. */
export function pickExamples(category) {
  const pool = EXAMPLE_GAMES.filter((g) => g.category !== category);
  const picked = [];
  while (picked.length < EXAMPLES_PER_SEAT && pool.length) picked.push(pool.splice(randomInt(pool.length), 1)[0].word);
  return picked;
}

/** Every hint in the example games this seat was shown. */
function exampleHints(seat) {
  return (seat.examples ?? []).flatMap((word) => EXAMPLE_GAMES.find((g) => g.word === word).rounds.flat());
}

/** The example games, written out for the system prompt. */
function describeExamples(words) {
  const games = words.map((word) => EXAMPLE_GAMES.find((g) => g.word === word));
  const blocks = games.map((g) => {
    const result = g.outcome === 'caught'
      ? `The larper was caught and guessed "${g.guess}"${sameWord(g.guess ?? '', g.word) ? ' (right)' : ' (wrong)'}.`
      : "The larper wasn't caught.";
    return [
      `Category: ${g.category}. The secret word was "${g.word}", and Player ${g.larper} was the larper.`,
      ...g.rounds.map((round, r) => `Round ${r + 1}: ${round.map((h, i) => `"${h}"${i + 1 === g.larper ? ' (larper)' : ''}`).join(', ')}`),
      result,
    ].join('\n');
  });
  return `Some games people played, to show how their hints look. Don't reuse their hints.\n\n${blocks.join('\n\n')}`;
}

/** A move the agent got wrong in a way it can fix when told why. */
class MoveError extends Error {}

/** An agent couldn't make a legal move. The game is abandoned. */
export class AgentError extends Error {
  constructor(seatName, kind, tries) {
    const reason = `no legal ${kind} in ${tries} ${tries === 1 ? 'try' : 'tries'}`;
    super(`${seatName} made ${reason}`);
    this.reason = reason; // the same for every seat, for counting failures
  }
}

/**
 * Asks the agent in `seat` for one move of `kind` ('hint', 'vote' or 'guess') and plays it with
 * `submit(value)`. A move the room rejects is explained to the agent, which gets `maxRetries` more tries.
 * Every model call is passed to `log`.
 */
export async function act({ chat, seat, view, kind, submit, maxRetries, log }) {
  const targets = kind === 'vote' ? voteTargets(view) : null;
  const schema = {
    type: 'object',
    properties: {
      thought: { type: 'string' },
      [kind]: targets ? { type: 'string', enum: targets.map((t) => t.name) } : { type: 'string' },
    },
    required: ['thought', kind],
    additionalProperties: false,
  };
  const messages = [
    {
      role: 'system',
      content: [
        RULES,
        ...(seat.examples?.length ? [describeExamples(seat.examples)] : []),
        `You are ${seat.name}. ${PERSONAS[seat.persona]} ${TYPING[seat.typing]}`,
        'Always reply with a single JSON object and nothing else.',
      ].join('\n\n'),
    },
    { role: 'user', content: describe(view, kind, targets, seat) },
  ];

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    const reply = await chat({ model: seat.model, messages, temperature: seat.temperature, schema });
    const call = {
      kind,
      seat: seat.seat,
      round: kind === 'hint' ? view.game.round : null,
      attempt,
      ms: reply.ms,
      prompt_tokens: reply.usage.prompt,
      completion_tokens: reply.usage.completion,
      content: reply.content,
      reasoning: reply.reasoning,
      error: null,
    };
    log(call);
    try {
      const { thought, value } = parseMove(reply, kind);
      if (kind === 'hint' && view.game.hints.some((h) => sameWord(h.text, value))) {
        throw new MoveError(`"${value}" has already been given as a hint. Give a new one.`);
      }
      // Larpers in particular reuse the example larpers' hints, which would teach a classifier
      // words that only mean "larper" in simulated games.
      if (kind === 'hint' && exampleHints(seat).some((h) => sameWord(h, value))) {
        throw new MoveError(`"${value}" is a hint from one of the example games. Give your own.`);
      }
      submit(kind === 'vote' ? resolveVote(value, targets) : value);
      call.thought = thought;
      call.move = value;
      return;
    } catch (err) {
      if (!(err instanceof MoveError || err instanceof GameError)) throw err;
      call.error = err.message;
      messages.push(
        { role: 'assistant', content: reply.content || '(no reply)' },
        { role: 'user', content: `That move was rejected: ${err.message} Try again, replying with only the JSON object.` },
      );
    }
  }
  throw new AgentError(seat.name, kind, maxRetries + 1);
}

/** The game so far from this player's point of view, then what they have to do now. */
function describe(view, kind, targets, seat) {
  const g = view.game;
  const nameOf = (id) => {
    const name = view.players.find((p) => p.id === id)?.name ?? 'Unknown player';
    return id === view.meId ? `${name} (you)` : name;
  };
  const lines = [
    `Category: ${g.category}`,
    g.role === 'larper'
      ? 'You are the larper. You only know the category; every other player knows the secret word. Nobody knows you are the larper.'
      : `You are innocent. The secret word is "${g.word}". One of the other players is the larper.`,
    '',
    `Players in turn order: ${g.turnOrder.map(nameOf).join(', ')}`,
    `Rounds: ${g.rounds}`,
    '',
    'Hints so far:',
  ];
  if (g.hints.length === 0) lines.push('(none yet)');
  for (let round = 1; round <= g.rounds; round++) {
    const hints = g.hints.filter((h) => h.round === round);
    if (hints.length > 0) lines.push(`Round ${round}:`);
    for (const h of hints) lines.push(`- ${nameOf(h.playerId)}: ${h.text ? JSON.stringify(h.text) : '(no hint)'}`);
  }
  lines.push('');

  const larper = g.role === 'larper';
  // The form of the hint is set here, by play style, because models follow this line more than the rules.
  // "An association, not a description" is what keeps some models (gemma4) to single words.
  const form = PHRASE_PERSONAS.has(seat.persona)
    ? 'one word, or now and then a short phrase, never a sentence'
    : 'one word (or a two-word name) that is an association, not a description';
  const turn = `It's your turn in round ${g.round} of ${g.rounds}. Give a new hint: ${form}. At most ${MAX_HINT_LENGTH} characters.`;
  if (kind === 'hint') {
    lines.push(
      larper
        ? `${turn} Make it sound like you know the word: something vague enough to fit many words in the category, ` +
          'or something that goes with the theme of the hints so far. ' +
          "Never give the word you suspect it is, or any form of it: innocents can't say the word, so if you're right it gives you away."
        : `${turn} It can't contain the secret word. People who know the word should get it, but it shouldn't give the word away. ` +
          "If the hints so far already make the word clear, go sideways instead of adding another obvious one.",
      `Reply as {"thought": "${thought(larper
        ? 'what you think the word might be, and a hint that goes with it without naming it'
        : 'how to show you know the word without making it easy to guess')}", "hint": "<your hint>"}`,
    );
  } else if (kind === 'vote') {
    lines.push(
      larper
        ? "All hints are in and everyone votes. You're the larper, so vote for an innocent player: you win unless you alone get the most votes."
        : 'All hints are in. Vote for the player you think is the larper.',
      `You can vote for: ${targets.map((t) => t.name).join(', ')}.`,
      `Reply as {"thought": "${thought(larper ? 'who the others are most likely to suspect' : "whose hints fit the word worst")}", "vote": "<one of those names>"}`,
    );
  } else {
    lines.push(
      'The vote caught you. You get one guess at the secret word for 0.5 points.',
      `Reply as {"thought": "${thought('what the hints point to')}", "guess": "<the word>"}`,
    );
  }
  return lines.join('\n');
}

function voteTargets(view) {
  return view.game.participants
    .filter((id) => id !== view.meId)
    .map((id) => ({ id, name: view.players.find((p) => p.id === id).name }));
}

function parseMove(reply, kind) {
  if (reply.finishReason === 'length') throw new MoveError('Your reply was cut off. Keep your thought short.');
  const move = parseJson(reply.content);
  const raw = move?.[kind];
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new MoveError(`Reply with a JSON object that has a "${kind}" string.`);
  }
  // Models sometimes wrap the answer in quotes of their own.
  const value = raw.trim().replace(/^["'“”]+|["'“”]+$/g, '').trim();
  if (kind === 'hint' && cleanHint(value).length > MAX_HINT_LENGTH) {
    throw new MoveError(
      `Your hint "${value}" is ${cleanHint(value).length} characters long, over the ${MAX_HINT_LENGTH}-character limit. Use fewer words.`,
    );
  }
  return { thought: typeof move.thought === 'string' ? move.thought : '', value };
}

/** Parses a JSON object, tolerating code fences or stray text around it. */
function parseJson(text) {
  for (const candidate of [text, /\{[\s\S]*\}/.exec(text ?? '')?.[0]]) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/** Matches "Player 3", "player 3" or "3" to a player the agent may vote for. */
function resolveVote(value, targets) {
  const wanted = value.toLowerCase().replace(/\s+/g, ' ');
  const target = targets.find((t) => {
    const name = t.name.toLowerCase();
    return name === wanted || name.endsWith(` ${wanted}`);
  });
  if (!target) throw new MoveError(`"${value}" isn't one of the players you can vote for: ${targets.map((t) => t.name).join(', ')}.`);
  return target.id;
}
