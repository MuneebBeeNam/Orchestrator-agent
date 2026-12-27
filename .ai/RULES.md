# AI Agent Engineering & Governance Rules

Every AI agent and human contributor working in `orchestrator-agent` MUST follow these rules.

---

## 1. Security & Trust Boundaries

1. **Zero Credential Access**: Never read, parse, copy, log, or cache provider authentication files, OAuth tokens, cookies, or keychains (`~/.claude*`, `~/.codex*`, `~/.gemini*`). Authentication is delegated exclusively to the official `claude`, `codex`, and `agy` CLI binaries.
2. **No Shell String Interpolation**: Always spawn child processes through `src/providers/process.ts` using `cross-spawn` with explicit `args: string[]`. Never build shell command strings with interpolated user input.
3. **Read-Only Planner Enforcement**: Planner and Reviewer roles MUST always map to each CLI's read-only / plan mode (`--permission-mode plan` for Claude, `-s read-only` for Codex, `--mode plan` for Antigravity), including on resumed sessions.
4. **Sandbox by Default**: Flags that disable a provider's sandbox or approval checks may only be used under the `full-access` policy, which the user must choose explicitly.
5. **No Secret Leakage in Tests or Logs**: Never commit real tokens, real user home paths, or private session transcripts in test fixtures.

---

## 2. Architecture & Layer Isolation

Dependency arrows MUST flow strictly downward:

```text
src/cli.ts -> src/tui/ -> src/orchestrator/ -> src/providers/ & src/storage/ -> src/types.ts
```

- `src/tui/` MUST NOT import `cross-spawn`, `node:child_process`, or spawn provider CLIs directly. All execution flows through `OrchestrationEngine`.
- `src/providers/` MUST NOT import `ink`, `react`, or `src/orchestrator/`.
- Every provider adapter MUST expose two pure, side-effect-free methods:
  - `buildCommand(req)` — constructs `{ command, args, stdin, outputFile }`
  - `parseEventLine(line, state)` — parses one raw stdout line into `NormalizedEvent[]`
    Both MUST have Vitest unit test coverage.

---

## 3. Cross-Platform Parity (Windows, macOS, Linux)

1. **Stdin Prompt Delivery**: Always pipe prompts and plans over `stdin` rather than positional CLI arguments to avoid Windows' 8,191-character command-line limit and quoting bugs.
2. **Line Endings**: Keep LF (`\n`) in all source, test, config, and Markdown files (`.gitattributes` enforces this). When parsing CLI output, always strip `\r` (`line.replace(/\r$/, '')`).
3. **Path Handling**: Always use `node:path` (`path.join`, `path.resolve`), never hardcoded `/` or `\` separators in filesystem code.
4. **Process Tree Cleanup**: Cancellation (`AbortSignal`) must cleanly terminate child process trees on both Windows (`taskkill /T /F`) and POSIX (`SIGTERM` -> `SIGKILL`).

---

## 4. What Belongs in Git vs. Local-Only

- **Commit**: `src/**`, `tests/**`, `docs/**`, `.github/**`, `AGENTS.md`, `CLAUDE.md`, `.ai/RULES.md`, `.ai/MEMORY.md`, tooling configs, community docs.
- **NEVER Commit** (must remain in `.gitignore`):
  - `.orchestrator/` (plans, session files, `.orchestrator/memory.local.md`, runtime logs)
  - `dist/`, `coverage/`, `node_modules/`
  - `.env*`, `*.key`, `*.pem`
  - Personal editor overrides (`.vscode/settings.json`, `.idea/`)

---

## 5. Branching, Commits & Verification

1. Never push directly to `master`. Create a descriptive topic branch (`feat/<slug>`, `fix/<slug>`, `docs/<slug>`, `refactor/<slug>`, `chore/<slug>`).
2. Follow **Conventional Commits** (`feat(providers): ...`, `fix(engine): ...`, `test(storage): ...`, `docs: ...`).
3. Run `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`) before opening a PR or marking a task complete.
4. Update `.ai/MEMORY.md` whenever you introduce a new architectural invariant, discover a CLI version quirk, or change a cross-module contract.
