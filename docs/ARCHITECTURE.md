# Architecture Guide

## Design Philosophy

`orchestrator-agent` is a **local-first, multi-provider CLI orchestrator** built in TypeScript and React/Ink. It coordinates separate Pro AI CLI subscriptions (`claude`, `codex`, `agy`) without acting as a proxy server or handling credentials.

## Layered Architecture

```mermaid
flowchart TD
    CLI["src/cli.ts (Commander CLI & Subcommands)"]
    TUI["src/tui/ (Ink Components & Pickers)"]
    Engine["src/orchestrator/ (State Machine, Prompts, Quota Tracker)"]
    Providers["src/providers/ (Claude, Codex, Agy Adapters + Process Runner)"]
    Storage["src/storage/ (Global Config + .orchestrator Plans & Sessions)"]
    Types["src/types.ts (Domain Types)"]

    CLI --> TUI
    CLI --> Engine
    TUI --> Engine
    Engine --> Providers
    Engine --> Storage
    Providers --> Types
    Storage --> Types
    Engine --> Types
```

### Module Responsibilities

1. **`src/types.ts`**
   Shared TypeScript types (`ProviderId`, `EffortLevel`, `AgentRole`, `ExecutionMode`, `SlotConfig`, `ModelDescriptor`, `ProviderStatus`, `NormalizedEvent`, `OrchestrationSnapshot`).

2. **`src/storage/`**
   - `config.ts`: Zod-validated global preferences at `~/.orchestrator-agent/config.json` plus smart first-run defaults based on which providers are actually installed and authenticated.
   - `sessions.ts`: Project-local `.orchestrator/` storage for saved Markdown plans (`.orchestrator/plans/<ts>-<slug>.md`) and linked multi-provider sessions (`.orchestrator/sessions/<id>.json`).

3. **`src/providers/`**
   - `types.ts`: `ProviderAdapter` interface.
   - `process.ts`: Cross-platform subprocess runner (`cross-spawn`), binary detection (`where`/`which`), stdin prompt piping, NDJSON streaming reader, and Windows/POSIX process-tree abort cleanup.
   - `rateLimit.ts`: Unified 5h quota & HTTP 429 error detection and reset-time extraction.
   - `catalog.ts`: Built-in curated Pro model catalog + effort matrices.
   - `claude.ts`, `codex.ts`, `antigravity.ts`: Official CLI adapters with pure `buildCommand()` and `parseEventLine()` methods.
   - `registry.ts`: Parallel detection, merged model listing, and adapter lookup.

4. **`src/orchestrator/`**
   - `prompts.ts`: Provider-agnostic structured handoff prompt templates (Planner, Revision, Implementer, Reviewer).
   - `quota.ts`: In-memory per-provider session telemetry, cooldown tracking, and same-provider quota overlap warning.
   - `engine.ts`: Typed EventEmitter state machine (`idle -> planning -> awaiting_approval -> implementing -> reviewing -> completed | needs_attention | rate_limited | failed | cancelled`).
   - `git.ts`: Git context plus working-tree snapshots taken through a temporary index, so reviews see every change since approval.

5. **`src/tui/`**
   - `App.tsx`: layout, row budget, overlays and slash commands.
   - `components/`: header with quota bars and progress, feed, prompt with command and file completion, ApprovalGate, DiffView, menus and panels.
   - Pure and unit-tested: `text.ts` (wrapping, sanitizing), `markdown.ts`, `diff.ts`, `completion.ts`, `pipeline.ts` (progress stages).
   - `theme.ts`: colors by purpose. Regular text always uses the terminal's own foreground color.

6. **`src/cli.ts`**
   - Parses CLI options via `commander`: default interactive TUI (`orch`) plus headless commands (`orch setup`, `orch doctor`, `orch models`, `orch run`, `orch config`).

## Error Handling & Resilience

- **Graceful Degradation**: Works cleanly whether the user has 1, 2, or all 3 CLIs installed. Disconnected providers show clear login commands (`claude auth login`, `codex login`, `agy login`).
- **Mid-Run Rate-Limit Recovery**: If a provider hits its 5-hour quota mid-planning or mid-implementation, the engine transitions to `rate_limited`, preserves the saved plan artifact on disk, records the provider's cooldown, and lets the user swap slots and resume immediately.
- **Clean Cancellation**: Pressing `Ctrl+C` or `Esc` during a turn triggers an `AbortController` that kills the child process tree cleanly and returns to `idle`.
