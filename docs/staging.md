# Orientation staging

Staging runs the real orientation handler (`api/orientation.js`) on one machine, against a
private Postgres 16 database holding synthetic people and a synthetic course. Nothing in
staging is real: every address is `@example.invalid`, the course has the real course's
shape (42 lessons, 18 questions, one acknowledgment) and none of its text, and no message
is ever sent.

## What keeps it isolated

- **Its own database, reachable only on this machine.** `staging:up` creates a Postgres 16
  cluster that listens on a Unix socket only (no TCP), in a staging home outside the
  checkout. A database it creates is marked `staging` in `orientation.environment`. It
  never marks a database it did not create.
- **No fallback variables.** Every staging command refuses to start while `DATABASE_URL`,
  `POSTGRES_URL` or `VERCEL_ENV` is set, and reads the database only from
  `ORIENTATION_DATABASE_URL` in the staging settings file.
- **No outbound network.** The staging server blocks every connection that is not to this
  machine before a DNS lookup or a byte leaves, and counts the attempts.
- **No mail.** A staging mail worker uses staging's own synthetic key (the restaurant's
  worker key is refused) and writes each would-be invitation to `staging.mail_sink`:
  template, job id, audience, recipient person id and link path, with the setup token
  replaced by `[redacted]`. A check constraint refuses any link that still carries a token.
- **Role sign-in only in staging.** The `stagingLogin` and `sink` ops exist only when
  `ORIENTATION_STAGING=1` is set outside production **and** the database is marked
  `staging`. Anywhere else they answer `405 Unsupported request.`, like any unknown op.
- **Staging tables stay out of production.** `staging.role_logins` and `staging.mail_sink`
  are created by the seed, never by a numbered migration.

## First run

Needs Node 20 or later, Postgres 16 server binaries (Debian: `postgresql-16`, default path
`/usr/lib/postgresql/16/bin`) and, for generated video clips, `ffmpeg`.

```sh
npm ci
npm run build             # staging serves the built public/ directory
npm run staging:up        # cluster, database, staging marker and the settings file
npm run staging:migrate   # npm run db:migrate with staging settings
npm run staging:seed      # npm run db:seed with staging settings; safe to run again
npm run staging:start     # http://127.0.0.1:8787/
```

`staging:up`, `staging:migrate` and `staging:seed` can be rerun at any time. A second
seed writes nothing. After a machine restart, `staging:up` starts the stopped cluster.

After entering the reviewer passcode, the landing page at `/` lists the staging roles. Choosing one signs you in as that synthetic
person and opens orientation. Signed out, every API call other than `state` answers 401.

To expose staging beyond the machine, start it with `HOST=0.0.0.0` behind an authenticated
proxy, and set `ORIENTATION_STAGING_PUBLIC_ORIGIN` to the proxy's https origin. POSTs whose
`Origin` is exactly that origin are accepted; the handler refuses every other cross-origin
POST. Without it, the server falls back to `X-Forwarded-Host` and `X-Forwarded-Proto`.

## Seeded people

| Role | Address | Access |
|---|---|---|
| Owner | `owner@example.invalid` | Manager account, owner grant |
| Admin | `admin@example.invalid` | Admin grant, no roster |
| Shift leader | `riley@example.invalid` | Shift leader, front of house |
| Trainer | `alex@example.invalid` | Trainer, front of house |
| Trainer | `jo@example.invalid` | Trainer, front of house |
| Unrelated trainer | `sam@example.invalid` | Trainer, kitchen |
| Learner | `maya@example.invalid` | Learner, pinned to the synthetic video course (or the private course, when loaded) |
| Course reviewer | `casey@example.invalid` | Learner pinned to no course version, so the owner can assign one (a draft, say) and walk it |

Scope keys are placeholders until D3 imports the station board. D3 and D5 add their own
seed steps.

## Redeploy and reset

On the staging host, two commands keep hosted staging current and clean. Both restart the
server in its tmux session with the same start command the hosted service runs, and neither
reads or prints the reviewer passcode.

```sh
bash staging/redeploy.sh  # fetch the branch, npm ci, build, staging:up, migrate, seed, restart
npm run staging:reset     # drop and recreate the staging database, migrate, seed, reload the private course, restart
```

`redeploy.sh` refuses a checkout with local changes, checks out the branch head detached
(`ORIENTATION_STAGING_BRANCH`, default `release/od1-20261217-015255`) and ends by confirming
that `HEAD` equals the fetched head. `staging:up` keeps the existing `staging.env`, so the
passcode survives every redeploy.

