## Summary

<!-- Describe what this PR changes and why. Link the issue with `Fixes #<number>`. -->

## Verification

- [ ] `make check` passes locally with zero warnings and zero TypeScript errors.
- [ ] UI or rendering changes pass `make qa` (or targeted Playwright steps) in both Calm Graphite dark and Warm-Neutral light themes with `0` console errors and `0` overlaps.
- [ ] New REST/WS endpoints are documented in [`docs/API.md`](../docs/API.md).
- [ ] New SVG assets parse cleanly with XML validation and respect `prefers-reduced-motion`.
- [ ] Commit messages follow Conventional Commits (`feat(...)`, `fix(...)`, `docs(...)`, `perf(...)`, `test(...)`).
