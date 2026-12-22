# 0005 Only the owner releases versions and assigns people to them

**Status:** accepted, 2026-12-21, the build owner.

**Context:** Functions to publish and pin versions exist but no API op calls them; today only
seeds and scripts do. "Approved" needs a real control.

**Decision:** We will add owner-only ops and a screen to list course versions, release one, and
assign people to it, under a new `courses.release` capability held only by the owner role. Each
use records who, when and a reason in the command log and appears in the audit CSV. Release is
refused while a placeholder remains (0004). A draft can still be pinned only on a staging or test
database, as today.

**Consequences:** Admins and leaders cannot release or assign. The private course loader stops
pinning anyone automatically.

**Confirmation:** grant tests that every non-owner role gets 403 with no write; an audit test for
each use; the course check walks release and assign as Olivia Owner on staging.
