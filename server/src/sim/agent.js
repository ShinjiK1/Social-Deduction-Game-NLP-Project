// How an AI player sees the game and makes a move. Prompts are built only from the player's own
// view of the room (Room.viewFor), so an agent never knows more than a human in the same seat would.

import { GameError, MAX_HINT_LENGTH } from '../rooms.js';
import { cleanHint, sameWord } from '../text.js';

// Bump whenever the prompts, personas or the checks on agents' moves change, so games played with
// different versions can be told apart.
// 2: larpers told that saying the word gives them away; guided thoughts; a hint that repeats an
//    earlier one is sent back (small models copy the hint before theirs, which people rarely do).
export const PROMPT_VERSION = 2;

// Play styles. Each seat gets one at random before roles are dealt, so a style never gives away a role.
export const PERSONAS = {
  terse: 'You keep hints very short, often a single word.',
  vague: 'You give vague, abstract hints that only make sense if you already know the word.',
  concrete: 'You give concrete hints about what it looks like, feels like or does.',
  wordplay: 'You like puns, wordplay and sideways associations.',
  cautious: 'You play it safe and try not to stand out.',
  bold: 'You take risks and give surprising hints.',
  situational: 'You hint at places, moments or situations where you would come across it.',
  analytical: 'You read the other hints closely and look for anyone whose hints seem off.',
};

const RULES = `You are playing Catch the Larper, a social deduction word game.

How it works:
- Every player is told the same secret word except one player, the larper, who is only told the word's category.
- Players take turns giving one short hint about the secret word, at most ${MAX_HINT_LENGTH} characters. The turn order is the same every round.
- The game rejects any innocent hint that contains the secret word. So a hint that says the word can only come from the larper, and gives them away.
- A good innocent hint shows the other innocents you know the word without making it easy for the larper to guess it.
- The larper has to blend in: they use the other hints to work out what the word might be, and give hints that sound like they know it.
- Good hints are short, a few words at most, and don't repeat a hint that has already been given.
- After the last round, every player votes for who they think the larper is. You can't vote for yourself.
- If the larper alone gets the most votes, they are caught: every innocent scores 1 point, and the larper gets one guess at the word for 0.5 points. Otherwise the larper scores 1 point. The larper wins ties.
- Players only see each other's hints. There is no chat.`;

// The "thought" field comes before the move in every reply, so it works as a short reasoning step.
const thought = (about) => `<one or two sentences: ${about}>`;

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
    { role: 'system', content: `${RULES}\n\nYou are ${seat.name}. ${PERSONAS[seat.persona]}\n\nAlways reply with a single JSON object and nothing else.` },
    { role: 'user', content: describe(view, kind, targets) },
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
function describe(view, kind, targets) {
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
  const turn = `It's your turn in round ${g.round} of ${g.rounds}. Give a new hint, a few words at most (${MAX_HINT_LENGTH} characters at most),`;
  if (kind === 'hint') {
    lines.push(
      larper
        ? `${turn} that makes you sound like you know the word. Don't say what you think the word is: innocents can't, so it would give you away.`
        : `${turn} that doesn't contain the secret word.`,
      `Reply as {"thought": "${thought(larper ? 'what you think the word might be' : 'how to show you know the word without making it easy to guess')}", "hint": "<your hint>"}`,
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
