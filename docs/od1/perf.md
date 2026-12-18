# OD-1 performance on the local harness

On the throttled 390 px phone, median time to Resume fell from **2,494 to 1,005 ms (2.48×)**. Opening a lesson to first playback fell from **744 to 376 ms (1.98×)**.

At p50 the station board was **8.61× faster**, leader coverage **9.12× faster** and trainer Today **8.77× faster**. Coverage dropped from 107 to 4 queries per request. Browser requests dropped from 112 to 14 for the inbox and from 123 to 19 for the dashboard search.

No measured result reached 100×. Learner cold requests rose from 8 to 11. The other default role screens each added one request. Course p95 increased from 6.602 to 7.056 ms even though its median improved from 5.079 to 4.292 ms. The 30-call sample cannot establish whether the tail change persists.

## One-try checkpoint follow-up

After integrating #34 into #35, the owner dashboard median rose by 0.668 ms and the audit median by 0.380 ms. Owner reads now include the pinned course’s missed steps and signed completion details. The audit query also includes authorized checkpoint misses. Query counts stayed the same. These changes add work within existing queries, though local scheduling also affects the timings.

| Handler | #35 p50 ms | Merged p50 ms | #35 p95 ms | Merged p95 ms | Queries per call |
|---|---:|---:|---:|---:|---:|
| Course | 4.292 | 3.392 | 7.056 | 5.749 | 5 |
| Advance a lesson | 5.347 | 4.558 | 6.451 | 6.358 | 11 |
| Owner dashboard | 3.637 | 4.305 | 4.911 | 5.427 | 6 |
| Owner repeat filter | 3.660 | 4.190 | 7.326 | 5.170 | 6 |
| Audit export | 1.201 | 1.581 | 2.453 | 2.572 | 2 |

Each merged figure is the median of that metric across three runs of the merged build alone. The same synthetic fixture and sampling counts were used, with each intervening quiz answered correctly once outside the timer. Owner dashboard p50 ranged from 3.898 to 4.551 ms. The phone medians were 1,026 ms to Resume and 359 ms to playback. Bundling the checkpoint controls with the selected player kept Resume at 11 requests and 71,854 gzip bytes of JavaScript under the 72,000-byte limit.

The original matched measurements and their methodology follow. The baseline was not rerun.

## Matched results

Each factor is baseline divided by after. Larger than 1 means faster, smaller or fewer. Below 1 marks a regression in that metric.

### Learner phone

| Median of five fresh sessions | Baseline | After | Factor |
|---|---:|---:|---:|
| Successful sign-in to usable Resume (ms) | 2,494 | 1,005 | 2.482× |
| Open lesson to first playing event (ms) | 744 | 376 | 1.979× |

Resume samples in ms were 2460, 2503, 2494, 2494, 2494 before and 1006, 1003, 1005, 990, 1038 after.

Playback samples in ms were 731, 774, 744, 744, 707 before and 376, 383, 370, 389, 338 after.

### Cold screens

| Screen | JS gzip bytes before | After | Factor | CSS gzip bytes before | After | Factor | Requests before | After | Factor |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Learner · Resume | 72,397 | 71,691 | 1.010× | 6,878 | 4,416 | 1.558× | 8 | 11 | 0.727× |
| Trainer · Today | 80,910 | 73,189 | 1.105× | 8,542 | 6,056 | 1.411× | 14 | 15 | 0.933× |
| Shift leader · Coverage | 80,910 | 73,189 | 1.105× | 8,542 | 6,056 | 1.411× | 14 | 15 | 0.933× |
| Owner · Dashboard | 73,691 | 65,965 | 1.117× | 8,542 | 6,056 | 1.411× | 13 | 14 | 0.929× |
| Admin · Default course | 72,397 | 67,920 | 1.066× | 6,878 | 4,416 | 1.558× | 10 | 11 | 0.909× |
| Owner · Administration | 74,127 | 66,403 | 1.116× | 8,542 | 6,056 | 1.411× | 13 | 14 | 0.929× |
| Trainer · Inbox | 80,910 | 73,189 | 1.105× | 8,542 | 6,056 | 1.411× | 112 | 14 | 8.000× |
| Leader · Dashboard search | 80,910 | 73,189 | 1.105× | 8,542 | 6,056 | 1.411× | 123 | 19 | 6.474× |

