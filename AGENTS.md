# AGENTS.md — AI Coding Agent Instructions

Welcome to **`orchestrator-agent`**. This file is the universal entry point for all AI coding agents (Claude Code, OpenAI Codex, Google Antigravity, Cursor, and others) contributing to this repository.

## Project Summary

`orchestrator-agent` (`orch`) is a public, cross-platform TypeScript + React/Ink CLI/TUI that orchestrates separate Pro AI CLI subscriptions (`claude`, `codex`, `agy`) into a **Plan -> Review/Approve -> Implement -> Optional Verify** workflow so each provider's 5-hour quota stays isolated.

## Required Reading Before Editing

1. **[.ai/RULES.md](.ai/RULES.md)** — Mandatory engineering, security, cross-platform, and git guardrails.
2. **[.ai/MEMORY.md](.ai/MEMORY.md)** — Committed Architectural Decision Records (ADRs) and verified CLI flag quirks.
3. **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — Module boundaries and layer dependency rules.

## Repository Commands

```bash
npm run dev           # Launch interactive TUI from TypeScript source
npm run build         # Bundle ESM CLI to dist/cli.js via tsup
npm run typecheck     # Strict TypeScript check
npm run lint          # ESLint flat config check
npm run format:check  # Prettier formatting check
npm test              # Vitest unit & integration test suite
npm run check         # Full CI gate (MUST pass before finishing any task)
```

## Architecture Boundaries (Quick Map)

```text
src/cli.ts            -> CLI arg parsing & command dispatch (commander)
src/tui/              -> Ink React UI components (NEVER spawns CLIs directly)
src/orchestrator/     -> State machine engine, handoff prompts, quota telemetry
src/providers/        -> Official CLI adapters (claude, codex, agy) & pure parsers
src/storage/          -> Global config (~/.orchestrator-agent) & local .orchestrator/
src/types.ts          -> Shared domain types
```

## Non-Negotiable Rules (Summary)

- **Never** read or touch user credentials/tokens (`~/.claude`, `~/.codex`, `~/.gemini`).
- **Never** commit `.orchestrator/`, `dist/`, `.env*`, or local scratch files (`.orchestrator/memory.local.md`).
- **Always** keep `buildCommand()` and `parseEventLine()` pure & unit-tested in `src/providers/`.
- **Always** pass prompts via `stdin` using `src/providers/process.ts` (`cross-spawn`).
- **Always** run `npm run check` before concluding your work.
