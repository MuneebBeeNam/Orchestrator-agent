# Changelog

All notable changes to `orchestrator-agent` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Initial `orchestrator-agent` (`orch`) CLI and interactive Ink TUI.
- Official CLI provider adapters for **Claude Code (`claude`)**, **OpenAI Codex (`codex`)**, and **Google Antigravity (`agy`)** with native JSON streaming, model selection, effort levels, and session resumption.
- **Plan -> Review/Approve -> Implement** orchestration engine with optional `/auto` mode and Planner verification review pass.
- Automatic `.orchestrator/plans/*.md` artifact saving, `$EDITOR` editing, revision loop, and multi-provider session persistence.
- 5-hour rate-limit detection with non-destructive mid-run provider swap recovery.
- `orch doctor`, `orch models`, `orch run`, and `orch config` CLI subcommands.
- Full open-source CI/CD, engineering documentation, and AI agent governance (`AGENTS.md`, `CLAUDE.md`, `.ai/RULES.md`, `.ai/MEMORY.md`).
