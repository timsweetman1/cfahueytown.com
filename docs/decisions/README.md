# Decisions

One short record per decision, numbered in order. An accepted record is never edited to change
its decision: a later record supersedes it, and the earlier one is marked "superseded by NNNN".

| No. | Decision | Status |
|---|---|---|
| [0001](0001-staging-host.md) | Hosted staging runs in the OD-2 project at the release head | accepted |
| [0002](0002-course-shape.md) | The five topics join a new version of the real course | accepted |
| [0003](0003-card-steps.md) | Text-and-photo cards are a new `card` step, loaded lazily | accepted |
| [0004](0004-placeholders.md) | Missing facts are typed placeholders that block release | accepted |
| [0005](0005-owner-release-control.md) | Only the owner releases versions and assigns people to them | accepted |
| [0006](0006-next-shift-acknowledgment.md) | A next-shift request is acknowledged by a trainer rostered on that shift | accepted |
| [0007](0007-composer-drafts.md) | Composer drafts live in memory, per person, conversation and audience | accepted |
| [0008](0008-branches-and-merge.md) | Child PRs land on the release branch; nothing reaches production | accepted |
| [0009](0009-tests-and-gates.md) | Every PR passes the existing CI gates plus local end-to-end tests | accepted |

Areas this work does not reopen, because the repository already settles them: the stack (Node,
React, esbuild, `api/orientation.js`), the database (PostgreSQL 16, PGlite in tests), sign-in and
grants (`orientation/server/access.js`), email (staging mail sink only), background jobs (the
existing notification worker). The product uses no AI model, payments or new external service.
