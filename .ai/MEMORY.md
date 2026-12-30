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

### ADR-004: Hybrid Model Discovery & Official Zero-Token Quota Telemetry

- **Decision**: Dynamically discover models where the official CLI supports it (`agy models`, `codex debug models`) and merge with a curated built-in catalog + user-editable custom models in `~/.orchestrator-agent/config.json`; query live 5-hour and weekly quota telemetry via official zero-token CLI subcommands (`agy usage --json`, `codex app-server --stdio` `account/rateLimits/read`, and `claude -p --output-format json --permission-mode plan` `/usage` + stream `rate_limit_event`) without touching provider credential files.
- **Why**: Keeps model catalogs accurate per subscription while surfacing remaining 5h headroom and reset timers directly in the TUI header and `/usage` without consuming API tokens.

### ADR-005: Ink TUI Decoupled from Engine

- **Decision**: Keep all orchestration state transitions inside `src/orchestrator/engine.ts` as an EventEmitter state machine consumed by both `src/tui/` (Ink) and `src/cli.ts` (`orch run`).
- **Why**: Guarantees identical behavior between interactive TUI sessions and scriptable headless runs, and makes the full orchestration lifecycle testable without a TTY.

### ADR-006: Flicker-Free Ink `<Static>` + Viewport Budgeting

- **Decision**: Render completed feed entries once via Ink `<Static key={feedEpoch}>`, keep only the compact header + active streaming card + active overlay + prompt input inside the live dynamic tree, window `ModelPicker` to `terminalRows`, and coalesce high-frequency streaming deltas (~45ms).
- **Why**: In Ink 5 (`ink.js`), whenever dynamic `outputHeight >= stdout.rows`, Ink abandons in-place `log-update` diffing and writes `ansiEscapes.clearTerminal` on every single React update—causing full-screen flicker on every typed character. Keeping the dynamic tree strictly shorter than `stdout.rows` eliminates keystroke flicker and preserves native terminal scrollback.

### ADR-007: Zero-Token Smart Routing, Auto Effort & Multi-Provider `/compact`

- **Decision**: Use a pure, deterministic classifier (`src/orchestrator/router.ts`) to route simple read-only questions (`answer`) and simple operational/git tasks (`direct`) in 1 turn while routing multi-step coding work (`orchestrate`) through Plan -> Approve -> Implement, and resolve `effort: 'auto'` to a concrete `EffortLevel` clamped to each model's `supportedEfforts` before calling provider adapters. `/compact` synthesizes a handoff summary (or deterministic local fallback with `--fast`), clears linked native `providerSessions` (`--resume` IDs) to free context windows, and injects the compact summary once per fresh provider turn.
- **Why**: Prevents burning 2× quota on trivial questions/git pushes, adapts reasoning effort automatically while preserving manual overrides, and keeps provider adapters strictly concrete (ADR-003).

### ADR-008: Sandboxed Implementer & Role-Scoped Sessions

- **Decision**: `implementerPermissionPolicy` is `sandboxed` (default), `edits-only` or `full-access`. Native sessions are keyed `<provider>:<planner|implementer>`, and sandbox flags are passed on every turn, including resumed ones.
- **Why**: Directly routed tasks skip the approval gate, so the default must not disable provider safety checks. Codex stores the sandbox in the session: sharing one between roles either gave the Planner write access or left the Implementer read-only.

### ADR-009: Review Verdicts Decide the Outcome

- **Decision**: The review must state `APPROVED` or `CHANGES REQUIRED`. Findings trigger at most two fix-and-review rounds; anything not approved ends as `needs_attention`. Reviews diff against a tree snapshot taken at approval (`git add -A` + `write-tree` on a temporary index).
- **Why**: Plain `git diff` misses new, staged and committed files and mixes in the user's earlier changes, and rejected work was recorded as completed.

### ADR-010: Pre-Wrapped Rows & Row Budget

- **Decision**: Markdown, plans and diffs are converted to styled rows that already fit the width (`src/tui/text.ts`, `markdown.ts`, `diff.ts`). `App.tsx` splits the terminal height into a budget that every panel must respect; `tests/tui/app.test.ts` checks it at several sizes.
- **Why**: ADR-006 needs exact heights. Letting Ink wrap long lines made them unknowable. Provider output is also sanitized there, so escape sequences cannot reach the terminal.

### ADR-011: Run Usage Is Measured per Turn

- **Decision**: The engine reads a provider's limits at the start and end of every task turn (`readQuota`), adds up the differences (`src/orchestrator/runUsage.ts`), and reports them after the run without delaying its result. These readings also refresh the usage bars; the TUI does not ask again after a turn. Headless runs must await `whenUsageReported()` before they exit.
- **Why**: Comparing only the start and end of a run would count other sessions used while a plan waits for approval. Limits are per account, so other sessions during a turn are still included and the result is approximate.

### ADR-012: Answer Only When Every Sentence Asks for Information

- **Decision**: The router splits a prompt into sentences and picks `answer` only if each one is a question. Clear question openings ("how do I", "is the") outweigh words like "run" or "build", unless a second clause asks for work ("and fix it").
- **Why**: A question sent to the Planner costs minutes and quota, but a request answered with words does nothing. Unclear prompts therefore stay planned.

---

## Verified External CLI Compatibility Notes

