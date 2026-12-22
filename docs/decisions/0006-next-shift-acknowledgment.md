# 0006 A next-shift request is acknowledged by a trainer rostered on that shift

**Status:** accepted, 2026-12-21, the build owner.

**Context:** A trainer can ask someone to observe a step again on a named shift. The build owner
chose that it must be acknowledged by the trainer assigned to that shift. The app has shifts but
no record of who works which shift.

**Drivers:** B05; the trainee never sees staff notes.

**Decision:** We will add a shift roster: a leader adds and removes trainers on a shift, and each
change is recorded with who and when. A second-observer request names a step, a shift still to
come and a next trainer who is on that shift's roster and staffed on the assignment. Only that
trainer can acknowledge it, while still on the roster and once the shift has started. The
acknowledgment records who, when and the shift: the due shift while it is under way; after it
ends, the shift under way then (or none), marked late. A request can carry one line for the
trainee, at most 280 characters, stored as a shared step; the staff note is never copied.

**Consequences:** Leaders must roster trainers before requests can be posted. Staging keeps a
current and next shift with rostered synthetic trainers so the flow can be walked any day.

**Confirmation:** unit tests on PGlite and PostgreSQL for each refusal and the recorded
acknowledgment; the learner-isolation canary test; e2e at 390 and 1366 px.

**Revisit when:** shifts come from a scheduling system instead of being entered by leaders.
