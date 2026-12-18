# OD-1 D8b re-check notes (work in progress, handover)

Work stopped early to save token spend. `docs/od1/acceptance.md` is **unchanged**. It still says 15 pass, 0 fail, 22 blocked. These notes are my assessment of each blocked row after reading its named tests and the code they cover. Codex should finish the work from here. All data referred to is synthetic.

## Suites run at release head `1476496`

- `npm test` with `ORIENTATION_TEST_POSTGRES_REQUIRED=1`: 158 passed, 0 failed, 0 skipped. This ran on PGlite plus a local **Postgres 17**. CI uses Postgres 16.
- `npm run e2e -- --workers=1`: 64 passed and 6 skipped. The 6 are viewport-only skips in `player.spec.ts`.
- `npm run build`: passed.

## Row-by-row assessment (no status changed yet)

| Row | Assessment | What is missing before it can pass |
|---|---|---|
| A03 | Probably small | The records screen does not parse CSV. It sends the raw file text to the server `preview`, so there is only one parser, `parsePeopleCsv`. The client 256 KB check matches the server's UTF-8 byte limit. Missing: an e2e test that uploads a CSV file through **Import CSV → Preview CSV**, checks the preview rows match the server's, and checks that a malformed file writes nothing. |
| A05 | Small test | `staging/mail-sink.mjs` `deliverPending` already has an `onDelivery` failure hook that records `outcome='failed'`. No test uses it. Missing: a test in `sink.test.mjs` that makes `onDelivery` throw. It should assert a failed sink row and that the job is still listed. Then a retry should deliver once (the failed row becomes delivered), the job should be marked sent, and the person should activate. Each of queued, failed, delivered and activated should be asserted separately. |
| A06 | Small e2e | API and route denial are covered in `grants.test.mjs`. In the browser, `channels.spec.ts` and `dashboard.spec.ts` cover learner refusal. Missing: an e2e loop that signs in as maya, alex, riley, admin and sam (staging role logins) and asserts that `/orientation/records` shows "Manager access required." and `/orientation/owner` shows "Not found", with no roster data in the page. |
| A07, A12, D01 | Stays blocked | Needs real iPhone Safari and Android Chrome hardware. Tim does this. |
| A09 | Small test | One receipt and one event are asserted in `learner-finish.test.mjs` and `version-pin.test.mjs`. Missing: assertions that `signoff.acknowledgments` equals the manifest acknowledgments (the wording snapshot), that the receipt is under the pinned version or cycle key, and that exactly one `completion_alerts` job exists for that key. |
| A10 | Small test | Missing one scenario. A learner opens the course (old tab, old `cycleKey`), the owner recertifies, the old tab's `progress` post returns 409, the new cycle has `initial` 0, and the prior receipt from `evidence(...)` is unchanged. |
| B02 | Stays blocked | Owner side-by-side review of the real Trello snapshot. Tim does this. |
| B03 | Partly covered | Reimport, rename, reorder, retire and old-assignment pinning are asserted. Identical repeated cards are deduplicated (`duplicateCards:1` in the B01 inventory), and a repeat with different content is refused. Missing: an explicit "copy keeps identity" assertion. Someone needs to decide whether that is the same as the identical-repeat dedup case. |
| B05 | Possible product gap | Handoff kind `observation` (a second-observer request) exists in the schema and is accepted by `post`. But `acknowledge` never sets `acknowledged_shift` (see `orientation/server/comms.js`), and no test posts a `dueShift` handoff. Missing: one workflow test covering observation → second-observer request → next-shift acknowledgment, with actor and time. It may need a small server change to record the shift. |
| C01 | Likely not implemented | The spec says drafts are kept per person, thread and audience, and cleared at sign-out. In `orientation/ui/staff/conversation.tsx` the composer has a single `body` state. The dashboard remounts it per channel (`key={channel}`), so a draft is lost on switch and there is no per-audience store. This needs UI work, outside the player code, plus an e2e test. |
| C03 | Small test | Handoff and channel canaries are asserted absent from learner responses, counts, previews, the sink and console logs. Learners have no search. The admin audit export returns only ids, ops and actors. No telemetry or analytics code exists (grep found none). Missing: an assertion that the canary is absent from the admin `audit` export and from a learner-side search or dashboard response. |
| C05 | Stays blocked (device) | Back, refresh and reopen are covered in Chromium (`shared-device.spec.ts`). Missing: actual suspended-tab and bfcache restore on a real phone. Tim does this, on hardware. |
| C06, C07, C08 | Stays blocked | Operator or on-site trainer review. Tim does this. |
| D02 | Small e2e | The offline queue, replay and sign-out clearing are covered. Missing: go offline, queue an observation, have a leader `unstaff` the trainer, come back online. Then assert an honest error status (the server returns 404), no level shown as saved, and an empty queue. |
| D03 | Test work | Missing: property tests over course progress and stale course versions, alongside the existing observation, import and role properties. Each should report its seed and bounds through `support/property.mjs`. |
| D05 | Stays blocked | Performance comparison deferred by Tim. |
| D06 | Stays blocked | The in-process rollback rehearsal passes on both engines. Deployment rollback and manual confirmation in the UI are untested. Tim or the deploy owner does this. |
| D07 | Candidate pass | `harness.test.mjs` asserts the following. Signed out, the page shows only synthetic practice and every API op returns 401 or 403. The reviewer gate blocks the landing page, assets, API and signed media before any database query. Wrong, forged, expired and rotated passcodes or cookies are refused. Cross-origin unlock is refused. Unlock locks out after ten failures. Role logins and the sink don't exist without `ORIENTATION_STAGING=1` and a staging marker. An exposed server refuses to start without a strong passcode. Caveat: these run on the local harness, not against the hosted instance. Never put the URL or passcode in the repo. |

## Not started

- `docs/od1/handback.md` is **not started**. The brief lists its required sections. Role logins come from `staging/synthetic.mjs`: Maya (learner), Alex and Jo (trainers), Riley (shift leader), Olivia (owner), Adrian (admin) and Sam (unrelated kitchen trainer).
- None of the tests listed above have been written.
- Once rows move, the counts and footer in `acceptance.md` need updating.
