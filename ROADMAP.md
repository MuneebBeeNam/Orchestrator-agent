# Roadmap

`orchestrator-agent` v0.1 delivers the core **Plan -> Review/Approve -> Implement** multi-provider terminal orchestrator across Claude Pro, OpenAI Codex, and Google Antigravity.

Below are the signature post-v1 capabilities planned to make `orchestrator-agent` the multi-subscription operating system for terminal coding:

## 1. Quota Autopilot (Smart Routing & Automatic 5h Failover)

- Classify tasks by complexity and auto-pick optimal model + effort combinations across connected plans.
- Automatically fail over mid-task when a provider hits its 5-hour cap without losing plan or workspace state.

## 2. Session Relay (Zero-Loss Cross-Provider Handoff)

- Synthesize a compact **Relay Snapshot** (current `git diff`, architectural decisions, completed checklist, next steps) on `/handoff` or rate-limit failover so the incoming provider continues seamlessly without re-reading the repo.

## 3. Cross-Family "Second Opinion" & Adversarial Review

- Pit two different model families against each other (e.g., Claude Opus drafts architecture, Codex or Gemini 4 Neon critiques edge cases and security flaws before implementation).

## 4. Parallel Multi-Subscription Worktrees ("3x Quota, 3x Speed")

- Split approved plans into independent slices executed simultaneously in isolated `git worktree`s across separate subscriptions (e.g., Claude on backend, Codex on UI, Antigravity on tests), then merge and verify in one terminal.

## 5. Rolling 5-Hour Window & Burn-Rate Dashboard

- Combine live native quota feeds (like `agy usage`) with local rolling 5-hour window timers and turn/token burn-rate metrics to display reset countdowns before any plan gets throttled.

## 6. Shared Cross-Provider Workspace Memory

- Vendor-neutral `.orchestrator/memory.md` automatically shared across Claude, Codex, and Antigravity turns—bridging `CLAUDE.md`, `AGENTS.md`, and Antigravity rules.

## 7. Shareable Multi-Agent Recipes (`.orchestrator/workflows.yaml`)

- Reusable pipelines beyond Plan -> Implement: **Strict TDD** (Spec -> Tests -> Implementation -> Audit), **PR Deep Audit**, and **Incremental Refactor**.

## 8. Open Provider Adapter SDK (BYO-CLI & Local Models)

- Publish the `ProviderAdapter` contract so the community can plug in Gemini CLI, OpenCode, Aider, Ollama, or LM Studio into any orchestration slot.
