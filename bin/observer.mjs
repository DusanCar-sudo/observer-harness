#!/usr/bin/env node
import * as readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { loadObserverConfig, switchObserverTarget, PRESETS } from '../src/config.mjs';
import { collectTelemetry } from '../src/events.mjs';
import { renderGraph, PALETTE } from '../src/graph.mjs';
import { askObserver } from '../src/chat.mjs';

const USE_COLOR = !process.env.NO_COLOR && process.env.TERM !== 'dumb' && output.isTTY;

function startRainbowSpinner() {
  if (!output.isTTY) return () => {};
  const rainbow = [
    [255, 95, 135],
    [255, 135, 95],
    [255, 175, 0],
    [215, 255, 0],
    [0, 255, 135],
    [0, 215, 255],
    [95, 175, 255],
    [175, 135, 255],
  ];
  const levels = ['▫', '▪', '▢', '▣', '■'];
  const startedAt = Date.now();
  let frame = 0;

  const timer = setInterval(() => {
    const f = frame++;
    const t = f * 0.28;
    const cubes = Array.from({ length: 6 }, (_, i) => {
      const wave = (Math.sin(t - i * 0.75) + 1) * 0.5;
      const glyph = levels[Math.min(levels.length - 1, Math.floor(wave * levels.length))];
      const [r, g, b] = rainbow[Math.floor((t * 1.4 + i * 0.9) % rainbow.length)];
      return USE_COLOR ? `\x1b[38;2;${r};${g};${b}m${glyph}\x1b[0m` : glyph;
    }).join(' ');
    const dots = '.'.repeat((Math.floor(f / 4) % 3) + 1).padEnd(3, ' ');
    const secs = ((Date.now() - startedAt) / 1000).toFixed(1);
    output.write(`\r\x1b[K  ${cubes} ${PALETTE.slate(`Observer thinking${dots} ${secs}s`)}`);
  }, 70);

  return () => {
    clearInterval(timer);
    output.write('\r\x1b[K');
  };
}

function printBanner(config, telemetry) {
  const active = telemetry.events.filter((e) => e.kind === 'active').length;
  const needsYou = telemetry.events.filter((e) => e.kind === 'needs_you').length;
  const errors = telemetry.events.filter((e) => e.kind === 'error').length;
  console.log('');
  console.log(
    `  ${PALETTE.cyan('◆ OBSERVER')}  ${PALETTE.slate('·')}  ${PALETTE.bright(`${config.provider} · ${config.model}`)}`,
  );
  console.log(
    `  ${PALETTE.emerald(`${active} active`)} · ${PALETTE.amber(`${needsYou} needs-you`)} · ${PALETTE.coral(`${errors} errors`)} · ${PALETTE.violet(`${telemetry.panes.length} panes`)}`,
  );
  console.log(
    `  ${PALETTE.slate('Speak directly with Observer, or run /graph, /tail, /panes, /model, /help')}`,
  );
  console.log('');
}

function printHelp() {
  console.log([
    '',
    `  ${PALETTE.cyan('/graph')}             Overview dashboard (24h pulse, pane bars, signal mix, token cache)`,
    `  ${PALETTE.cyan('/graph events')}      Recent timeline of Observer events`,
    `  ${PALETTE.cyan('/graph panes')}       Pane state matrix & saved buffer sizes`,
    `  ${PALETTE.cyan('/graph tokens')}      Model turns & token distribution`,
    `  ${PALETTE.cyan('/graph errors')}      HTTP error breakdown`,
    `  ${PALETTE.cyan('/graph html [path]')}  Export interactive HTML/SVG dashboard (default /tmp)`,
    `  ${PALETTE.cyan('/tail [n]')}          Show last N observer.log entries (default 12)`,
    `  ${PALETTE.cyan('/panes')}             Show saved/live pane snapshots`,
    `  ${PALETTE.cyan('/model [provider]')}  Show or switch model (${PRESETS.map((p) => p.id).join(', ')})`,
    `  ${PALETTE.cyan('/clear')}             Reset conversation history`,
    `  ${PALETTE.cyan('/exit')}              Quit`,
    '',
  ].join('\n'));
}

