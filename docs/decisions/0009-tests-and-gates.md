# 0009 Every PR passes the existing CI gates plus local end-to-end tests

**Status:** accepted, 2026-12-21, the build owner (easy to undo).

**Decision:** Every PR passes `npm test` on PostgreSQL 16, `npm run build`, `npm run budget` and the
privacy scan in CI, and its builder runs `npm run e2e -- --workers=1` locally (CI does not run
Playwright). New screens are scanned with `@axe-core/playwright` for WCAG 2.2 AA.

**Confirmation:** the CI workflow `.github/workflows/test.yml`; the e2e result quoted in each PR body.
