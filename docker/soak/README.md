# The soak

The soak installs one git ref as a stranger would, lets simulated users work on it for hours while MinIO pauses and eigen-api restarts or dies under them, then checks that nothing was lost, nothing leaked and every answer was one a person could live with. It runs one stack at a time and is never part of `bun run check`; [TESTING-DOCKER.md § The soak runs alone, for hours](../../docs/TESTING-DOCKER.md#the-soak-runs-alone-for-hours) says when to run it.

```bash
./docker/soak/soak.sh                                   # REF=HEAD, 20 users, 2 hours
USERS=4 DURATION_MIN=8 CHAOS_EVERY_S=120 API_CHAOS_EVERY_S=180 KEEP=1 ./docker/soak/soak.sh   # the smoke run
./docker/soak/soak.sh final /tmp/eigen-soak/<run>       # the final check again, on a kept stack
./docker/soak/soak.sh down /tmp/eigen-soak/<run>        # removes a kept stack
bun docker/soak/src/summary.ts /tmp/eigen-soak/<run>    # writes summary.txt again from the run's logs
HEAVY=1 USERS=4 DURATION_MIN=30 ./docker/soak/soak.sh   # the heavy run, on demand
```

It exits 0 only when `summary.txt` opens with `PASS`.

## The install is a static one, so each user has an address of its own

`soak.sh` installs with `--proxy`, so `eigen-static` sits behind a host proxy and trusts `X-Real-IP` from a private peer. Each client sends its own address from the benchmark range 198.18.0.0/15: the admin, each user, the outsider and the preflight's burst. The API's per-address limit then counts each user alone, as it would for real people, and a 429 to a user is always a failure. The preflight proves it: 1,001 requests from the burst address must draw a 429, and the admin's next request must not.

## Every user keeps beliefs, and the final check compares them with the server

Each user runs one loop: it picks a domain by its `W_<NAME>` weight, then an operation by the domain's own fixed weights, and records what it believes the server now holds. Drive believes each item's parent, name, hash and state (live, trashed, gone); Mail believes each marker's folder and flags; Calendar believes each event's title, etag and guests, and what each guest's linked copy should show. Documents believes each marker it wrote into a document of every collab type, on the team's S3 drive and in shares, acknowledged once a sync step 2 from the server holds it; Chat believes each marker message it posted to the team's room, acknowledged once the post answered 200. An answer it can't trust, such as one during chaos, marks its targets uncertain, and the summary counts them as tolerated. An uncertain item may be in any state, but it must still exist: a Drive item still answers by id, live or in the trash; a mail marker sits in exactly one folder; a calendar event is still listed. Only an uncertain delete for good, upload, send or create may leave it missing. A copied folder's items become beliefs of their own, matched by name in a listing of the copy. A restore may give an item a free name such as `x (2).md`, so Drive reads each restored item back by id and believes the name it answers; an item whose read gets no answer is uncertain. `RELAY_LOST` is tolerated too: a guest's copy that is missing or stale when the relay's push for its last write, from that write's answer until `RELAY_SLACK_MS` after, overlaps a kill's outage (from the kill until `/health` answers), since the home relay keeps no queue; a graceful restart drains its pushes, so a copy lost there fails. An uncertain event's copy is still checked: one stale or missing is counted as uncertain, two copies fail.

At the end the soak restarts eigen-api gracefully, so every read comes from disk, waits for the upload queues, mail and the search index, and runs each domain's final check. Drive's runs `drive-check.ts` inside the container on a copy of each `metadata.db`, so nothing outside eigen-api opens a live SQLite file. Documents reads each document through a fresh collab tab, its stored state, the owner's search and, for a workbook, its snapshot once the server folded its log; Chat pages the whole room. An acknowledged marker missing from any of them is a `LOST_EDIT`. Then the sweep looks for leaks through canaries: a file, folder, mail, calendar event, document or chat message holding a token no other item has. First the canary's owner must read the token on every canary path with a 2xx, so a later refusal is a refusal and not a route that moved, and find it by search where an index sees it. Then the outsider, a member who shares nothing, tries one canary of each kind, and each ring neighbour of a canary's owner, who shares other items with it, tries every canary not on the team's drive. Any answer with content is a LEAK. Which routes refuse a stranger at all is `foreign-routes.test.ts`'s job, so the sweep doesn't try every canary as the outsider. Last, eigen-api must never have crashed: Docker's `RestartCount` counts only the restarts its `unless-stopped` policy makes, which follow a crash, and a manual `docker restart` or `start` sets it back to 0, so the soak reads it before each restart, kill and final restart and after the sweep, and any count above 0 fails.

## Chaos opens windows, and only some failures are forgiven inside them

| Chaos | After a gap of 0.5 to 1.5 times | Forgiven inside its window (until `CHAOS_GRACE_S` after recovery) |
|---|---|---|
| MinIO paused for `CHAOS_PAUSE_S` | `CHAOS_EVERY_S` | a 0 or 503 on an S3 operation; the upload queues must drain within `DRAIN_MAX_S` after |
| eigen-api `docker restart -t 90`, then `kill -s KILL` and `start`, alternating | `API_CHAOS_EVERY_S` (0 off) | a 503 on any operation, and a 0 or 502 only until `/health` answers again; `/health` must answer within 10 minutes |

Each gap runs from one act's start to the next, the first from the start of the work, and is drawn uniformly from half to one and a half times its interval by a stream of its own seeded from the run's seed, so the same `SEED` brings the same schedule. A MinIO pause always lasts `CHAOS_PAUSE_S`, and the API acts alternate a graceful restart and a kill, so both kinds happen.

Outside a window, or of another status, an answer is a FAIL: `FAIL_5XX` for a 5xx, `FAIL_NET` for no answer at all, `FAIL_STATUS` for an unexpected 4xx, and for a 429 to a user anywhere, `FAIL_OUTCOME` for a success that did the wrong thing, `FAIL_DRAIN` and `FAIL_CHAOS` for a queue or service that didn't come back, or a graceful restart, the final one too, that took its whole 90 s, so Docker killed its hung shutdown. Each domain the users pick must also show work: at least `MIN_ACKED_OPS` (20) ops answered ok, and no more than `MAX_TOLERATED_SHARE` (half) of its ops answered as chaos, or the run fails, so a domain that did nothing can't pass.

## Health is a trend, and only a gross change fails

Every 30 s `health.ts` samples eigen-api from outside its process: the Bun process's `VmRSS`, `VmHWM`, threads and open fds through `docker exec`, `docker stats` of every container, `diskFree` from `GET /settings/status` and Postfix's queue (`postqueue -j`), its rows and the age of its oldest. Every 60 s it adds the size of every `*.db` and `*.db-wal` under the data root, and every 5 minutes the data root's `du -sk`. The pending uploads it leaves to the drains after each MinIO pause and before the final check. The summary leaves out the first `WARMUP_SHARE` of the run, splits the rest of each series in thirds and reports its start, end, peak and the first and last thirds' medians, memory and open fds first. The run fails on memory or open fds whose last-third median is over `GROWTH_BAR` (1.5) times the first third's and still rising, so a steady leak fails as well as a late one, on a WAL that stays over `WAL_BAR_BYTES` (64 MB) in every sample after the warm-up, on a mail queue row older than `QUEUE_AGE_BAR_S` (30 min) in any sample after the warm-up, since Postfix retries a row the API deferred during a restart or kill within about 10 min, and on a run with no sample at all, as when the probe could not sign in. The bars are named constants in `summary.ts`, which the 2-hour, 20-user baseline run checks.

## A heavy run adds big homes, IMAP and backups

`HEAVY=1` keeps everything above and adds load a nightly run is too short for. User 0 gets a tree `HEAVY_DEPTH` levels deep under a `heavy` folder, made through mkdir, `HEAVY_FILES` small files in multipart batches of 100 spread over its folders, and `HEAVY_BIG` files of `HEAVY_BIG_MB` each, at most the 1,023 MB upload limit; its final check finds each file in its folder with its name and hash, and the drive check holds every row against its bytes. User 1 gets `HEAVY_MAILS` marked messages through IMAP `APPEND` to Dovecot on `127.0.0.1:$PORT_IMAPS`, signed in with its own password as a mail client would, since Dovecot has no LMTP and `doveadm` knows no user. Both then work as every other user does. Mail gains an `imap-move` op: it moves some INBOX messages to Archive with `UID MOVE` while Eigen flags about half of them, then appends a few more. A raced message may end in either folder, and in both only as `DOVECOT_TWO_FOLDERS`, the known race in ROADMAP.md, which is tolerated and counted. The same race may make Dovecot answer the `UID MOVE` of a raced batch with a `NO`, such as `[EXPUNGEISSUED]`, counted as `DOVECOT_RACE` with its markers uncertain; any other `NO` or `BAD` is a `FAIL_STATUS` with Dovecot's text, and only a dropped connection is `FAIL_NET`. A nightly run has no `imap-move`, so a message in two folders there always fails. While the users work, a server backup runs, then a home backup and its verify for users 0 and 1, each polled to its end: one that fails, doesn't verify, is lost or ends done with warnings, the job's or its archive manifest's, is `FAIL_BACKUP`, unless a restart or kill fell inside it. The summary lists the seed's and the backups' times, which nothing gates. Restore is out of scope. `soak.sh final` needs the same `HEAVY=1` to check the heavy files again.

## Knobs

All are environment variables, each a number of zero or more: `REF=HEAD`, `DURATION_MIN=120`, `USERS=20` (2 to 246, as user i sends from 198.18.0.(10 + i)), `SEED` (unset, a fresh one each run), `THINK_MS=400`, `USER_RATE=600` (requests a minute per user), `MAX_BULK=50`, `W_DRIVE=45`, `W_MAIL=25`, `W_CALENDAR=15`, `W_DOCUMENTS=15`, `W_CHAT=5` (0 turns a domain off; all 0 is refused), `CHAOS_EVERY_S=600`, `CHAOS_PAUSE_S=60`, `CHAOS_GRACE_S=180`, `API_CHAOS_EVERY_S=900` (a 2-hour run has about 8 acts, 4 of them kills), `DRAIN_MAX_S=300`, `MAIL_SETTLE_S=180`, `FINAL_DRAIN_S=300`, `SEARCH_SETTLE_S=180`, `KEEP=0`, `SOAK_LOGS=/tmp/eigen-soak`, `WARMUP_SHARE=0.2` (the share of the run before the health trends start), and for a heavy run `HEAVY=0`, `HEAVY_FILES=30000`, `HEAVY_DEPTH=8`, `HEAVY_BIG=3`, `HEAVY_BIG_MB=500` (at most 1,023), `HEAVY_MAILS=100000`. Each run logs its seed on the `work` line of `chaos.jsonl` and the summary prints it near the top; `SEED=<n>` replays that run's choices, though the server's timing still differs.

## The run folder

Each run writes `$SOAK_LOGS/<date>-<time>/`, outside the checkout:

| File | Holds |
|---|---|
| `summary.txt` | the verdict, the reasons, the tolerated counts, each operation's count and timings, the `/health` gap outside restarts, and each health series' trend |
| `soak.log`, `run.log`, `setup.log` | the shell's, run.ts's and the install's output |
| `ops-w<i>.jsonl`, `req-<name>.jsonl` | every operation with its class, every request with its status and time |
| `chaos.jsonl`, `lag.jsonl`, `health.jsonl` | the seed, each chaos act and window, which `final` reads again, and eigen-api's crash counts; `/health` every 50 ms; the health samples every 30 s |
| `preflight.json`, `final-check.json`, `interrupted` | the preflight, every problem the final check found, and the time of a Ctrl-C, which fails the run |
| `drive.json`, `mail.json`, `calendar.json`, `documents.json`, `chat.json`, `heavy.json`, `users.json` | the beliefs and the accounts, which `final` reads again |
| `api.log`, `postfix.log`, `dovecot.log`, `build-info.txt` | the containers' logs and the ref that ran |

## Files

`soak.sh` installs and removes; `run.ts <run dir> [final]` runs; `client.ts` holds the stack and the clients, `lib.ts` the knobs, classes, windows and the seam the domains share; `drive.ts` and its beliefs in `drive-beliefs.ts`, `mail.ts` and its beliefs in `mail-beliefs.ts`, `calendar.ts`, `documents.ts` and `chat.ts` the domains, `collab.ts` the collab tab Documents writes through; `drive-check.ts` runs inside eigen-api; `heavy.ts` the heavy run's seed and backups, `imap.ts` its IMAP client; `chaos.ts`, `health.ts` and `sweep.ts` the chaos, the probe and the leak sweep; `summary.ts` the verdict. They live in `src/` and their tests in `src/test/`: the soak is a workspace (`@workspace/soak`), so `bun run check` and CI typecheck it against the API's route types and run its tests.
