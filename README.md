# observer-harness

Minimal Node.js terminal harness to talk directly with **Observer** (the supervisory runtime for AI agents) and visualize live workspace telemetry via `/graph`.

## How It Works

```mermaid
flowchart LR
    CLI[observer CLI] --> Chat[src/chat.mjs]
    CLI --> Events[src/events.mjs]
    Events --> Graph[src/graph.mjs]
    CLI --> Config[src/config.mjs]
    Chat --> Observer[Observer Runtime / Model Preset]
```

- `bin/observer.mjs` — interactive readline REPL with rainbow activity spinner and slash commands (`/graph`, target switching).
- `src/config.mjs` — loads Observer configuration and provider/target presets (`PRESETS`, `switchObserverTarget`).
- `src/events.mjs` — collects workspace telemetry (`collectTelemetry`).
- `src/graph.mjs` — renders ANSI-colored terminal graphs of workspace events (`renderGraph`).
- `src/chat.mjs` — sends prompts to the configured Observer backend (`askObserver`).

## Quick Start

```bash
git clone https://github.com/DusanCar-sudo/observer-harness.git
cd observer-harness
node ./bin/observer.mjs
```

Or link globally:
```bash
npm link
observer
```

## Tests

```bash
npm test
```
