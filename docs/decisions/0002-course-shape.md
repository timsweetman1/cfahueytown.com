# 0002 The five topics join a new version of the real course

**Status:** accepted, 2026-12-21, the build owner.

**Context:** A learner is pinned to one course version at a time. The real orientation course
(42 lessons, 18 questions, one acknowledgment) exists only as a private source outside every
checkout. The five topics are uniform, shoes, uniform cost, Direct2Care and reporting harassment.

**Drivers:** one complete orientation per new hire; real course text never enters git.

**Decision:** We will publish a new version of the real course that keeps every existing step in
order and adds a "Before your first shift" section of five cards, each followed by two or three
one-try checkpoint questions, placed after the existing lessons and before the acknowledgments
and finish. Card text, questions and photos live in the private source beside the course; the
repository gets only the builder code and a synthetic card fixture. Loading the version pins no one.

**Consequences:** Reviewers see the real wording only on staging, not in PR diffs. The private
source must be copied from the old staging to the new one.

**Confirmation:** The privacy scan reports 0 findings on tracked files and build output; a test
loads the synthetic fixture and checks section order; the course check confirms on staging that
the new version has the 42 original lessons in order plus the five cards.

**Revisit when:** the build owner wants the section somewhere else in the course.
