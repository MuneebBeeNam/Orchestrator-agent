# orchestrator-agent (`orch`)

> **Stretch every $20 Pro AI subscription in one terminal.**
> Orchestrate your existing **Claude Pro**, **OpenAI Codex**, and **Google Antigravity** CLI sessions into a clean **Plan -> Review/Approve -> Implement** workflow—keeping every provider's 5-hour quota completely separate, with zero extra API keys.

![Reviewing a plan in orch](https://raw.githubusercontent.com/MuneebBeeNam/Orchestrator-agent/master/docs/images/plan-review.png)

---

## Why `orchestrator-agent`?

When a single Pro AI CLI handles both deep architectural reasoning and verbose multi-file code implementation, its 5-hour rate limit vanishes fast.

`orchestrator-agent` connects the official CLIs you already pay for into one interactive Ink terminal workspace:

- **Planner / Architect slot** (e.g. Claude Opus 5.6 at `high`/`xhigh` effort) runs in **read-only / plan mode**, inspects your repo, and saves a structured Markdown plan to `.orchestrator/plans/`.
- **Live Limits**: bars for every provider's 5-hour and weekly quota stay on screen, next to the progress of the current task.
- **Interactive Approval Gate** shows the formatted plan and lets you **Approve**, **Revise** (resuming the Planner's session), **Edit** in `$EDITOR`, or **Switch** the Implementer before spending implementation quota.
- **Implementer / Executor slot** (e.g. Codex `gpt-6.2-sol` or Antigravity `gemini-4-carbon-medium`) implements the approved plan in a **sandboxed workspace-write mode**, runs tests, and reports changes.
- **Change Review** opens a colored diff when the work is done. Accept it, or send feedback back to the Implementer.
- **Optional Verification Pass** sends everything changed since approval back to the Planner. Findings go to the Implementer for up to two fix rounds; work that is still not approved is marked `needs_attention`, never completed.
- **5h Rate-Limit Shield** detects provider quota limits mid-run without losing your saved plan, letting you swap to another connected subscription immediately.

---

## Quick Start

### Prerequisites

Install and sign in to at least one (ideally two or three) of the official CLIs using your existing Pro subscription:

| Provider                                       | CLI Binary | Login Command       |
| :--------------------------------------------- | :--------- | :------------------ |
| **Claude Pro / Max**                           | `claude`   | `claude auth login` |
| **OpenAI Codex (Plus / Pro)**                  | `codex`    | `codex login`       |
| **Google Antigravity (AI Pro / Ultra / Team)** | `agy`      | `agy login`         |

> **Zero Credential Harvesting:** `orchestrator-agent` never reads, stores, or transmits your tokens or API keys. It strictly spawns your local official CLIs (`claude`, `codex`, `agy`).

### Install

```bash
npm install -g orchestrator-agent
orch setup   # install missing CLIs and sign in, step by step
orch
```

Or try it once without installing:

```bash
npx orchestrator-agent
```

> Use the full name with `npx`. `npx orch` runs an unrelated npm package.

### Verify Your Connected Sessions

```bash
orch doctor
orch models
```

### Headless One-Shot Orchestration

```bash
orch run "Add JWT refresh token rotation with unit tests" \
  --planner claude:claude-opus-5-6 --planner-effort high \
  --impl codex:gpt-6.2-sol --impl-effort medium \
  --auto --review
```

The exit code is `1` if the run failed, hit a rate limit, or the review was not approved.

### Implementer Permissions

| Policy                | What it allows                                                                             |
| :-------------------- | :----------------------------------------------------------------------------------------- |
| `sandboxed` (default) | Edits and commands inside each provider's own safety checks                                |
| `edits-only`          | Edits, with commands restricted further where the provider supports it                     |
| `full-access`         | **No sandbox or approval checks** on Codex and Antigravity. Use it only in repos you trust |

Change it with `/permissions <policy>`, or for one headless run with `--permissions <policy>`. The Codex and Antigravity sandboxes can block `git commit` and `git push`; use a Claude Implementer or `full-access` for those.

---

## Keyboard

| Key                                    | Action                                               |
| :------------------------------------- | :--------------------------------------------------- |
| `/`                                    | Commands; choose with the arrow keys                 |
| `@`                                    | Insert a file path                                   |
| `Ctrl+J`, `Alt+Enter` or `\` + `Enter` | New line                                             |
| `↑` / `↓`                              | Earlier prompts                                      |
| `Esc`                                  | Stop the running agent, or close a panel             |
| `↑` `↓` `PgUp` `PgDn` `g` `G`          | Scroll a plan or diff (`←` / `→` jump between files) |

## Slash Commands

| Command                                  | Description                                                                       |
| :--------------------------------------- | :-------------------------------------------------------------------------------- |
| `/models`                                | Open unified model & effort picker across Claude, Codex, and Antigravity          |
| `/effort [planner\|impl] <level>`        | Change reasoning effort (`auto`, `none`, `low`, `medium`, `high`, `xhigh`, `max`) |
| `/plan`, `/direct`, `/ask` `<task>`      | Force planning, a single edit turn, or a read-only answer                         |
| `/smart [on\|off]`                       | Let simple questions and git/CLI tasks skip planning                              |
| `/compact [--fast] [focus]`              | Summarize the session and start fresh provider contexts                           |
| `/permissions [policy]`                  | Show or set Implementer permissions                                               |
| `/swap`                                  | Instantly swap Planner and Implementer slots                                      |
| `/mode [gated\|auto\|plan-only\|direct]` | Switch handoff gating mode                                                        |
| `/review [on\|off]`                      | Toggle the post-implementation review and fix loop                                |
| `/usage`                                 | View live 5h and weekly quotas and per-provider session telemetry                 |
| `/connect`                               | Check CLI status and launch login hints for disconnected providers                |
| `/sessions`                              | List workspace sessions (resume one with `orch --resume <id>`)                    |
| `/plans`                                 | List saved `.orchestrator/plans/*.md` artifacts                                   |
| `/diff`                                  | Show what the last task changed                                                   |
| `/theme [name]`                          | Choose colors: `dark`, `light`, `ocean`, `mono`                                   |
| `/notify [on\|off]`                      | Toggle the terminal bell for longer runs                                          |
| `/clear`                                 | Clear activity feed                                                               |
| `/help`                                  | Show command reference & hotkeys                                                  |
| `/quit`                                  | Exit `orchestrator-agent`                                                         |

---

## Architecture & Documentation

- [Architecture Guide](docs/ARCHITECTURE.md) — module boundaries, process lifecycle, security guarantees
- [System Interactions](docs/SYSTEM_INTERACTIONS.md) — end-to-end sequence diagrams & handoff contracts
- [Provider Adapter Guide](docs/PROVIDERS.md) — CLI flag matrix, NDJSON schemas, adding new providers
- [Branching & Releases](docs/BRANCHING_AND_RELEASES.md) — git flow, Conventional Commits, SemVer CI/CD
- [Roadmap](ROADMAP.md) — post-v1 vision (Quota Autopilot, Session Relay, Parallel Worktrees, Recipes)
- [Contributing](CONTRIBUTING.md) & [Security Policy](SECURITY.md)

---

## Development

```bash
git clone https://github.com/MuneebBeeNam/Orchestrator-agent.git
cd Orchestrator-agent
npm install
npm run dev      # Run TUI in dev mode via tsx
npm run check    # Format + lint + typecheck + vitest + tsup build
```

## License

MIT © Orchestrator Agent Contributors
