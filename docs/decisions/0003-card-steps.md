# 0003 Text-and-photo cards are a new `card` step, loaded lazily

**Status:** accepted, 2026-12-21, the build owner (easy to undo).

**Decision:** We will add a `card` step kind to the course manifest (title, short body, and either
an image or a placeholder) and an `image` media kind served through the existing signed `media`
op with the same pin, reach and 300-second expiry checks as clips. The card UI loads as a
dynamically imported chunk. The repository's 72,000-byte gzip learner budget stays as it is,
stricter than the work order's 80,000.

**Confirmation:** `npm run budget` in CI; unit tests for manifest validation, the public view
hiding image keys, and image media authorization.

**Revisit when:** the learner budget is raised on purpose.
