# Branching, Commits & Release Workflow

## Branching Model

- **`main`**: Always green, releasable, and protected. No direct pushes to `main`.
- **Feature & Fix Branches**: Create short-lived branches off `main`:
  - `feat/<short-slug>` — new features or provider adapters
  - `fix/<short-slug>` — bug fixes
  - `docs/<short-slug>` — documentation & governance updates
  - `refactor/<short-slug>` — internal structural improvements
  - `test/<short-slug>` — test coverage additions
  - `chore/<short-slug>` — build, CI, or dependency updates

## Commit Message Convention

All commits and PR titles follow [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<optional-scope>): <short imperative summary>
```

Examples:

- `feat(providers): add streaming parser for agy tool_use events`
- `fix(tui): restore cursor after closing external $EDITOR`
- `test(engine): cover mid-plan 5h rate-limit provider swap`
- `docs(architecture): document normalized event schema`

## Pull Request & Merge Policy

1. Every PR must pass the full GitHub Actions CI matrix (`.github/workflows/ci.yml`):
   - Format check, ESLint, strict TypeScript typecheck
   - Vitest test suite, `tsup` build, CLI smoke test, and `npm pack --dry-run` on Ubuntu, macOS, and Windows across Node 20 & 22.
2. PRs are **squash-merged** into `main` to keep commit history clean and linear.
3. Delete topic branches after merge.

## Semantic Versioning & Releases

`orchestrator-agent` follows [SemVer](https://semver.org/):

- `0.x.y` during initial public preview
- `1.0.0` once CLI flags, config schema, and `ProviderAdapter` SDK stabilize

### Release Steps

1. Update `CHANGELOG.md` (move items from `[Unreleased]` to `[x.y.z] - YYYY-MM-DD`).
2. Bump version in `package.json`:
   ```bash
   npm version patch   # or minor / major
   ```
3. Push `main` and the version tag:
   ```bash
   git push origin main --follow-tags
   ```
4. `.github/workflows/release.yml` automatically verifies the tag, runs `npm run check`, publishes to npm with `--provenance`, and creates a GitHub Release.
