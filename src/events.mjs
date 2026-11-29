import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { defaultPaths } from './config.mjs';

/**
 * Parse ~/.local/state/aura-apis/observer.log entries.
 * Lines have 4 tab-separated columns: timestamp, pane, status, message.
 */
export function parseObserverLog(text) {
  const events = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 4) continue;
    const ts = parts[0].trim();
    const pane = parts[1].trim();
    const status = parts[2].trim();
    const message = parts.slice(3).join('\t').trim();
    const lower = message.toLowerCase();
    const kind = lower.startsWith('observer error:')
      ? 'error'
      : lower.includes('needs you:')
        ? 'needs_you'
        : 'active';
    const hour = /^\d{4}-\d{2}-\d{2}\s+(\d{2}):/.exec(ts)?.[1] ?? null;
    const errorCode = kind === 'error'
      ? (/http\s+(\d{3})/i.exec(message)?.[1] ?? 'ERR')
      : null;
    events.push({ ts, pane, status, message, kind, hour, errorCode });
  }
  return events;
}

export function parseJsonl(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch {
      // Ignore partial or corrupted trailing lines.
    }
  }
  return rows;
}

function tailText(text, maxChars) {
  if (text.length <= maxChars) return text;
  return text.slice(text.length - maxChars);
}

/** Read saved AURA APIS pane snapshots from ~/.config/aura-apis/panes/. */
export function loadSavedPanes(panesDir) {
  const out = [];
  try {
    if (!fs.existsSync(panesDir)) return out;
    const files = fs.readdirSync(panesDir).filter((f) => f.endsWith('.txt')).sort();
    for (const file of files) {
      const full = path.join(panesDir, file);
      const stat = fs.statSync(full);
      const raw = fs.readFileSync(full, 'utf8');
      const m = /^tab-(\d+)-pane-(\d+)\.txt$/.exec(file);
      out.push({
        file,
        tabIndex: m ? Number(m[1]) : null,
        paneId: m ? Number(m[2]) : null,
        label: m ? `Tab ${m[1]} · Pane ${m[2]}` : file,
        updatedAt: stat.mtime.toISOString(),
        tail: tailText(raw, 4000),
        bytes: stat.size,
      });
    }
  } catch {
    return out;
  }
  return out;
}

/** Query live `apis tile list` when running inside an AURA APIS workspace. */
export function loadLiveTiles(apisBin) {
  if (!apisBin || !fs.existsSync(apisBin)) return [];
  try {
    const out = execFileSync(apisBin, ['tile', 'list'], {
      timeout: 800,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : (parsed?.tiles ?? []);
  } catch {
    return [];
  }
}

/** Gather all Observer events, token telemetry, compactions, and pane snapshots. */
export function collectTelemetry(paths = defaultPaths()) {
  let events = [];
  try {
    if (fs.existsSync(paths.observerLog)) {
      events = parseObserverLog(fs.readFileSync(paths.observerLog, 'utf8'));
    }
  } catch {
    events = [];
  }

  let tokens = [];
  try {
    if (fs.existsSync(paths.tokenLog)) {
      tokens = parseJsonl(fs.readFileSync(paths.tokenLog, 'utf8'));
    }
  } catch {
    tokens = [];
  }

  let compactions = [];
  try {
    if (fs.existsSync(paths.contextMetrics)) {
      compactions = parseJsonl(fs.readFileSync(paths.contextMetrics, 'utf8'));
    }
  } catch {
    compactions = [];
  }

  const panes = loadSavedPanes(paths.panesDir);
  const liveTiles = loadLiveTiles(paths.apisBin);
  return { events, tokens, compactions, panes, liveTiles };
}

/** Build a compact, grounded context block for direct Q&A with Observer. */
export function buildObserverContext(telemetry) {
  const { events, tokens, compactions, panes, liveTiles } = telemetry;
  const recentEvents = events.slice(-40);
  const needsYou = events.filter((e) => e.kind === 'needs_you').slice(-8);
  const errors = events.filter((e) => e.kind === 'error').slice(-8);

  const lines = [
    `Observer telemetry summary:`,
    `- Total logged observations: ${events.length} (needs_you=${events.filter((e) => e.kind === 'needs_you').length}, errors=${events.filter((e) => e.kind === 'error').length})`,
    `- Token turns logged: ${tokens.length}, context compactions: ${compactions.length}`,
  ];

  if (liveTiles.length > 0) {
    lines.push(`- Live AURA APIS tiles: ${JSON.stringify(liveTiles.slice(0, 12))}`);
  }

  if (recentEvents.length > 0) {
    lines.push('\nRecent observer.log events (newest last):');
    for (const ev of recentEvents.slice(-20)) {
      lines.push(`  [${ev.ts}] ${ev.pane} (${ev.kind}): ${ev.message.slice(0, 220)}`);
    }
  }

  if (needsYou.length > 0) {
    lines.push('\nLatest "Needs you" alerts:');
    for (const ev of needsYou.slice(-5)) {
      lines.push(`  [${ev.ts}] ${ev.pane}: ${ev.message.slice(0, 200)}`);
    }
  }

  if (errors.length > 0) {
    lines.push('\nLatest Observer errors:');
    for (const ev of errors.slice(-5)) {
      lines.push(`  [${ev.ts}] ${ev.pane}: ${ev.message.slice(0, 200)}`);
    }
  }

  if (panes.length > 0) {
    lines.push('\nSaved pane snapshots (tails):');
    for (const p of panes.slice(0, 6)) {
      const cleanTail = p.tail.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').trim();
      lines.push(`  --- ${p.label} (${p.updatedAt}) ---\n${tailText(cleanTail, 1500)}`);
    }
  }

  return lines.join('\n');
}
