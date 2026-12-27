# Provider Adapters Guide

`orchestrator-agent` connects to each AI provider exclusively through its official CLI.

## Supported Providers Matrix

| Provider               | Adapter File                   | Binary   | Auth Check                 | Streaming Flags                                                       | Plan Mode                | Edit Mode                | Resume                                      |
| :--------------------- | :----------------------------- | :------- | :------------------------- | :-------------------------------------------------------------------- | :----------------------- | :----------------------- | :------------------------------------------ |
| **Claude Pro**         | `src/providers/claude.ts`      | `claude` | `claude auth status`       | `-p --output-format stream-json --verbose --include-partial-messages` | `--permission-mode plan` | `--permission-mode auto` | `--resume <id>`                             |
| **OpenAI Codex**       | `src/providers/codex.ts`       | `codex`  | `codex login status`       | `exec --json -C <cwd> -o <tmp> -`                                     | `-s read-only`           | `--approve-for-me`       | `exec <sandbox flags> resume <id> --json -` |
| **Google Antigravity** | `src/providers/antigravity.ts` | `agy`    | `agy usage` / `agy models` | `-p --output-format stream-json`                                      | `--mode plan`            | `--mode auto --sandbox`  | `--resume <id>`                             |

The **Edit Mode** column shows the default `sandboxed` policy. `edits-only` uses `acceptEdits`, `-s workspace-write` and `--mode accept-edits`. `full-access` uses `--dangerously-bypass-approvals-and-sandbox` (Codex) and `--mode auto --dangerously-skip-permissions` (Antigravity); Claude keeps `auto`.

## Adding a New Provider Adapter

1. Add the provider ID to `ProviderId` in `src/types.ts` and add built-in fallback models in `src/providers/catalog.ts`.
2. Create `src/providers/<name>.ts` implementing `ProviderAdapter`:
   - `detect()`: verify binary on PATH, version, and auth status via the CLI's official status command.
   - `listModels()`: query live CLI model list if available, merged with catalog entries.
   - `getUsage()`: query live quota if available, else return `null`.
   - `buildCommand(req)`: **pure function** returning `{ command, args, stdin, outputFile? }`.
   - `parseEventLine(line, state)`: **pure function** converting one JSONL/NDJSON stdout line into `NormalizedEvent[]`.
   - `run(req, onEvent, signal)`: delegates execution to `runStreamingProcess()` in `src/providers/process.ts`.
3. Register the adapter in `src/providers/registry.ts`.
4. Add comprehensive unit tests in `tests/providers/<name>.test.ts` covering:
   - Plan vs. Implement vs. Resume command arguments
   - Streaming text deltas, thinking, tool calls, session ID capture, usage metrics, and 5-hour rate-limit error classification.
5. Update `docs/PROVIDERS.md` and `.ai/MEMORY.md` with the tested CLI version and flags.
