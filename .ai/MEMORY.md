# Project Memory & Architectural Decision Log (`.ai/MEMORY.md`)

> **Committed Team Memory vs. Local Scratch Memory**
>
> - **This file (`.ai/MEMORY.md`)** is committed to Git. Record only durable architectural decisions (ADRs), verified external CLI behaviors, and repo-wide invariants here.
> - **Personal / session notes** belong in `.orchestrator/memory.local.md`, which is gitignored and never committed.

---

## Architectural Decision Records (ADRs)

### ADR-001: Official CLI Delegation Over Direct API Keys

- **Decision**: Orchestrate models by spawning the user's locally installed official CLIs (`claude`, `codex`, `agy`) instead of calling vendor HTTP APIs directly.
- **Why**: The core user problem is stretching existing $20/month Pro subscriptions (`Claude Pro`, `ChatGPT Plus/Pro Codex`, `Google AI Pro Antigravity`) whose 5-hour limits are tied to official CLI sessions, not pay-as-you-go API billing. Delegating to official CLIs preserves native auth, ToS compliance, zero credential handling, and completely separate rate-limit buckets.

### ADR-002: Stdin Prompt Delivery & `cross-spawn`

- **Decision**: Pipe all task prompts, revision instructions, and multi-KB Markdown plans over `stdin` using `cross-spawn`.
- **Why**: On Windows, `codex` is distributed as an npm `.cmd`/`.ps1` shim and `cmd.exe` imposes an 8,191-character command-line limit plus fragile quote escaping. Stdin delivery works reliably across Windows, macOS, and Linux regardless of plan length.

### ADR-003: Pure Adapter Contracts (`buildCommand` + `parseEventLine`)

- **Decision**: Separate CLI flag construction and NDJSON line parsing into pure functions on every `ProviderAdapter`.
- **Why**: Enables fast, deterministic Vitest coverage in CI (Ubuntu/macOS/Windows) where real logged-in Pro subscriptions are not present.

### ADR-004: Hybrid Model Discovery

- **Decision**: Dynamically discover models where the official CLI supports it (`agy models`) and merge with a curated built-in catalog + user-editable custom models in `~/.orchestrator-agent/config.json`.
- **Why**: `agy` exposes `agy models` and `agy usage`; `claude` and `codex` do not currently provide machine-readable model-listing subcommands.

### ADR-005: Ink TUI Decoupled from Engine

- **Decision**: Keep all orchestration state transitions inside `src/orchestrator/engine.ts` as an EventEmitter state machine consumed by both `src/tui/` (Ink) and `src/cli.ts` (`orch run`).
- **Why**: Guarantees identical behavior between interactive TUI sessions and scriptable headless runs, and makes the full orchestration lifecycle testable without a TTY.

---

## Verified External CLI Compatibility Notes

| CLI      | Tested Version | Headless JSON Streaming                                               | Effort Flag                                      | Read-Only / Plan Mode    | Edit Mode                             | Resume Flag                        |
| :------- | :------------- | :-------------------------------------------------------------------- | :----------------------------------------------- | :----------------------- | :------------------------------------ | :--------------------------------- |
| `claude` | `2.1.357`      | `-p --output-format stream-json --verbose --include-partial-messages` | `--effort <low\|medium\|high\|xhigh\|max>`       | `--permission-mode plan` | `--permission-mode acceptEdits`       | `--resume <sessionId>`             |
| `codex`  | `0.180.0`      | `exec --json -C <cwd> -o <outFile> -`                                 | `--effort <low\|medium\|high\|xhigh>`            | `-s read-only`           | `-s workspace-write --approve-for-me` | `exec resume <sessionId> --json -` |
| `agy`    | `1.6.3`        | `-p --output-format stream-json`                                      | `--effort <none\|low\|medium\|high\|xhigh\|max>` | `--mode plan`            | `--mode accept-edits`                 | `--resume <conversationId>`        |

### Known Platform Quirks

- **Windows `codex`**: Installed as `codex.cmd` / `codex.ps1`; `cross-spawn` resolves `.cmd` automatically without invoking an unsafe shell string.
- **Codex stderr warnings**: Codex may print non-fatal `WARNING:` lines to `stderr` (e.g., arg0 temp dir notices); never treat `stderr` warnings as fatal if exit code is `0` and JSONL events succeeded.
- **Claude `--output-format stream-json` with `-p`**: Requires `--verbose` alongside `--output-format stream-json` in Claude Code CLI.
- **Antigravity `agy models` & `agy usage` TSV output**: Both subcommands emit tab-separated (`\t`) columns (e.g., `gemini-4-neon-high\tGemini Neon (High)` and `Gemini Models\tWeekly Limit Remaining\t96%\t...`). Always split on `\t+` first before space heuristics, and avoid matching substring `mini` against `gemini` when classifying model tiers.
