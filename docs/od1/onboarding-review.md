# Review the orientation update

Use a disposable database and synthetic learners for review. The public repository contains the application and tests. Keep actual lessons, accounts, signed links and store instructions outside it.

## Set up the review

1. Follow the [staging isolation guide](../staging.md). Disable external delivery and use the local object store. Start from a clean installation with `npm ci`.
2. The server can supply `ORIENTATION_SHIFT_PLAN` to a signed-in learner as a JSON array of one to ten objects. Each object has a nonempty `title` (up to 120 characters) and `detail` (up to 1,200). A synthetic example is `[{"title":"Meet your trainer","detail":"Practice the first task together."}]`. Use the reviewed private file for release. Do not set this in a client build variable. If it is absent or malformed the app shows a short trainer checklist. Verify the intended detailed plan on an authenticated test receipt before release.
3. Run `npm test` with disposable PostgreSQL available, then `npm run build`, `npm run budget` and `npm run privacy-scan -- public`. Use the existing private marker check in CI. Run these after building with an installed Playwright Chromium and its video capture dependency.

```sh
npm run e2e -- entry.spec.ts learner.spec.ts media-fallback.spec.ts player.spec.ts \
  owner.spec.ts records.spec.ts home-screen.spec.ts shell.spec.ts shared-device.spec.ts perf.spec.ts
```

## Verify the experience

- At `/orientation/start`, verify first-time help is visible before typing. Follow a synthetic setup link to `/orientation/activate`. Check missing link, validation, keyboard focus and retry. Check the manager guidance separately at `/orientation/records` and `/orientation/owner`. Confirm non-managers cannot read the roster.
- Start with sound and again with captions. Open the transcript during playback. It must stay paused even across a delayed end event. Dismissing it must not start playback. Try Resume video, Continue and a rotation. Simulate clip failure, missing or empty text, recovery and blocked autoplay. A lesson with neither playable video nor readable text must send no progress update.
- Finish the course and sign. Reload the receipt, check the name and plan and print the receipt. Confirm the separate handbook instruction. Switch accounts and check browser history for stale content.
- Use the manager shortcuts and filters, review an import with invalid and duplicate entries, and try a repeat assignment. A repeat creates a fresh round against the selected course. Verify zero initial progress, all checkpoints required, a new dated receipt and unchanged prior receipts, misses and attempts. Include legacy, video and card versions. Try stale selections and simultaneous assignments.
- Before production approval, check small devices with the native keyboard and screen reader, audio interruptions, the approved media path and the isolated email sink. Confirm that employee setup, invitations, the pilot assignment and completion handling remain unchanged.

## Rollback

There is no migration. Record the prior deployment and private configuration before release. Verify the new build before allowing repeat assignments. If rollback is needed, pause new assignments and restore the prior build and configuration. The older player does not understand repeats for every pinned course. If any such rounds have already been created, keep those learners out of the older player pending a compatible fix and verify the current round in a disposable copy. Preserve all assignment, activity and receipt rows.
