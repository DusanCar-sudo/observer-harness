import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';

import { loadObserverConfig, switchObserverTarget } from '../src/config.mjs';
import { parseObserverLog, parseJsonl, buildObserverContext } from '../src/events.mjs';
import { renderGraph, writeHtmlGraph } from '../src/graph.mjs';
import { askObserver } from '../src/chat.mjs';

describe('observer-harness', () => {
  it('parses observer.log signal kinds and hourly buckets', () => {
    const sample = [
      '2026-11-29 09:01:26\tPane 15\tUnknown\tThe agent is waiting for further instructions.',
      '2026-11-29 09:20:40\tPane 15\tUnknown\tNeeds you: The agent is asking a question.',
      '2026-11-29 09:09:32\tPane 15\tUnknown\tObserver error: HTTP 503: UNAVAILABLE',
    ].join('\n');

    const events = parseObserverLog(sample);
    assert.equal(events.length, 3);
    assert.equal(events[0].kind, 'active');
    assert.equal(events[1].kind, 'needs_you');
    assert.equal(events[2].kind, 'error');
    assert.equal(events[2].errorCode, '503');
    assert.equal(events[2].hour, '09');
  });

  it('renders /graph views and writes standalone HTML report', () => {
    const telemetry = {
      events: parseObserverLog([
        '2026-11-29 09:01:26\tPane 14\tUnknown\tNeeds you: Answer question.',
        '2026-11-29 09:09:32\tPane 15\tUnknown\tObserver error: HTTP 503: UNAVAILABLE',
        '2026-11-29 10:10:00\tPane 14\tWorking\tBuilding binary.',
      ].join('\n')),
      tokens: parseJsonl('{"turn":1,"model":"gpt-6.2-sol","input":1000,"output":250,"hitRatio":0.5}\n'),
      compactions: [{ beforeTokens: 70000, afterTokens: 20000 }],
      panes: [{ label: 'Tab 2 · Pane 14', bytes: 4096, updatedAt: '2026-11-29T09:10:00.000Z', tail: 'hello' }],
      liveTiles: [],
    };

    const overview = renderGraph('', telemetry, 80);
    assert.match(overview, /OBSERVER EVENT GRAPH/);
    assert.match(overview, /24h Pulse/);
    assert.match(overview, /Pane 14/);

    assert.match(renderGraph('events', telemetry, 80), /OBSERVER EVENTS TIMELINE/);
    assert.match(renderGraph('panes', telemetry, 80), /OBSERVER PANES GRAPH/);
    assert.match(renderGraph('tokens', telemetry, 80), /MODEL & TOKEN GRAPH/);
    assert.match(renderGraph('errors', telemetry, 80), /HTTP 503/);

    const tmpHtml = path.join(os.tmpdir(), `observer-graph-test-${Date.now()}.html`);
    writeHtmlGraph(telemetry, tmpHtml);
    const html = fs.readFileSync(tmpHtml, 'utf8');
    assert.match(html, /Observer Event Telemetry/);
    assert.match(html, /Pane 14/);
    fs.unlinkSync(tmpHtml);

    const ctx = buildObserverContext(telemetry);
    assert.match(ctx, /Total logged observations: 3/);
  });

  it('loads observer.toml + keys.json and switches providers cleanly', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-cfg-'));
    const toml = path.join(dir, 'observer.toml');
    const keys = path.join(dir, 'keys.json');
    fs.writeFileSync(toml, 'enabled = true\nprovider = "Google Gemini"\nendpoint = "https://generativelanguage.googleapis.com/v1beta/openai"\nmodel = "gemini-2.5-flash"\napi_key = "test-gem"\n');
    fs.writeFileSync(keys, JSON.stringify({ GROQ_API_KEY: 'gsk_test123' }));

    const cfg = loadObserverConfig({
      observerToml: toml,
      observerLog: path.join(dir, 'missing.log'),
      panesDir: path.join(dir, 'panes'),
      keysJson: keys,
      tokenLog: path.join(dir, 'tokens.jsonl'),
      contextMetrics: path.join(dir, 'ctx.jsonl'),
      apisBin: '',
    });
    assert.equal(cfg.model, 'gemini-2.5-flash');
    assert.equal(cfg.apiKey, 'test-gem');

    const sw = switchObserverTarget(cfg, 'groq');
    assert.equal(sw.ok, true);
    assert.equal(sw.config.provider, 'Groq');
    assert.equal(sw.config.apiKey, 'gsk_test123');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('heals 400 temperature errors and replies with workspace context', async () => {
    let attempts = 0;
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        attempts++;
        const parsed = JSON.parse(body);
        if ('temperature' in parsed) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'invalid temperature' } }));
          return;
        }
        assert.match(JSON.stringify(parsed.messages), /Pane 14/);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'Pane 14 is healthy.' } }] }));
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;

    try {
      const reply = await askObserver(
        { api: 'openai', endpoint: `http://127.0.0.1:${port}/v1`, model: 'test-model', apiKey: 'k' },
        [],
        'How is pane 14?',
        {
          events: parseObserverLog('2026-11-29 09:01:26\tPane 14\tWorking\tCompiling'),
          tokens: [],
          compactions: [],
          panes: [],
          liveTiles: [],
        },
      );
      assert.equal(reply, 'Pane 14 is healthy.');
      assert.equal(attempts, 2);
    } finally {
      server.close();
    }
  });

  it('retries with higher max_tokens when a reasoning model hits length with null content', async () => {
    const maxTokensSeen = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const parsed = JSON.parse(body);
        maxTokensSeen.push(parsed.max_tokens);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (maxTokensSeen.length === 1) {
          res.end(JSON.stringify({
            choices: [{ finish_reason: 'length', message: { content: null, reasoning_content: 'Thinking...' } }],
          }));
          return;
        }
        res.end(JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: 'Recovered after raising max_tokens.' } }],
        }));
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;

    try {
      const reply = await askObserver(
        { api: 'openai', endpoint: `http://127.0.0.1:${port}/v1`, model: 'reasoning-model', apiKey: 'k' },
        [],
        'Status?',
        { events: [], tokens: [], compactions: [], panes: [], liveTiles: [] },
      );
      assert.equal(reply, 'Recovered after raising max_tokens.');
      assert.equal(maxTokensSeen.length, 2);
      assert.ok(maxTokensSeen[1] > maxTokensSeen[0]);
    } finally {
      server.close();
    }
  });
});