### Server work per request

| Handler | p50 ms before | After | Factor | p95 ms before | After | Factor | Queries before | After | Factor |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Course | 5.079 | 4.292 | 1.183× | 6.602 | 7.056 | 0.936× | 8 | 5 | 1.600× |
| Advance a lesson | 7.483 | 5.347 | 1.399× | 11.697 | 6.451 | 1.813× | 17 | 11 | 1.545× |
| Trainer Today | 65.847 | 7.508 | 8.770× | 74.695 | 10.709 | 6.975× | 8 | 3 | 2.667× |
| Station board | 86.292 | 10.021 | 8.611× | 92.342 | 13.655 | 6.763× | 7 | 3 | 2.333× |
| Leader coverage | 159.515 | 17.499 | 9.116× | 177.132 | 26.473 | 6.691× | 107 | 4 | 26.750× |
| Inbox with unread total | 26.859 | 3.943 | 6.812× | 30.277 | 12.816 | 2.362× | 8 | 5 | 1.600× |
| Channels with unread total | 7.979 | 4.827 | 1.653× | 8.899 | 7.053 | 1.262× | 10 | 6 | 1.667× |
| Owner dashboard | 12.539 | 3.637 | 3.448× | 15.332 | 4.911 | 3.122× | 12 | 6 | 2.000× |
| Owner repeat filter | 12.502 | 3.660 | 3.416× | 15.063 | 7.326 | 2.056× | 12 | 6 | 2.000× |
| Audit export | 1.454 | 1.201 | 1.211× | 2.620 | 2.453 | 1.068× | 4 | 2 | 2.000× |

## What was measured

Both builds ran on the same Linux x86-64 laptop with an Intel Core 5 320, six logical CPUs and 7.3 GiB RAM. The runtime was Node 26.13.1, PostgreSQL 16.16 on loopback, FFmpeg and headless Chromium 158.0.8127.88. The application baseline is `4dffc5e`. Commit `45dd865` adds only the measurement script to that baseline. The optimized application is `97f3b5a`. The benchmark script and dependency lockfile are identical across runs.

For a repeat run, check out each benchmark revision in a separate worktree on the same machine. Supply `ORIENTATION_TEST_POSTGRES_URL` for a disposable local PostgreSQL instance with database creation rights. Use the same Chromium binary for both. Run `npm ci`, `npm run build` and then `node orientation/scripts/perf.mjs` one build at a time with other test jobs stopped. The script creates, migrates, seeds and drops a fresh synthetic database, generates temporary video, blocks outbound server traffic and prints aggregate JSON. Keep the local database address and any credentials out of reports.

- **Data.** Each run used 41 accounts, 99 assignments across three stations, 396 observations, 99 threads with 99 unread messages, three unread station channels and 99 training events. The 62-step course used a 481,399-byte synthetic lesson clip. The learner had reached lesson one before measurement.
- **Phone.** Five new Chromium contexts at 390 × 844 CSS pixels and DPR 2 used CDP 4× CPU throttling, 150 ms latency, 1.6 Mbit/s down and 0.75 Mbit/s up. The clock starts on navigation after successful synthetic sign-in. It excludes password entry and authentication. The useful screen is two animation frames after the Resume button appears. The script clicks it without an added delay and times the first media `playing` event from that click. The two medians describe separate intervals.
- **Screens.** Each screen used one cold, unthrottled context through network idle, at 390 × 844 for the learner and 1366 × 768 for the other roles. Requests include same-origin navigation, scripts, style sheets, data and speculative media work before interaction. Dashboard search also waits for all 99 matching links. Each fetched JS and CSS body was gzipped independently with Node to make the sizes comparable, even though baseline staging served uncompressed bytes. The table reports normalized bundle sizes. Total network traffic also includes other resources and response headers.
- **Routing.** The seeded admin role can manage staff grants but lands on the legacy course. The separate Administration measurement uses an authorized owner. The trainer lands on Today, the shift leader on Coverage and the owner on the dashboard. The inbox and dashboard search rows are additional workflows.
- **Server.** Each case used five warm-ups and 30 serial measured calls to the real handler with a signed-in session and response validation. Timings include authorization, PostgreSQL and JSON handling, excluding network, browser rendering and HTTP compression. p50 and p95 use nearest ranks 15 and 29. Counts include each client query and transaction command, including commits, and exclude statements internal to PostgreSQL functions. Counts were constant across each set of 30. Progress uses a separate pinned account, unique request IDs and real committed advances. Intervening quizzes are passed outside the timing window. Inbox and channels include their own unread totals. The owner filter is `repeat`. Export is the audit handler before client CSV formatting.

