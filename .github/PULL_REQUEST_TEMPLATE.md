## Summary

<!-- Describe what this PR changes and why. Link the issue with `Fixes #<number>`. -->

## Verification

- [ ] `make check` passes locally with zero warnings and zero TypeScript errors.
- [ ] UI or rendering changes pass `make qa` (or targeted Playwright steps) in both Calm Graphite dark and Warm-Neutral light themes with `0` console errors and `0` overlaps.
- [ ] New REST/WS endpoints are documented in [`docs/API.md`](../docs/API.md).
- [ ] New SVG assets parse cleanly with XML validation and respect `prefers-reduced-motion`.
- [ ] Commit messages follow Conventional Commits (`feat(...)`, `fix(...)`, `docs(...)`, `perf(...)`, `test(...)`).

## New or changed dataset

Skip this section unless the PR adds or rebuilds hosted data (any simulation, any scale). Steps: [`docs/ADDING_A_DATASET.md`](../docs/ADDING_A_DATASET.md).

- [ ] `data/dataset_registry.json` has a complete record (every capability `yes`, `no: reason` or `n/a: reason`, object count, licence key).
- [ ] Star cubes have the exact `.rgba.gz` copy, or the record declares why not.
- [ ] `python scripts/dataset_conformance.py --all` passes, and `--live --sample 3` passes for the dataset after upload (paste the matrix).
- [ ] Manifest uploaded last; the saved original manifest is kept for rollback.
- [ ] `USEOFDATA.md` has the licence and citation entry.
