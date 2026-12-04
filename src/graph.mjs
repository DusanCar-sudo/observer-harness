import * as fs from 'node:fs';

const USE_COLOR = !process.env.NO_COLOR && process.env.TERM !== 'dumb';

const rgb = (r, g, b, s) => (USE_COLOR ? `\x1b[38;2;${r};${g};${b}m${s}\x1b[0m` : s);
const bold = (s) => (USE_COLOR ? `\x1b[1m${s}\x1b[0m` : s);
const dim = (s) => (USE_COLOR ? `\x1b[2m${s}\x1b[0m` : s);

export const PALETTE = {
  cyan: (s) => rgb(0, 229, 255, s),
  emerald: (s) => rgb(52, 211, 153, s),
  amber: (s) => rgb(251, 191, 36, s),
  coral: (s) => rgb(248, 113, 113, s),
  violet: (s) => rgb(167, 139, 250, s),
  slate: (s) => rgb(148, 163, 184, s),
  bright: (s) => rgb(241, 245, 249, s),
  border: (s) => rgb(51, 65, 85, s),
};

const SPARK_CHARS = [' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

function sparkline(values) {
  if (values.length === 0) return '';
  const max = Math.max(1, ...values);
  return values
    .map((v) => {
      if (v <= 0) return SPARK_CHARS[0];
      const idx = Math.min(SPARK_CHARS.length - 1, Math.max(1, Math.round((v / max) * (SPARK_CHARS.length - 1))));
      return SPARK_CHARS[idx];
    })
    .join('');
}

function visibleLen(s) {
  return s.replace(/\x1b\[[0-9;]*m/g, '').length;
}

function clipAnsi(s, maxVisible) {
  if (visibleLen(s) <= maxVisible) return s;
  let vis = 0;
  let i = 0;
  let out = '';
  while (i < s.length && vis < maxVisible - 1) {
    if (s[i] === '\x1b' && s[i + 1] === '[') {
      const m = s.indexOf('m', i);
      if (m !== -1) {
        out += s.slice(i, m + 1);
        i = m + 1;
        continue;
      }
    }
    out += s[i];
    vis++;
    i++;
  }
  return out + (USE_COLOR ? '…\x1b[0m' : '…');
}

function box(title, lines, width = 84) {
  const inner = Math.max(48, width - 2);
  const topTitle = `─ ${title} `;
  const topFill = '─'.repeat(Math.max(1, inner - visibleLen(topTitle)));
  const out = [PALETTE.border('╭') + PALETTE.cyan(bold(topTitle)) + PALETTE.border(`${topFill}╮`)];
  for (const rawLine of lines) {
    const line = clipAnsi(rawLine, inner - 2);
    const pad = ' '.repeat(Math.max(0, inner - 2 - visibleLen(line)));
    out.push(`${PALETTE.border('│')} ${line}${pad} ${PALETTE.border('│')}`);
  }
  out.push(PALETTE.border(`╰${'─'.repeat(inner)}╯`));
  return out.join('\n');
}

function stackedBar(segments, width) {
  const total = segments.reduce((acc, s) => acc + s.count, 0);
  if (total === 0) return PALETTE.slate('░'.repeat(width));
  let used = 0;
  return segments
    .map((seg, i) => {
      const len = i === segments.length - 1
        ? Math.max(0, width - used)
        : Math.round((seg.count / total) * width);
      used += len;
      return len > 0 ? seg.paint('█'.repeat(len)) : '';
    })
    .join('');
}

function renderOverview(telemetry, width) {
  const { events, tokens, compactions, panes } = telemetry;
  const active = events.filter((e) => e.kind === 'active').length;
  const needsYou = events.filter((e) => e.kind === 'needs_you').length;
  const errors = events.filter((e) => e.kind === 'error').length;
  const total = events.length;

  const lines = [];
  lines.push(
    `${bold('Signals')}  ${PALETTE.emerald(`${active} active`)}  ·  ${PALETTE.amber(`${needsYou} needs-you`)}  ·  ${PALETTE.coral(`${errors} errors`)}  ·  ${PALETTE.slate(`${total} total`)}`,
  );
  lines.push(
    stackedBar(
      [
        { count: active, paint: PALETTE.emerald },
        { count: needsYou, paint: PALETTE.amber },
        { count: errors, paint: PALETTE.coral },
      ],
      Math.min(54, width - 8),
    ),
  );
  lines.push('');

  // Hourly timeline across 24h from observer.log
  const hourlyAll = Array(24).fill(0);
  const hourlyWarn = Array(24).fill(0);
  const hourlyErr = Array(24).fill(0);
  for (const ev of events) {
    if (!ev.hour) continue;
    const h = Number(ev.hour);
    if (h >= 0 && h < 24) {
      hourlyAll[h]++;
      if (ev.kind === 'needs_you') hourlyWarn[h]++;
      if (ev.kind === 'error') hourlyErr[h]++;
    }
  }
  lines.push(`${bold('24h Pulse')} ${PALETTE.slate('(00h → 23h UTC)')}`);
  lines.push(`  All events  ${PALETTE.cyan(sparkline(hourlyAll))}  ${dim(`peak ${Math.max(...hourlyAll)}/h`)}`);
  lines.push(`  Needs you   ${PALETTE.amber(sparkline(hourlyWarn))}  ${dim(`peak ${Math.max(...hourlyWarn)}/h`)}`);
  lines.push(`  Errors      ${PALETTE.coral(sparkline(hourlyErr))}  ${dim(`peak ${Math.max(...hourlyErr)}/h`)}`);
  lines.push('');

  // Top panes bar chart
  const byPane = new Map();
  for (const ev of events) {
    const cur = byPane.get(ev.pane) ?? { pane: ev.pane, active: 0, needs_you: 0, error: 0 };
    cur[ev.kind]++;
    byPane.set(ev.pane, cur);
  }
  const topPanes = [...byPane.values()]
    .sort((a, b) => (b.active + b.needs_you + b.error) - (a.active + a.needs_you + a.error))
    .slice(0, 6);
  const maxPane = Math.max(1, ...topPanes.map((p) => p.active + p.needs_you + p.error));

  lines.push(`${bold('Panes by Event Volume')} ${PALETTE.slate(`(${panes.length} live snapshots)`)}`);
  if (topPanes.length === 0) {
    lines.push(dim('  No pane events logged yet.'));
  } else {
    const barW = 24;
    for (const p of topPanes) {
      const n = p.active + p.needs_you + p.error;
      const fill = Math.max(1, Math.round((n / maxPane) * barW));
      const bar = stackedBar(
        [
          { count: p.active, paint: PALETTE.emerald },
          { count: p.needs_you, paint: PALETTE.amber },
          { count: p.error, paint: PALETTE.coral },
        ],
        fill,
      );
      const pad = ' '.repeat(Math.max(0, barW - fill));
      lines.push(
        `  ${PALETTE.bright(p.pane.padEnd(11))} ${bar}${pad} ${String(n).padStart(4)}  ${PALETTE.amber(`${p.needs_you}ny`)} ${PALETTE.coral(`${p.error}err`)}`,
      );
    }
  }

  // Token & cache strip
  if (tokens.length > 0) {
    const recent = tokens.slice(-24);
    const cacheRates = recent.map((t) => Math.round((t.hitRatio ?? 0) * 100));
    const totalOut = tokens.reduce((acc, t) => acc + (t.output ?? 0), 0);
    lines.push('');
    lines.push(
      `${bold('Token Cache Hit')} ${PALETTE.violet(sparkline(cacheRates))}  ${dim(`${tokens.length} turns · ${totalOut.toLocaleString()} out · ${compactions.length} compactions`)}`,
    );
  }

  lines.push('');
  lines.push(dim('Commands: /graph events · /graph panes · /graph tokens · /graph errors · /graph html'));
  return box('OBSERVER EVENT GRAPH', lines, width);
}

function renderEventsHeatmap(telemetry, width) {
  const { events } = telemetry;
  const last = events.slice(-14);
  const lines = [`${bold('Latest Timeline')} ${PALETTE.slate(`(last ${last.length} of ${events.length} events)`)}`, ''];
  for (const ev of last) {
    const dot = ev.kind === 'error'
      ? PALETTE.coral('●')
      : ev.kind === 'needs_you'
        ? PALETTE.amber('◆')
        : PALETTE.emerald('•');
    const time = ev.ts.slice(11, 19);
    const snippet = ev.message.slice(0, Math.max(24, width - 34));
    lines.push(`${dim(time)} ${dot} ${PALETTE.cyan(ev.pane.padEnd(8))} ${snippet}`);
  }
  if (last.length === 0) lines.push(dim('No events recorded in observer.log.'));
  return box('OBSERVER EVENTS TIMELINE', lines, width);
}

function renderPanesDetail(telemetry, width) {
  const { events, panes } = telemetry;
  const latestByPane = new Map();
  for (const ev of events) latestByPane.set(ev.pane, ev);
  const lines = [`${bold('Pane State Matrix')} ${PALETTE.slate(`(${panes.length} snapshots, ${latestByPane.size} observed)`)}`, ''];
  for (const [name, ev] of [...latestByPane.entries()].slice(-10)) {
    const tag = ev.kind === 'error'
      ? PALETTE.coral('[ERR]')
      : ev.kind === 'needs_you'
        ? PALETTE.amber('[YOU]')
        : PALETTE.emerald('[OK ]');
    const msg = ev.message.slice(0, Math.max(20, width - 32));
    lines.push(`${tag} ${PALETTE.bright(name.padEnd(10))} ${dim(ev.ts.slice(11, 16))} ${msg}`);
  }
  if (panes.length > 0) {
    lines.push('');
    lines.push(bold('Saved Pane Buffers:'));
    for (const p of panes.slice(0, 8)) {
      lines.push(`  ${PALETTE.violet(p.label.padEnd(18))} ${dim(`${(p.bytes / 1024).toFixed(1)} KB · ${p.updatedAt.slice(11, 19)}`)}`);
    }
  }
  return box('OBSERVER PANES GRAPH', lines, width);
}

function renderTokensGraph(telemetry, width) {
  const { tokens, compactions } = telemetry;
  const byModel = new Map();
  for (const t of tokens) {
    const m = String(t.model || 'unknown');
    const cur = byModel.get(m) ?? { model: m, turns: 0, input: 0, output: 0 };
    cur.turns++;
    cur.input += Number(t.input || 0);
    cur.output += Number(t.output || 0);
    byModel.set(m, cur);
  }
  const ranked = [...byModel.values()].sort((a, b) => b.turns - a.turns).slice(0, 8);
  const maxTurns = Math.max(1, ...ranked.map((r) => r.turns));
  const lines = [`${bold('Model Turn & Token Distribution')} ${PALETTE.slate(`(${tokens.length} turns, ${compactions.length} compactions)`)}`, ''];
  for (const r of ranked) {
    const barW = Math.max(1, Math.round((r.turns / maxTurns) * 20));
    const label = r.model.length > 26 ? `${r.model.slice(0, 25)}…` : r.model;
    lines.push(
      `  ${PALETTE.cyan(label.padEnd(26))} ${PALETTE.violet('█'.repeat(barW).padEnd(20))} ${String(r.turns).padStart(4)}t  ${dim(`${Math.round(r.output / 1000)}k out`)}`,
    );
  }
  if (ranked.length === 0) lines.push(dim('No token-log.jsonl entries found.'));
  return box('MODEL & TOKEN GRAPH', lines, width);
}

function renderErrorsGraph(telemetry, width) {
  const errors = telemetry.events.filter((e) => e.kind === 'error');
  const counts = new Map();
  for (const e of errors) {
    const k = e.errorCode || 'ERR';
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const maxErr = Math.max(1, ...ranked.map(([, c]) => c));
  const lines = [`${bold('Provider Error Breakdown')} ${PALETTE.coral(`(${errors.length} total)`)}`, ''];
  for (const [code, count] of ranked) {
    const w = Math.max(1, Math.round((count / maxErr) * 26));
    lines.push(`  ${PALETTE.coral(`HTTP ${code}`.padEnd(10))} ${PALETTE.coral('█'.repeat(w).padEnd(26))} ${count}`);
  }
  if (errors.length > 0) {
    const latest = errors[errors.length - 1];
    lines.push('');
    lines.push(`${dim('Latest:')} ${latest.ts} ${latest.pane} — ${latest.message.slice(0, Math.max(20, width - 30))}`);
  } else {
    lines.push(PALETTE.emerald('No Observer errors recorded.'));
  }
  return box('OBSERVER ERROR GRAPH', lines, width);
}

/** Generate a standalone dark-mode SVG/HTML graph dashboard and return its path. */
export function writeHtmlGraph(telemetry, outPath = '/tmp/observer-events-graph.html') {
  const { events, tokens } = telemetry;
  const active = events.filter((e) => e.kind === 'active').length;
  const needsYou = events.filter((e) => e.kind === 'needs_you').length;
  const errors = events.filter((e) => e.kind === 'error').length;

  const hourly = Array(24).fill(0);
  for (const ev of events) {
    const h = Number(ev.hour);
    if (ev.hour !== null && h >= 0 && h < 24) hourly[h]++;
  }
  const maxH = Math.max(1, ...hourly);
  const barsSvg = hourly
    .map((v, i) => {
      const h = Math.round((v / maxH) * 120);
      const x = 16 + i * 26;
      const y = 140 - h;
      return `<rect x="${x}" y="${y}" width="18" height="${Math.max(2, h)}" rx="3" fill="#00e5ff" opacity="${v > 0 ? 0.9 : 0.2}"/><text x="${x + 9}" y="156" fill="#94a3b8" font-size="10" text-anchor="middle">${String(i).padStart(2, '0')}</text>`;
    })
    .join('');

  const recentRows = events
    .slice(-25)
    .reverse()
    .map((e) => {
      const color = e.kind === 'error' ? '#f87171' : e.kind === 'needs_you' ? '#fbbf24' : '#34d399';
      const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return `<tr><td class="mono">${esc(e.ts)}</td><td>${esc(e.pane)}</td><td style="color:${color}">${esc(e.kind)}</td><td>${esc(e.message)}</td></tr>`;
    })
    .join('');

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Observer Event Graph</title>
<style>
body{margin:0;padding:28px;background:#070b12;color:#e2e8f0;font:14px/1.5 system-ui,sans-serif}
.wrap{max-width:980px;margin:0 auto}
.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:16px 0}
.card{background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:14px}
.num{font-size:26px;font-weight:700}.mono{font-family:monospace;color:#94a3b8;white-space:nowrap}
table{width:100%;border-collapse:collapse;background:#0f172a;border:1px solid #1e293b;border-radius:10px;overflow:hidden}
th,td{padding:8px 10px;border-bottom:1px solid #1e293b;text-align:left;font-size:12.5px}
</style></head><body><div class="wrap">
<h1>Observer Event Telemetry</h1>
<div class="cards">
<div class="card"><div>Total Events</div><div class="num" style="color:#00e5ff">${events.length}</div></div>
<div class="card"><div>Active</div><div class="num" style="color:#34d399">${active}</div></div>
<div class="card"><div>Needs You</div><div class="num" style="color:#fbbf24">${needsYou}</div></div>
<div class="card"><div>Errors / Turns</div><div class="num" style="color:#f87171">${errors} / ${tokens.length}</div></div>
</div>
<div class="card"><h3>24h Hourly Pulse</h3><svg viewBox="0 0 660 170" width="100%" height="170">${barsSvg}</svg></div>
<h3>Recent Events</h3><table><thead><tr><th>Time</th><th>Pane</th><th>Signal</th><th>Summary</th></tr></thead><tbody>${recentRows}</tbody></table>
</div></body></html>`;
  fs.writeFileSync(outPath, html, 'utf8');
  return outPath;
}

/** Dispatch `/graph [subcommand]` to render terminal graphics or export HTML. */
export function renderGraph(arg, telemetry, termWidth = process.stdout.columns || 88) {
  const sub = String(arg || '').trim().toLowerCase();
  const w = Math.max(68, Math.min(104, termWidth - 2));
  if (sub === 'events' || sub === 'timeline') return renderEventsHeatmap(telemetry, w);
  if (sub === 'panes' || sub === 'agents') return renderPanesDetail(telemetry, w);
  if (sub === 'tokens' || sub === 'models') return renderTokensGraph(telemetry, w);
  if (sub === 'errors' || sub === 'err') return renderErrorsGraph(telemetry, w);
  if (sub.startsWith('html') || sub.startsWith('web')) {
    const rest = sub.replace(/^(html|web)\s*/, '').trim();
    const file = writeHtmlGraph(telemetry, rest || '/tmp/observer-events-graph.html');
    return `${renderOverview(telemetry, w)}\n\n${PALETTE.emerald('✓')} Wrote interactive HTML graph: ${PALETTE.cyan(`file://${file}`)}`;
  }
  return renderOverview(telemetry, w);
}
