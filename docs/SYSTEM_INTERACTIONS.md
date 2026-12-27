# System Interactions

This document defines the exact runtime interactions and data contracts between the user terminal, `orchestrator-agent`, external provider CLIs, the local filesystem, and Git.

## 1. End-to-End Orchestration Sequence

```mermaid
sequenceDiagram
    actor User
    participant TUI as Ink TUI / CLI
    participant Engine as OrchestrationEngine
    participant Store as .orchestrator/ Store
    participant Planner as Planner CLI (Read-Only)
    participant Impl as Implementer CLI (Workspace-Write)
    participant Git as Local Workspace & Git

    User->>TUI: Submit prompt
    TUI->>Engine: startTask(prompt)
    Engine->>Git: Read branch & short status
    Engine->>Planner: spawn(buildCommand) + write prompt to stdin
    loop Live NDJSON / JSONL
        Planner-->>Engine: NormalizedEvent (session_init, thinking, tool_use, text_delta)
        Engine-->>TUI: state_change / feed_event
    end
    Planner-->>Engine: Final plan markdown + sessionId + usage
    Engine->>Store: Write .orchestrator/plans/<ts>-<slug>.md
    Engine->>Store: Save native sessionId in .orchestrator/sessions/<id>.json
    Engine-->>TUI: phase = awaiting_approval

    alt User revises plan [R]
        User->>TUI: Feedback message
        TUI->>Engine: revisePlan(feedback)
        Engine->>Planner: Resume native sessionId with feedback
        Planner-->>Engine: Revised plan markdown
        Engine->>Store: Update plan artifact
    else User edits in $EDITOR [E]
        User->>TUI: Edit plan externally & close editor
        TUI->>Engine: reloadPlanFromDisk()
    end

    User->>TUI: Approve [A]
    TUI->>Engine: approvePlan()
    Engine->>Git: Snapshot the working tree (temporary index)
    Engine->>Impl: spawn(buildCommand) + write handoff prompt & plan to stdin
    loop Live NDJSON / JSONL
        Impl-->>Engine: NormalizedEvent (tool_use, file_change, text_delta)
        Engine-->>TUI: state_change / feed_event
    end
    Impl->>Git: Edit files & execute verification commands
    Impl-->>Engine: Completion summary + sessionId + usage
    Engine->>Store: Save run result & linked sessionId

    opt Review Pass enabled (/review on)
        Engine->>Git: Diff against the snapshot (edited, staged, new, committed)
        Engine->>Planner: Resume Planner in read-only mode to review diff
        Planner-->>Engine: APPROVED or CHANGES REQUIRED
        loop Changes required (max 2 rounds)
            Engine->>Impl: Resume Implementer with the findings
            Engine->>Planner: Review again
        end
        Engine-->>TUI: completed or needs_attention
    end
```

## 2. Normalized Event Contract (`NormalizedEvent`)

All three provider CLIs emit different JSONL shapes. Each adapter normalizes lines into one uniform event stream:

| Event Type     | Fields                                                  | Consumed By                                              |
| :------------- | :------------------------------------------------------ | :------------------------------------------------------- |
| `session_init` | `provider`, `sessionId`                                 | Engine (persists native session ID for resume/revisions) |
| `thinking`     | `provider`, `text`                                      | TUI live reasoning status line                           |
| `text_delta`   | `provider`, `text`                                      | Engine accumulator & TUI streaming response card         |
| `tool_use`     | `provider`, `tool`, `summary`                           | TUI compact activity trail (e.g., `Read src/cli.ts`)     |
| `tool_result`  | `provider`, `tool`, `ok`, `summary`                     | TUI activity trail                                       |
| `usage`        | `provider`, `inputTokens?`, `outputTokens?`, `costUsd?` | QuotaTracker & `/usage` dashboard                        |
| `rate_limited` | `provider`, `message`, `retryAfterText?`                | Engine (transitions to `rate_limited` for provider swap) |
| `done`         | `provider`, `finalText?`                                | Engine phase completion                                  |
| `error`        | `provider`, `message`                                   | Engine error transition & TUI banner                     |

## 3. Handoff Artifact Contract

Every plan saved to `.orchestrator/plans/<YYYYMMDD-HHmmss>-<slug>.md` contains structured frontmatter followed by the Planner's Markdown specification:

```markdown
---
id: '20261224-021500-add-jwt-rotation'
createdAt: '2026-12-24T02:15:00.000Z'
planner: 'claude:claude-opus-5-6 (high)'
status: 'approved'
---

# Implementation Plan

...
```

Because the plan is a plain Markdown file on disk, users can inspect it, edit it in any editor (`$EDITOR` / VS Code / Vim), or hand it to a completely different Implementer provider later with zero vendor lock-in.
