# orchestrator-agent (`orch`)

> **Stretch every $20 Pro AI subscription in one terminal.**
> Orchestrate your existing **Claude Pro**, **OpenAI Codex**, and **Google Antigravity** CLI sessions into a clean **Plan -> Review/Approve -> Implement** workflow—keeping every provider's 5-hour quota completely separate, with zero extra API keys.

---

## Why `orchestrator-agent`?

When a single Pro AI CLI handles both deep architectural reasoning and verbose multi-file code implementation, its 5-hour rate limit vanishes fast.

`orchestrator-agent` connects the official CLIs you already pay for into one interactive Ink terminal workspace:

- **Planner / Architect slot** (e.g. Claude `opus` at `high`/`xhigh` effort) runs in **read-only / plan mode**, inspects your repo, and saves a structured Markdown plan to `.orchestrator/plans/`.
- **Interactive Approval Gate** lets you **Approve**, **Revise** (resuming the Planner's session), **Edit** in `$EDITOR`, or **Switch** the Implementer before spending implementation quota.
- **Implementer / Executor slot** (e.g. Codex `gpt-5.4` or Antigravity `Gemini 4 Neon` at `medium` effort) implements the approved plan in **workspace-write mode**, runs tests, and reports changes.
- **Optional Verification Pass** sends `git diff` back to the Planner to audit adherence to the plan.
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

### Run Instantly via `npx`

```bash
npx orchestrator-agent
```

Or install globally to use the short `orch` command anywhere:

```bash
npm install -g orchestrator-agent
orch
```

### Verify Your Connected Sessions

```bash
orch doctor
orch models
```

### Headless One-Shot Orchestration

```bash
orch run "Add JWT refresh token rotation with unit tests" \
  --planner claude:opus --planner-effort high \
  --impl codex:gpt-5.4 --impl-effort medium \
  --auto --review
```

---

## Interactive TUI Slash Commands

| Command                                  | Description                                                               |
| :--------------------------------------- | :------------------------------------------------------------------------ |
| `/models`                                | Open unified model & effort picker across Claude, Codex, and Antigravity  |
| `/effort [planner\|impl] <level>`        | Change reasoning effort (`none`, `low`, `medium`, `high`, `xhigh`, `max`) |
| `/swap`                                  | Instantly swap Planner and Implementer slots                              |
| `/mode [gated\|auto\|plan-only\|direct]` | Switch handoff gating mode                                                |
| `/review [on\|off]`                      | Toggle post-implementation Planner diff verification pass                 |
| `/usage`                                 | View live quota (`agy usage`) and per-provider session telemetry          |
| `/connect`                               | Check CLI status and launch login hints for disconnected providers        |
| `/sessions`                              | Browse or resume linked multi-provider workspace sessions                 |
| `/plans`                                 | List saved `.orchestrator/plans/*.md` artifacts                           |
| `/clear`                                 | Clear activity feed                                                       |
| `/help`                                  | Show command reference & hotkeys                                          |
| `/quit`                                  | Exit `orchestrator-agent`                                                 |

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
