# Contributing to `orchestrator-agent`

Thank you for helping build `orchestrator-agent`! We welcome bug reports, new provider adapters, TUI enhancements, documentation improvements, and workflow recipes.

## Local Development Setup

- **Node.js**: `>= 20.0.0`
- **Package Manager**: `npm`

```bash
git clone https://github.com/MuneebBeeNam/Orchestrator-agent.git
cd Orchestrator-agent
npm install
npm run check
```

### Useful Scripts

| Script              | Purpose                                                            |
| :------------------ | :----------------------------------------------------------------- |
| `npm run dev`       | Run `src/cli.ts` directly with `tsx`                               |
| `npm run build`     | Bundle ESM CLI to `dist/cli.js` via `tsup`                         |
| `npm run typecheck` | Run strict TypeScript checks (`tsc --noEmit`)                      |
| `npm run lint`      | Run ESLint across `src/` and `tests/`                              |
| `npm run format`    | Format files with Prettier                                         |
| `npm test`          | Run Vitest unit and integration test suites                        |
| `npm run check`     | Full CI gate: `format:check`, `lint`, `typecheck`, `test`, `build` |

## Branching & Commit Rules

Please read [docs/BRANCHING_AND_RELEASES.md](docs/BRANCHING_AND_RELEASES.md). In short:

1. Branch from `master` using `feat/<slug>`, `fix/<slug>`, `docs/<slug>`, `refactor/<slug>`, or `chore/<slug>`.
2. Use **Conventional Commits** (`feat(providers): add gemini cli adapter`, `fix(tui): handle resize`).
3. Keep `npm run check` green before opening a pull request.

## Engineering Guardrails

1. **Zero Credential Harvesting**: Never read, inspect, log, or cache provider tokens or local auth directories (`~/.claude`, `~/.codex`, `~/.gemini`). Always delegate to official CLIs.
2. **Pure Adapter Functions**: Keep `buildCommand()` and `parseEventLine()` pure inside `src/providers/` with comprehensive Vitest fixtures.
3. **Cross-Platform Safety**: Every feature must work identically on Windows, macOS, and Linux. Always deliver prompts over `stdin` and spawn child processes through `src/providers/process.ts` (`cross-spawn`).
4. **Never Commit Local Runtime State**: `.orchestrator/` plans, session files, and `.orchestrator/memory.local.md` must remain untracked.

## Using AI Coding Agents on This Repo

If you contribute with Claude Code, Codex, Antigravity, or another AI coding agent, please ensure it reads `AGENTS.md`, `.ai/RULES.md`, and `.ai/MEMORY.md` before making changes.
