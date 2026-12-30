# Changelog

All notable changes to `orchestrator-agent` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.2] - 2026-12-31

### Added

- After each run, `orch` shows about how much of each provider's limit it used, such as "Claude 6% · Antigravity 25% of the 5h limit". The numbers are also saved with the run. Antigravity's Claude and GPT models are left out, because their separate limit is not read yet.

### Fixed

- Questions such as "is the task done? tell me how to open it" or "how do I run the game?" get an answer instead of a full plan.
- Up and Down move through wrapped text in the prompt before they open the history ([#19](https://github.com/MuneebBeeNam/Orchestrator-agent/issues/19)).

## [0.1.1] - 2026-12-28

### Fixed

- Usage bars update after every turn instead of only after a restart ([#15](https://github.com/MuneebBeeNam/Orchestrator-agent/issues/15)).
- Codex plans with a 30-day limit show it as monthly instead of weekly.

## [0.1.0] - 2026-12-28

### Added

- Initial `orchestrator-agent` (`orch`) CLI and interactive Ink TUI.
- Official CLI provider adapters for **Claude Code (`claude`)**, **OpenAI Codex (`codex`)**, and **Google Antigravity (`agy`)** with native JSON streaming, model selection, effort levels, and session resumption.
- **Plan -> Review/Approve -> Implement** orchestration engine with optional `/auto` mode and Planner verification review pass.
- Automatic `.orchestrator/plans/*.md` artifact saving, `$EDITOR` editing, revision loop, and multi-provider session persistence.
- 5-hour rate-limit detection with non-destructive mid-run provider swap recovery.
- `orch setup`, `orch doctor`, `orch models`, `orch run`, and `orch config` CLI subcommands.
- Review loop: findings go back to the Implementer for up to two rounds, and work that is not approved ends as `needs_attention` (exit code `1` in `orch run`).
- New terminal UI: live 5h and weekly quota bars, a progress strip, formatted Markdown and code, a scrollable plan review, and a colored diff to accept or send back when work is done (`/diff`).
- Prompt with several lines, `@file` completion, arrow-key menus, and history that keeps your draft.
- `/theme` (dark, light, ocean, mono) and `/notify` (terminal bell when a longer run needs you).
- `.orchestrator/` ignores itself in git, so plans and sessions are not committed by accident.
- `sandboxed`, `edits-only` and `full-access` Implementer permissions (`/permissions`, `orch run --permissions`).
- Full open-source CI/CD, engineering documentation, and AI agent governance (`AGENTS.md`, `CLAUDE.md`, `.ai/RULES.md`, `.ai/MEMORY.md`).

### Changed

- The Implementer is sandboxed by default. Configs using the old `auto` policy move to `sandboxed`; run `/permissions full-access` to opt back in.
- Planner and Implementer keep separate native sessions, even on the same provider. Sessions saved by earlier builds start with fresh provider contexts.

### Fixed

- Feed times are shown in local time instead of UTC.
- `orch run` no longer ignores `--planner`, `--impl`, `--auto`, `--review` and `--no-smart`.
- New messages no longer disappear after 60 feed entries.
- Keys typed in quick succession, including Enter, are no longer lost.
- Codex `edits-only` runs no longer fail on conflicting sandbox flags, and resumed Codex turns keep the right sandbox.
- Reviews include new, staged and committed files, and leave out changes made before the run.
- Plans cancelled at the approval gate are recorded as cancelled.
- An invalid config file is reported and backed up instead of being overwritten.
