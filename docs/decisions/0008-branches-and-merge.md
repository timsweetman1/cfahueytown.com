# 0008 Child PRs land on the release branch; nothing reaches production

**Status:** accepted, 2026-12-21, the build owner.

**Decision:** We will open each change as a PR against `release/od1-20261217-015255`, squash-merged
by its builder once CI is green. Release PR #8 to `main` stays a draft and gets a row per child PR.
No production deploy and no production database change. The combined build checkers walk is
hosted staging at the release head.

**Confirmation:** each PR's base branch is checked before merge; PR #8's table lists every child.

**Revisit when:** the go-live work order.
