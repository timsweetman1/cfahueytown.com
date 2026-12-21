# 0001 Hosted staging runs in the OD-2 project at the release head

**Status:** accepted, 2026-12-21, the build owner.

**Context:** Staging ran on another project's sandbox, from a checkout whose revision and start
script can't be checked from here. The build owner asked to move it, with a new link and a new
reviewer passcode he chose, and to stop the old copy. Staging needs PostgreSQL 16, which the
project sandbox lacks (it ships 17).

**Drivers:** a ready-to-use review build at the release head; the reviewer gate; synthetic data only.

**Decision:** We will run staging on this project's sandbox with `npm run staging:up`, `staging:migrate`,
`staging:seed` and `staging:start`, on PostgreSQL 16 from the PGDG repository, registered as a
hosted service on port 8787. The reviewer passcode comes from the project secret
`ORIENTATION_STAGING_REVIEW_PASSCODE` and is never written to the repository, a PR or chat. A
redeploy script brings staging to the release head after every merge; a reset script rebuilds the
staging database from the seed and reloads the private course. The old copy is stopped and its
hosted link unregistered once the private course has been copied across.

**Consequences:** Reviewers need the new link; the old one stops working. Staging state is
disposable: a reset wipes handoffs and messages, which are otherwise append-only.

**Confirmation:** The staging check walks the hosted link: locked before the passcode, role
picker after it, `git rev-parse HEAD` on the host equals the release head. The old link answers
no page.

**Revisit when:** a go-live work order chooses production hosting.