`staging:reset` drops only the database `staging:up` made, and only when it is marked
`staging`. It reloads the private course with `scripts/load-private-course.mjs` (counts only)
when the unpacked source is at `ORIENTATION_STAGING_PRIVATE_COURSE` (default
`$ORIENTATION_STAGING_HOME/private-course`, outside the checkout); without it, only the
synthetic courses are seeded. Synthetic clips already in the object store are reused, so a
reset takes seconds.

Both read these optional settings:

| Name | Default |
|---|---|
| `ORIENTATION_STAGING_TMUX` | `svc-8787` |
| `ORIENTATION_STAGING_START` | `$ORIENTATION_STAGING_HOME/start.sh` (the hosted service's start command) |
| `ORIENTATION_STAGING_PRIVATE_COURSE` | `$ORIENTATION_STAGING_HOME/private-course` |

## Settings

`staging:up` writes these to `staging.env` in the staging home (mode 600). Values are
synthetic and generated on this machine. Keep these settings private; share only the reviewer passcode as described below.

| Name | What it is |
|---|---|
| `ORIENTATION_STAGING` | `1`. Turns on staging-only ops, together with the database marker. |
| `ORIENTATION_DATABASE_URL` | The staging database's Unix-socket connection string. |
| `ORIENTATION_STAGING_OBJECTS` | Directory for the local object store, outside the checkout. |
| `ORIENTATION_STAGING_REVIEW_PASSCODE` | Shared reviewer gate; generated once and preserved on rerun. |
| `ORIENTATION_STAGING_SIGNING_KEY` | HMAC key for 5-minute object links. |
| `ORIENTATION_STAGING_WORKER_KEY` | Staging's synthetic mail worker key. |
| `ORIENTATION_WORKER_FINGERPRINT` | SHA-256 of the worker key. Replaces the restaurant's built-in fingerprint. |

Optional, read by `staging:up` and `staging:start`:

| Name | Default |
|---|---|
| `ORIENTATION_STAGING_HOME` | `~/.hueytown-staging` (must be outside the checkout) |
| `ORIENTATION_STAGING_PG_BIN` | `/usr/lib/postgresql/16/bin` |
| `ORIENTATION_STAGING_PG_PORT` | `5433` (the socket's port number; no TCP listener) |
| `PORT` | `8787` |
| `HOST` | `127.0.0.1` |
| `ORIENTATION_STAGING_PUBLIC_ORIGIN` | unset (the reviewer URL's https origin, when behind a proxy) |

`ORIENTATION_WORKER_FINGERPRINT` is the one new name production could read. Unset, the
restaurant's fingerprint applies exactly as before. A malformed value authorizes no worker.

## Reviewer passcode

`staging:up` generates the shared reviewer passcode in the mode-600 `staging.env`
inside `ORIENTATION_STAGING_HOME` (default `~/.hueytown-staging`). Read it privately
on the machine with `grep '^ORIENTATION_STAGING_REVIEW_PASSCODE=' "${ORIENTATION_STAGING_HOME:-$HOME/.hueytown-staging}/staging.env"`.
Share it with reviewers out of band; never post it in PRs, issues or chat logs.
To rotate it, delete that line and rerun `npm run staging:up`, then restart staging.
Rotation invalidates existing review cookies. Unlock lasts 12 hours; ten failed
attempts lock everyone out for the rest of the ten-minute window. An exposed server
refuses to start without a passcode of at least 12 characters. The gate protects
role selection, APIs and media before any data is served; production is unchanged.

## Local object store

`orientation/server/object-store.js` stores bytes under `ORIENTATION_STAGING_OBJECTS` and
hands out links that name one object and expire, by default after 300 seconds:
`put(key, bytes)`, `signedUrl(key, ttl)` and `serve(req, res, url)`. Links are signed with
HMAC-SHA256 over the method, key and expiry. A served link answers single byte ranges with
206, refuses multi-range or out-of-range requests with 416, and refuses a tampered, expired
or other-object link with 403. The seed writes generated captions and 2-second portrait
H.264 clips for every lesson. D5 serves them through the `media` op.

## Tests

`orientation/tests/harness.test.mjs` and `orientation/tests/sink.test.mjs` cover the boot,
seed idempotency, the network block, the signed-out view (D07), the staging-op refusals, the
sink and the object store. Set `ORIENTATION_TEST_POSTGRES_URL` to a throwaway Postgres 16
server to run the Postgres variants too. CI always does.