async function runSingleTurn(state, question) {
  const telemetry = collectTelemetry();
  const stop = startRainbowSpinner();
  try {
    const reply = await askObserver(state.config, state.history, question, telemetry);
    stop();
    state.history.push({ role: 'user', content: question });
    state.history.push({ role: 'assistant', content: reply });
    console.log(`\n${PALETTE.cyan('Observer:')} ${reply}\n`);
  } catch (err) {
    stop();
    console.log(`\n${PALETTE.coral('Observer error:')} ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}

async function main() {
  const args = process.argv.slice(2);
  let config = loadObserverConfig();
  const state = { config, history: [] };

  // Non-interactive CLI shortcuts: `observer /graph [sub]` or `observer --graph [sub]` or `observer "question"`
  if (args.length > 0) {
    const first = args[0];
    if (first === '--help' || first === '-h') {
      printHelp();
      return;
    }
    if (first === '/graph' || first === '--graph') {
      const telemetry = collectTelemetry();
      console.log(renderGraph(args[1] ?? '', telemetry));
      return;
    }
    await runSingleTurn(state, args.join(' '));
    return;
  }

  printBanner(state.config, collectTelemetry());
  const rl = readline.createInterface({ input, output });
  rl.on('SIGINT', () => {
    rl.close();
  });

  try {
    for (;;) {
      let line;
      try {
        line = await rl.question(`${PALETTE.cyan('you')} ${PALETTE.slate('›')} `);
      } catch {
        break;
      }
      const trimmed = line.trim();
      if (!trimmed) continue;

      if (trimmed === '/exit' || trimmed === '/quit' || trimmed === ':q') break;
      if (trimmed === '/help' || trimmed === '?') {
        printHelp();
        continue;
      }
      if (trimmed === '/clear') {
        state.history = [];
        console.log(PALETTE.slate('  Cleared conversation history.\n'));
        continue;
      }
      if (trimmed.startsWith('/graph')) {
        const sub = trimmed.slice('/graph'.length).trim();
        console.log('\n' + renderGraph(sub, collectTelemetry()) + '\n');
        continue;
      }
      if (trimmed.startsWith('/tail')) {
        const n = Math.max(1, Number(trimmed.slice('/tail'.length).trim() || 12));
        const evs = collectTelemetry().events.slice(-n);
        console.log('');
        for (const e of evs) {
          const tag = e.kind === 'error' ? PALETTE.coral('ERR') : e.kind === 'needs_you' ? PALETTE.amber('YOU') : PALETTE.emerald('OK ');
          console.log(`  ${PALETTE.slate(e.ts.slice(11, 19))} ${tag} ${PALETTE.cyan(e.pane.padEnd(8))} ${e.message}`);
        }
        if (evs.length === 0) console.log(PALETTE.slate('  No events logged yet.'));
        console.log('');
        continue;
      }
      if (trimmed === '/panes') {
        const { panes, liveTiles } = collectTelemetry();
        console.log('');
        if (liveTiles.length > 0) {
          console.log(`  ${PALETTE.bright('Live tiles:')}`, JSON.stringify(liveTiles));
        }
        for (const p of panes) {
          console.log(`  ${PALETTE.violet(p.label.padEnd(18))} ${PALETTE.slate(`${(p.bytes / 1024).toFixed(1)} KB · ${p.updatedAt}`)}`);
        }
        if (panes.length === 0 && liveTiles.length === 0) {
          console.log(PALETTE.slate('  No panes found.'));
        }
        console.log('');
        continue;
      }
      if (trimmed.startsWith('/model')) {
        const spec = trimmed.slice('/model'.length).trim();
        if (!spec) {
          console.log(`\n  ${PALETTE.bright('Current:')} ${state.config.provider} · ${state.config.model} (${state.config.endpoint})`);
          console.log(`  ${PALETTE.slate('Presets:')} ${PRESETS.map((p) => p.id).join(', ')}\n`);
          continue;
        }
        const switched = switchObserverTarget(state.config, spec);
        if (!switched.ok) {
          console.log(`\n  ${PALETTE.coral('✗')} ${switched.error}\n`);
        } else {
          state.config = switched.config;
          console.log(`\n  ${PALETTE.emerald('✓')} Switched to ${state.config.provider} · ${state.config.model}\n`);
        }
        continue;
      }

      await runSingleTurn(state, trimmed);
    }
  } finally {
    rl.close();
  }
}

main();
