## Summary

<!-- Briefly describe what this PR changes and why. -->

## Linked Issue

Closes #

## Type of Change

- [ ] `feat`: New feature
- [ ] `fix`: Bug fix
- [ ] `docs`: Documentation only
- [ ] `refactor`: Refactoring without behavior change
- [ ] `test`: Tests only
- [ ] `chore`: Build, CI, or dependency maintenance

## Checklist

- [ ] `npm run check` passes locally (`format:check`, `lint`, `typecheck`, `test`, `build`)
- [ ] Pure command-builder and parser unit tests added/updated for provider changes
- [ ] Cross-platform safe (Windows, macOS, Linux; prompts delivered via `stdin`, no POSIX-only shell assumptions)
- [ ] Security boundary intact (no credential/token reading, no `.orchestrator/` or `.env` files committed)
- [ ] Updated `.ai/MEMORY.md` or `docs/` if an architectural decision or CLI flag mapping changed
