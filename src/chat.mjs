import { buildObserverContext } from './events.mjs';

const SYSTEM_PROMPT =
  'You are Observer, the supervisory agent in AURA. The user is speaking directly with you in a minimal terminal harness. ' +
  'Answer clearly and concisely grounded strictly in the live workspace telemetry, pane logs, and terminal snapshots provided. ' +
  'If the user asks about a pane, error, or blocked prompt, cite the exact pane, timestamp, and concrete next step.';

const HEALABLE_PARAMS = ['presence_penalty', 'frequency_penalty', 'temperature', 'reasoning_effort'];

/**
 * Send the conversation plus live telemetry context to the configured Observer model.
 */
export async function askObserver(config, history, question, telemetry) {
  if (!config.endpoint) {
    throw new Error('No Observer endpoint configured (use /model <provider> to select one).');
  }
  const context = buildObserverContext(telemetry);
  const augmented = [
    ...history.slice(-10),
    { role: 'user', content: `${context}\n\nUser message:\n${question}` },
  ];

  const base = config.endpoint.replace(/\/+$/, '');
  if (config.api === 'anthropic') {
    const res = await fetch(`${base}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: 900,
        system: SYSTEM_PROMPT,
        messages: augmented,
      }),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    }
    const json = await res.json();
    const reply = json?.content?.[0]?.text?.trim();
    if (!reply) throw new Error('Empty response from Anthropic Observer endpoint.');
    return reply;
  }

  // OpenAI-compatible path with automatic 400 parameter healing
  const body = {
    model: config.model,
    messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...augmented],
    temperature: 0.2,
    max_tokens: 2400,
  };
  let retriedLength = false;
  for (let attempt = 0; attempt <= HEALABLE_PARAMS.length + 1; attempt++) {
    const headers = { 'Content-Type': 'application/json' };
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const json = await res.json();
      const choice = json?.choices?.[0];
      const reply = choice?.message?.content?.trim();
      if (reply) return reply;
      if (choice?.finish_reason === 'length' && choice?.message?.reasoning_content && !retriedLength) {
        retriedLength = true;
        body.max_tokens = Math.max(body.max_tokens * 2, 4096);
        continue;
      }
      if (choice?.finish_reason === 'length') {
        throw new Error('Observer model exhausted max_tokens during reasoning before producing content.');
      }
      throw new Error('Empty response from Observer endpoint.');
    }
    const errText = await res.text();
    if (res.status === 400 && attempt < HEALABLE_PARAMS.length) {
      const lower = errText.toLowerCase();
      const bad = HEALABLE_PARAMS.find((p) => p in body && lower.includes(p));
      if (bad) {
        delete body[bad];
        continue;
      }
    }
    throw new Error(`HTTP ${res.status}: ${errText}`);
  }
  throw new Error('Observer request failed after parameter retries.');
}
