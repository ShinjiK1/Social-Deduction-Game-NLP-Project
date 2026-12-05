// Chat client for any server with an OpenAI-compatible chat completions API: Ollama, llama.cpp,
// LM Studio, vLLM or a hosted API. The model name "mock" answers locally with random moves, which
// tests the simulator without a model.

import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const RETRYABLE_STATUS = new Set([408, 409, 429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3; // per request, for network errors and the statuses above

/** The model server failed or couldn't be reached. */
export class LlmError extends Error {}

/**
 * Returns chat({ model, messages, temperature, schema }) -> { content, reasoning, finishReason, usage, ms }.
 * `schema` is the JSON schema the reply must match; servers that support structured outputs enforce it.
 */
export function createChat({ baseUrl, apiKey, timeoutSeconds, maxTokens, reasoningEffort }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  return async function chat({ model, messages, temperature, schema }) {
    const started = Date.now();
    if (model === 'mock') return { ...mockReply(schema), ms: Date.now() - started };

    const body = JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      ...(reasoningEffort && { reasoning_effort: reasoningEffort }),
      ...(schema && { response_format: { type: 'json_schema', json_schema: { name: 'move', schema, strict: true } } }),
    });
    for (let attempt = 1; ; attempt++) {
      let failure;
      try {
        const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutSeconds * 1000) });
        if (res.ok) {
          const data = await res.json();
          const choice = data.choices?.[0];
          return {
            content: choice?.message?.content ?? '',
            reasoning: choice?.message?.reasoning ?? choice?.message?.reasoning_content ?? null,
            finishReason: choice?.finish_reason ?? null,
            usage: { prompt: data.usage?.prompt_tokens ?? 0, completion: data.usage?.completion_tokens ?? 0 },
            ms: Date.now() - started,
          };
        }
        failure = `HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`;
        if (!RETRYABLE_STATUS.has(res.status)) throw new LlmError(`${model}: ${failure}`);
      } catch (err) {
        if (err instanceof LlmError) throw err;
        failure = err.name === 'TimeoutError' ? `no reply within ${timeoutSeconds}s` : err.message;
      }
      if (attempt >= MAX_ATTEMPTS) throw new LlmError(`${model}: ${failure}`);
      await sleep(2000 * attempt);
    }
  };
}

/** Lists the models the server offers, or throws LlmError if it can't be reached. */
export async function listModels({ baseUrl, apiKey }) {
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return (data.data ?? []).map((m) => m.id);
  } catch (err) {
    throw new LlmError(`Can't reach the model server at ${baseUrl} (${err.message}). Is Ollama running?`);
  }
}

// ------------------------------------------------------------------ mock model

const MOCK_WORDS = ['big', 'small', 'round', 'fast', 'old', 'loud', 'soft', 'shiny', 'wild', 'sweet', 'rare', 'cold'];
const pick = (items) => items[randomInt(items.length)];

/** A random legal-looking move, with occasional bad replies so the retry path gets exercised. */
function mockReply(schema) {
  const props = schema?.properties ?? {};
  let move;
  if (props.vote) move = { thought: 'mock', vote: pick(props.vote.enum) };
  else if (props.guess) move = { thought: 'mock', guess: pick(MOCK_WORDS) };
  else move = { thought: 'mock', hint: randomInt(10) === 0 ? 'a mock hint that is far too long' : `${pick(MOCK_WORDS)} ${pick(MOCK_WORDS)}` };
  const content = randomInt(20) === 0 ? 'not json' : JSON.stringify(move);
  return { content, reasoning: null, finishReason: 'stop', usage: { prompt: 0, completion: 0 } };
}
