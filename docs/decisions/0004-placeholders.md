# 0004 Missing facts are typed placeholders that block release

**Status:** accepted, 2026-12-21, the build owner (easy to undo).

**Decision:** We will mark every missing fact as a typed placeholder: a `placeholder` field instead
of an image, and the token `[PLACEHOLDER:` in text. Learners see a neutral graphic or text with a
visible "Photo needed" or "To be confirmed" label. Releasing a version that contains any
placeholder is refused. No value is invented to fill a gap.

**Confirmation:** a unit test that release refuses a manifest with each kind of placeholder; the
course check finds the shoe-photo placeholder on staging.
