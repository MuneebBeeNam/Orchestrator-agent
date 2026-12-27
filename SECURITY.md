# Security Policy

## Security & Trust Model

`orchestrator-agent` is designed around a strict **zero-credential-access** model:

1. **No Token or Keychain Reading**: `orchestrator-agent` never reads, copies, parses, or transmits credentials stored by Claude Code (`~/.claude`), Codex (`~/.codex`), or Google Antigravity (`~/.gemini`). Authentication is delegated exclusively to each official CLI.
2. **Read-Only Planner Isolation**: By default, the Planner and Reviewer roles invoke provider CLIs in their native read-only / plan modes (`--permission-mode plan`, `-s read-only`, `--mode plan`).
3. **Human-in-the-Loop Approval Gate**: In the default `gated` execution mode, planned work makes no workspace edits until you review and approve the saved plan. Smart routing sends simple git, CLI and one-step edit requests straight to the Implementer without a plan; turn that off with `/smart off`.
4. **Sandboxed Implementer by Default**: The Implementer runs inside each provider's own safety checks. `full-access` disables them on Codex and Antigravity and must be chosen explicitly.
5. **No Shell Injection**: Subprocesses are spawned directly via `cross-spawn` with argument arrays (never string-interpolated shell commands), and user prompts / plans are piped over `stdin`.

## Supported Versions

| Version | Supported |
| :------ | :-------- |
| `0.1.x` | Yes       |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.
Instead, use GitHub Private Vulnerability Reporting ("Security" tab -> "Report a vulnerability") or contact the maintainers directly with:

- A clear description of the issue and potential impact
- Steps to reproduce or a proof-of-concept
- Affected OS, Node version, and `orchestrator-agent` version

We aim to acknowledge reports within 48 hours and provide a coordinated fix timeline.