## Where the work went

1. **Coverage, Today and the board.** Coverage used to run one trainer query per assignment. The new query considers eligible trainers per station and maps them back to each assignment. Lists resolve live audience rules as a set and return only the latest effective evidence per step. Detail views still have the history. Migration 032 installs the set functions and preserves the single-row entry points. The existing indexes suffice for this fixture.
2. **Inbox and search.** Thread summaries now carry the last message time. The inbox can sort without opening every conversation. The dashboard requests authorized message bodies in pages of 128 only during search. Each page rechecks current membership. Search text stays in the browser, handoffs stay out of the index and search leaves read markers alone.
3. **Learner startup and playback.** On cold navigation, session and course loading overlap the React download. Password sign-in and activation use the same preparation on an open page. The authenticated route selects the video player, legacy course or staff screen. Resume can prepare the reached clip in a detached video element and reuse it once. It drops unused preloads after 30 seconds or on exit, skips metadata on hidden and data-saving pages, and renews stale grants. The existing neutral poster, captions, transcript fallback and five-minute maximum grant lifetime remain in place. The player does less work on progress updates.
4. **Owner, course and advance.** Owner counts and filters share one grouped read path for current assignments and historical identities. Session, login and live roles share a read. Only immutable, hash-checked version content is reused in server memory. Progress still locks the account, rechecks the pin and command history, and commits each new record once.
5. **Delivery.** Only content-hashed assets get long-lived caching. Staging negotiates gzip for compressible text and JSON, supports static validators and retains private, no-store handling for the orientation shell and API. Signed objects bypass static compression and caching. Manager styles load only where needed. The learner gzip ceiling drops from 80,000 to 72,000 bytes and counts the selected player and its dependencies.

## Limits and tradeoffs

- The target was 100×. The phone still pays for navigation, React, network latency, video transfer and decoding. On the simulated downlink the 481,399-byte clip alone would take about 2.4 seconds to transfer in full. Playback can start sooner through buffering and overlap. Metadata preload can use data even when someone leaves Resume without tapping.
- The smaller bundles use more individual files on some cold paths. The learner count also includes early clip authorization and media work. A smaller transfer or a faster screen can therefore have more requests. Warm-cache benefits were not timed.
- The lists still authorize and serialize every visible record. Search still reads all authorized messages when used, in bounded pages. Progress still serializes writes. The already small audit export includes authorization, ordering and serialization. Millisecond-scale differences and the 29th of 30 samples are sensitive to local scheduling.
- This is a controlled synthetic comparison. It does not measure deployment, real signed storage, production data volume, concurrent traffic or physical phone behavior. Check the forward migration before rolling out the new handlers. Browser policies may limit preloading or autoplay. Existing transcript and manual playback fallbacks remain available.

## Behavior checks

On a populated synthetic database, 31 read responses from the previous handlers matched their post-migration equivalents after excluding the new inbox message timestamp. The comparison covered session state, Today, board, coverage, inbox, channels, course, every owner filter and audit data across the applicable roles. Replaying a progress command written before migration returned the same result afterward.

Seven 390 px screenshots matched pixel for pixel across builds using the same fixture. These covered Resume, Stories paused at the same frame, Today, Coverage, Inbox, Owner and Administration. This checks the rendered screens in Chromium only.