| CLI      | Tested Version | Headless JSON Streaming                                               | Effort Flag                                      | Read-Only / Plan Mode    | Edit Mode                       | Resume Flag                                        |
| :------- | :------------- | :-------------------------------------------------------------------- | :----------------------------------------------- | :----------------------- | :------------------------------ | :------------------------------------------------- |
| `claude` | `2.1.357`      | `-p --output-format stream-json --verbose --include-partial-messages` | `--effort <low\|medium\|high\|xhigh\|max>`       | `--permission-mode plan` | `--permission-mode acceptEdits` | `--resume <sessionId>`                             |
| `codex`  | `0.180.0`      | `exec --json -C <cwd> -o <outFile> -`                                 | `--effort <low\|medium\|high\|xhigh>`            | `-s read-only`           | `--approve-for-me`              | `exec <sandbox flags> resume <sessionId> --json -` |
| `agy`    | `1.6.3`        | `--input-format stream-json --output-format stream-json -p=`          | `--effort <none\|low\|medium\|high\|xhigh\|max>` | `--mode plan`            | `--mode accept-edits`           | `--resume <conversationId>`                        |

### Known Platform Quirks

- **Windows `codex`**: Installed as `codex.cmd` / `codex.ps1`; `cross-spawn` resolves `.cmd` automatically without invoking an unsafe shell string.
- **Codex stderr warnings**: Codex may print non-fatal `WARNING:` lines to `stderr` (e.g., arg0 temp dir notices); never treat `stderr` warnings as fatal if exit code is `0` and JSONL events succeeded.
- **Claude `--output-format stream-json` with `-p`**: Requires `--verbose` alongside `--output-format stream-json` in Claude Code CLI.
- **Antigravity `agy` `-p` flag & stream-json wire format**: In `agy` v1.6.3, `-p` / `--print` expects a string argument—passing `-p --output-format stream-json` causes `-p` to consume `"--output-format"` as the prompt! Always pass `--input-format stream-json --output-format stream-json ... -p=` and send `{"event":"user","message":{"role":"user","content":"..."}}` on `stdin`. Output NDJSON lines use `"event": "init" | "step_update" | "result"`.
- **Antigravity effort-suffixed model IDs & headless permissions**: Most `agy` models encode effort in their ID (`gemini-4-hydrogen-high`, `claude-opus-5-5-medium`); passing a conflicting `--effort` flag makes `agy` error with `conflicts with --effort=...`. Always omit `--effort` when the model ID ends in `-(none|low|medium|high|xhigh|max)`. In non-interactive `-p=` mode, `--mode accept-edits` auto-denies non-sandboxed shell/git commands (including `git add` on Windows due to `.git/index.lock`) and returns a non-`SUCCESS` `result.status` (e.g. `CANCELLED`); `--mode auto --sandbox` (checked on `agy` 1.6.4, Windows) allows edits and shell commands but still blocks writes to `.git`. The `full-access` policy uses `--mode auto --dangerously-skip-permissions`, while Planner/Reviewer strictly stay `--mode plan`.
- **Codex sandbox flags (checked on `codex` 0.180.0, Windows)**: `-s` and `--approve-for-me` cannot be combined; `--approve-for-me` already implies workspace-write. `exec resume` has no sandbox option, but flags placed before `resume` are honored and then stick to the session. Both workspace-write variants block writes to `.git`.
- **Dim next to bold in Ink 5**: both share the reset code `22`, and Ink drops the change when dim and bold text touch, so the second one renders with the wrong weight. Keep an unstyled space between them.
- **`<Static>` in Ink**: it prints only items past the count it has already seen, so its list must never shrink within one `feedEpoch`.
- **Keyboard input in Ink 5**: `useInput` swaps handlers in a delayed effect, so quick keys reach a stale handler and are lost. Use `useKeys` (`src/tui/hooks/useKeys.ts`) instead of `useInput`.
- **Ink and `CI`**: Ink draws no live frames when `CI` is set. `vitest.config.ts` sets `CI=false` for tests; check with `CI=true npm run check` before pushing.
- **Codex live model catalog**: `codex debug models` outputs the user's live model catalog as JSON (filter `visibility === 'list'` sorted by `priority`, skipping any leading `WARNING:` lines).
- **Antigravity `agy models` & `agy usage` output**: `agy models` emits TSV columns; `agy usage --json` emits structured quota buckets under `command.data.groups[].buckets[]` (`window: '5h' | 'weekly'`, `remaining_fraction`, `reset_time`), while `agy usage` text uses `"Five Hour Limit Remaining"` phrasing. Always prefer `--json` and split TSV on `\t+` first before space heuristics, and avoid matching substring `mini` against `gemini` when classifying model tiers. `getUsage()` reads only the Gemini group; Claude and GPT models have their own group with separate limits.
- **Codex live 5-hour quota (`codex app-server --stdio`)**: `codex app-server --stdio` supports line-delimited JSON-RPC (`initialize` -> `initialized` notification -> `account/rateLimits/read`) returning `rateLimits.primary` (`windowDurationMins: 300`, `usedPercent`, `resetsAt` epoch seconds) and `secondary` (`10080` weekly). Always kill the app-server process tree immediately after reading response `id: 2`.
- **Codex 30-day limit**: some plans report no 5-hour window and a long window that resets in about 30 days (issue #15). It fills the `weekly*` fields of `QuotaInfo` with `longWindow: 'month'`, which only changes the label.
- **Usage answers are slow**: `getUsage()` takes seconds while every engine emit creates a new snapshot. Never hold back a result for them or drop a pending answer because the state changed.
- **Claude live 5-hour quota (`/usage` & `rate_limit_event`)**: Piping `/usage\n` into `claude -p --output-format json --no-session-persistence --permission-mode plan` executes Claude Code's local quota command (`num_turns: 0`, zero tokens) and returns `Current session: X% used · ... of 5h · resets ...`. Do not pass `--bare` or `--disable-slash-commands`. During streaming turns, `claude` also emits `"type": "rate_limit_event"` with `rate_limit_info.unifiedWindows.five_hour` (`utilization`, `resetsAt`).
