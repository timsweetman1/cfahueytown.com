# OD-1 handback for Tim

## Start with Maya on an iPhone

**NOT ready for production yet.** Ready for Tim’s real-iPhone review of the learner phone path, then the on-site operator checks, then a separate go-live work order. The learner phone path is gated by **A07** (first login and resume), **A12** (media), **C05** (shared-device restoration) and **D01** (accessibility and physical phones).

Use the hosted staging link and passcode Tim already has. Choose **Maya Learner** under **Sign in as**, check the next lesson on **Welcome back**, then tap **Resume**. Use only synthetic data. The role picker signs into an existing practice account, so first-time activation needs a separate invitation check.

1. Open the film and try the phone controls. Tap right to advance, tap left to go back, hold to pause and release to resume. Try captions, sound and the transcript.
2. Interrupt a lesson, return and check the next action and saved position. At a checkpoint, confirm that tapping the edges or swiping cannot change the question. Close and resume the same question. A correct choice turns green for a second. A miss shows the correct answer and any explanation until you choose **Next**.
3. Review the acknowledgments and choose **Sign and finish**. Reopen the dated receipt. Switch accounts and check that the previous learner’s screen stays hidden.

The learner phone path is the MVP. Course progress follows the assigned release. Completion records the wording the learner accepted. A station still needs a leader’s separate sign-off.

## Synthetic logins and first checks

Return to the staging role picker between roles. Sign out before handing a device to another reviewer.

| Sign in as | What to try first |
|---|---|
| **Maya Learner** | Follow the phone path above, then open **Messages** and ask a question about Shakes. Check that only the shared conversation appears. |
| **Alex Trainer** | Open **Trainer Today**, choose Maya’s Shakes assignment, record a practice level and try **Undo**. Reply in the shared thread, then use **Hand off** to leave Jo a staff-only follow-up. |
| **Jo Trainer** | Open **Handoffs**, acknowledge Alex’s follow-up and reload. Check the shared Shakes assignment. Jo does not cover Maya’s other two stations. |
| **Riley Leader** · shift leader | Open **Leader coverage**. Check outstanding observations and eligible trainers or substitutes. Sign-off requires level 3 on every step and a dated reason. Reopening also requires a reason. |
| **Olivia Owner** | Open a status count and check its matching learners and recovery items. In **Learner records**, choose **Add people → Import CSV**, select a synthetic file, preview it and cancel. Records also handles invitations, history and repeat cycles. Use **Admin** for grants, template publication, release status and audit CSV. |
| **Adrian Admin** | Check that neither learner records nor owner controls appear. This role can manage trainer and shift-leader grants through the API. It lacks the permissions for the Administration screen and audit download. Use Olivia to review those screens. |
| **Sam Trainer** · unrelated trainer | Check **Today** and the station board. Kitchen scope should reveal none of Maya’s front-of-house assignments, shared threads or handoffs. |

On a wide screen, Alex and Riley can also open **Desktop dashboard** to filter cards, search authorized messages and read staff channels. Staging deliveries go to a local mail sink. No real mail is sent.

## Verification receipts

PR #33 uses `od1/d8-handback` against `release/od1-20261217-015255` at `5f8f807`. The suites ran at `e2e146d`. Only documentation changed afterward.

| Check | Result |
|---|---|
| Acceptance | **25 pass / 0 fail / 12 blocked** across 37 rows. See `docs/od1/acceptance.md` for the named tests and remaining evidence. |
| Local unit and integration | **164 passed**, 0 failed, 0 skipped. PGlite and disposable PostgreSQL 16 were both exercised. |
| Local Playwright | **69 passed**, 0 failed, 7 intentional viewport skips. One Chromium worker ran the 390 and 1366 px projects. The skipped player cases ran in their matching project. |
| Build, budget and privacy | Build and bundle budget passed. The local scans of tracked files and build output found nothing. No private-marker deny-list was configured locally. |
| GitHub Actions | PR #23 rollback revision `9bfca78` passed run `50221809302`. PR #33 test revision `e2e146d` passed run `50383275325`. The workflow runs unit tests, build, budget and the privacy scan. Playwright runs locally. |

**Scope of the evidence.** D07 passed on the local reviewer harness. Hosted anonymous access was not checked. A10 covers the original course’s repeat-cycle API. The video course uses a release pin, and A09 verifies the receipt against that pin. B03 uses a same-title copy with fresh source IDs and tests same-ID deduplication separately.

### Rollback rehearsal from PR #23

The rehearsal passed again on PGlite and PostgreSQL 16. With one learner at sign-off and an invitation queued, the previous `df4f00b` handler read the migrated database in-process. Existing records stayed unchanged. Restoring current handlers preserved observations, the message and the earlier receipt. Retries produced one delivery, one new receipt and completion alert, and one station clearance. Reapplying migrations changed nothing. Deployment controls and an interrupted browser session remain open under D06.

## What remains unverified

### Real iOS and Android hardware

Tim should start with Safari on a real iPhone, then repeat on a real Android phone in Chrome. Chromium emulation covers neither device.

| Row | What Tim needs to verify |
|---|---|
| A07 | Start from a fresh invitation. Check the first action, sound and quiet modes, interruptions, preferences and return to the right lesson. The role picker bypasses invitation setup. |
| A12 | Exercise failed audio and video, a slow connection, seeking, blocked external playback and rapid clip changes. Confirm readable fallback, matching captions and transcript, and only one voice. |
| C05 | Switch accounts, use Back, refresh, then restore a suspended tab and a cached history page. The prior learner’s identity and content must stay hidden. |
| D01 | Check one-handed use, labels, keyboard navigation, contrast and reduced motion across roles. Include 320, 390 and 1366 px layouts and 200% zoom. |

### Operator and on-site reviews

| Row | Owner and remaining check |
|---|---|
| B02 | Tim compares the real Trello snapshot with the import side by side, including item counts, leadership edits and restrictions. Keep the source outside the repository. |
| C06 | Tim checks practice routes for late arrival, absence, no response, emergency, swap and protected absence. Confirm that practice sends nothing. |
| C07 | Tim and an on-site trainer observe guest recovery, refunds, a sauce question and help with a new task. Confirm the learner asks for help at the limits of their authority. |
| C08 | Tim and an on-site trainer run the on-shift workflow on an approved device without a personal phone or off-shift replies. |

### Engineering and deployment

| Row | Owner and remaining check |
|---|---|
| B05 | Engineering must connect an observation to a second-observer request and record which shift acknowledged it. The form sends ordinary follow-ups and the server leaves `acknowledged_shift` empty. Prove next-shift attribution, time and learner isolation together. |
| C01 | Engineering must keep separate, labeled drafts by person, thread and audience. Verify switching and sign-out never move private text into a shared composer. Switching channels currently discards the draft. |
| D06 | Tim or the deploy owner must rehearse a real deployment rollback during sign-off with an invitation pending. Restore service and reconcile the browser, stored evidence and delivery. |

### Deferred work

- **D05** — Tim deferred the matched performance comparison. No performance measurements were taken. Tim decides when to commission it.
- **Opt-in supervisor digest** — Deferred outside the 37 acceptance rows. The subscription table exists. Digest generation and delivery remain unimplemented and unverified.
