# Testing

> **TLDR:** Every workspace keeps its tests in `<workspace>/src/test/`. API tests drive the real Elysia app in process through `app.handle()` and Eden Treaty, with no HTTP server, and each API test file boots its own server in its own temp data dir, so CI and `bun run check` run the suite on parallel workers. `bun run test` runs the tests, `bun run check` everything CI checks, and the Docker harnesses in `docker/` prove the install, update and release path.

Read this before your first test in an area, a CI change or a release tag. What a test is for, which kind to write and the steps are in the [write-tests skill](../.claude/skills/write-tests/SKILL.md); this doc holds the rules and the reasons. A test passes or fails because of the code, never because of timing or what ran before it. The surprises: [a module mock outlives its test](#a-module-mock-lasts-for-the-rest-of-its-file), and [a release publishes only images its gates tested](#a-release-publishes-only-the-images-its-gates-tested).

Two gates are read only when they apply: before a change to the xlsx, docx or pptx writer, [EXPORT.md § Each Office writer has a corpus round-trip gate](EXPORT.md#each-office-writer-has-a-corpus-round-trip-gate); before you run a script in `docker/` or change the launcher, `apps/api/src/cli/configure.ts`, a Compose file or a Caddyfile, [TESTING-DOCKER.md](TESTING-DOCKER.md).

## Every test lives in its workspace's `src/test/`

A module's test mirrors its path (`packages/lib/src/vector/snap.ts` → `packages/lib/src/test/vector/snap.test.ts`). An end-to-end feature test, most of the API suite, gets a feature folder such as `apps/api/src/test/mail/`. Shared harness files and `fixtures/` sit at the `src/test/` root. Grep the tree before you assume an area is untested.

`bun scripts/check-test-layout.ts` fails on a test file outside `<workspace>/src/test/` and on a workspace with tests but no `test` script, which `bun --filter '*' test` silently skips. Add the script with the first test, not before: `bun test` exits 1 when it finds no test files.

A fix or feature in an app ships with a test in that app, at the contract level: what the user clicks and what the app then shows or sends. An app without a runner gets a `test` script and `happy-dom` in its devDependencies, its tests calling `installHappyDom()` from `@workspace/ui/test/happy-dom` as `apps/docs` does. This `happy-dom` is approved for every app; any other new package still needs the owner's yes.

## One API test file runs from `apps/api` with the preload

Set up the checkout first ([CONTRIBUTING.md § Setting up your development environment](CONTRIBUTING.md#setting-up-your-development-environment)). `bun run test` runs every workspace's `test` script; `bun run test:api` and `bun run test:sheet` run one. One file, filtered by name:

```bash
cd apps/api && bun test --preload ./src/test/preload.ts ./src/test/drive/drive.test.ts -t "rename"
```

Without the preload, a file that imports `../lib` before `../setup` opens the checkout's own data root and every test fails with `Setup already completed`. From the repo root, Bun loads the root `.env`, whose settings (`PRODUCTION` among them) change what the server answers. The API's `test` script takes no path argument, so no stray test file silently never runs.

`bun test` reads an unknown flag's value as a name filter: `--concurrency 1` runs only tests whose name holds "1". After changing a test command, check that the test count didn't drop.

## Every API test meets a seven-point checklist

The checklist never costs a test: one that matters but cannot meet a point stays, with a named exception such as the slow gate or a probed platform skip. A test is deleted only as a duplicate or because it cannot fail.

1. **Stable.** It waits for the work, never the clock: `eventually`, an SSE event or a held gate ([§ Each API test file boots its own server](#each-api-test-file-boots-its-own-server)), or a parked fault ([§ Storage faults](#storage-faults-are-parked-and-driven-never-slept-through)). A platform difference is probed, as `foldsBeyondLowerCase` in `mount-unique-name.test.ts` does, never read from `process.platform`. It passes alone, in a fresh process and in any order.
2. **Can't time out.** It fits bun's 5 s default and takes no timeout argument. One that still cannot, after its fixture is shrunk and its setup shared, moves behind `runSlow` (`test-env.ts`) with a one-line reason ([§ Slow suites](#slow-suites-run-on-ci-and-in-bun-run-check-linux-only-ones-on-linux)). A helper's deadline (`eventually`, `waitForListen`, `waitForExit`) sits under 30 s, so a stuck wait fails with its own message.
3. **Proves something.** A mutation of the code it covers turns it red: no `toBeDefined()` or `toBeTruthy()` where the value can be compared, no assertion on its own setup or a mock's answer, and a rejection read with `rejectionOf` or `statusOf` ([§ Storage faults](#storage-faults-are-parked-and-driven-never-slept-through)). A test that something did not happen awaits a fence first, a point the work must have passed, such as its SSE event, a held gate released or `eventLoopTurn()` from `lib/core`, so a mutant that does it late still turns it red.
4. **Not a duplicate.** One behaviour is pinned once, at the level its contract lives; near-identical tests become one `test.each`.
5. **Covers its domain.** Every route has a test that calls it, permission check included, and every branch of a risk seam (an ACL check, a lock, a stored format, a cross-home call, a parser of untrusted bytes) has a test that a hand-written mutant turns red.
6. **Looks like its siblings.** Shared helpers, no casts or `!`, one `describe` per contract, plain-English names. A suite that sets `process.env` calls `restoreEnvAfterEach`, and assertions count only the test's own data.
7. **Cheap.** It boots its file's server, lazily, only when it needs routes, and seeds only what it asserts on. A new bound on a cost is a count or a ratio, never milliseconds ([§ A cost is bounded](#a-cost-is-bounded-by-its-output-a-count-or-a-ratio-never-by-milliseconds)).

Gates enforce points 1 to 3, in the test files of the API and of the sheet suite alike: a file's sleeps, timeout arguments, `toBeDefined()` and `toBeTruthy()` may only go down, and no file may use `.rejects`. In every workspace's tests a file's casts, `!` and `if (!x) throw` may only go down too ([CODE-EXAMPLES.md § Standards Gates](CODE-EXAMPLES.md#standards-gates)). A file run by hand keeps bun's 5 s, so a slow test is caught where it is written; CI and `bun run check` pass `--timeout 30000` because their cores are busy.

## `bun test` runs in UTC

So a bug that only shows at local midnight passes. Run the date and sheet-engine suites once under `TZ=Europe/Amsterdam`, or set `process.env.TZ` in the test and put back `originalTz ?? 'UTC'`: deleting `TZ` switches every later test in the process to the machine's zone, and assigning `undefined` keeps the test's.

## Each API test file boots its own server

`apps/api/src/test/test-env.ts` points `EIGEN_DATA_ROOT` at a fresh `data-test/test-<pid>-<random>` dir per test file, before any module opens its SQLite files, and prunes `data-test/` by age alone, since a young dir may belong to a file another worker is running.

Setup is lazy: the setup wizard runs once per file, when a test first awaits `ensureServer()`, `getTestContext()` or `authedRequest()` (`setup.ts`). `setup.ts` has no top-level `await`: under `--isolate` an importing file would see it suspended mid-evaluation.

- A unit test that needs a setup side effect (the mail domain, the org owner, the auth schema) awaits one of those in a `beforeAll`, never counting on another file having booted the server.
- Importing `setup.ts` loads the whole app, about a second of CPU per file, so a unit test takes `eventually`, `present`, `findOrFail` and `countLoopTurns` from `wait-test-helpers.ts`, which loads no app, and the run folder `TEST_DATA_DIR` from `test-env.ts`. `present(value, what)` hands back a value the test's own setup guarantees, or fails naming `what`, in place of `if (!x) throw` and `!`. Every other workspace but `packages/math` and `packages/formula`, which import no lib, takes it from `@workspace/lib/test/present`.
- `await collectSSE(userId)` resolves once the Home is open and the listener attached. Never sleep before the action you observe.
- Background work (a fan-out, a preview regenerated while a stale one is served) is awaited with `eventually(read, what, timeoutMs, diagnostics?, intervalMs?)` (`wait-test-helpers.ts`; `diagnostics` returns text, such as a child's log, appended to the timeout error, and `intervalMs` spaces the reads when each one costs a rate-limited request), never a `for … Bun.sleep` loop. `read` answers `false` or `undefined` until the work lands, then `true` or an object; a count reads as a comparison (`> 0`), since a read that could answer 0, `''` or `null` would end the wait at once and does not compile. It polls in process, reading the module or the database, never a route, unless the route is what the test is about. A backup or control job is awaited with `waitForJob(jobId)` (`backup/backup-test-helpers.ts`). A test that asserts what callers see while the work runs holds it first: a `spyOn` on the step it calls awaits a `Promise.withResolvers` gate, released after the assertions. A fast job, such as a text preview, otherwise lands between two requests' cache checks, and the test fails on a loaded CI runner.
- A suite that sets `process.env` keys calls `restoreEnvAfterEach(keys)` (`env-test-helpers.ts`): without it a key one test sets stays set for the file's later tests.
- A test on random input draws it from `seededRandom(seed)` (`seeded-random.ts`), which gives the same numbers on every machine, and names the seed in its failure, so the case repeats. `calendar/series-move-law.test.ts` and `calendar/series-rule-law.test.ts` are the examples: each holds random saves of a series against dates the test works out itself.
- Each test makes its own folders and names, unique to the run, so a rerun or a sibling that ran first never meets its data: `crypto.randomUUID()`, and a timestamp only where the format needs one, such as a maildir file id. A user of the test's own comes from `freshUser(name)` (`setup.ts`).
- The drive and chat helpers (`driveGet`, `drivePut`, `drivePost`, `driveUpload`, `chatPost`, `chatGet`) and `addMember`/`addTeamMount` assert their answer, so a refused call fails where it happens. A test of the refusal itself sends its request with `call(user, method, path, body)`, `sendJson` (the same for a bare session token) or `authedRequest`, which answer whatever the route answers, and asserts the status. Repeat a file in fresh processes: `--rerun-each` trips the app's rate limit of 1,000 requests a minute on a large one.
- Assertions count only what the test created: a Home has data before the test writes any (the user's own card and default labels, from `Contacts.init`), and other tests add users, so `users.length === 3` breaks.

`getTestContext()` seeds Alice (the admin and org owner), Bob and Charlie, each with a session token and a typed Eden Treaty client.

## The preload clears the timers that pin a file's module graph

Each Home's idle timeout and Elysia's sucrose cache sweep are unref'd timers whose callbacks keep a finished file's whole app alive. The preload's `afterAll` clears them with `shutdownAllHomes()`, in a file that loaded the homes, and `clearSucroseCache(0)`; a `(fail) (unnamed) hook timed out` after the last file is that hook. No home opens after a shutdown, so a test that shuts the homes has a file of its own, and a test that only needs a home closed uses `evictHome`. `--isolate` needs Bun 1.4.1 or newer (`.bun-version`): older Bun leaks every finished file's globals.

A native Worker that outlives its test file crashes the parallel suite with `panic: NAPI FATAL ERROR: napi_define_properties`. Start such a job through `Mount.runInBackground`, as a thumbnail does, so `closeAllDatabases` waits for it. Never add `documentTransformRunner.close()` to the preload.

## Every package test file runs isolated, so file order doesn't matter

Every workspace runs `bun test --isolate`: each file gets a fresh global, module graph and `process.env`, so no file inherits an earlier file's module mock, stubbed prototype or `TZ`. Such a leak passes on a Mac and fails CI, since Bun orders files differently on Linux. Isolation costs up to twice the suite's time. A bare `bun test` over several files still shares one process (bunfig.toml sets no isolation), so run package suites with `bun run test` and keep each file's restores in place.

## A sheet test runs under 2 s alone, and a random law is a table of small tests

`bun run check` and CI stop a test at 30 s, and on a busy machine a sheet test ran up to 11.5 times slower than alone, so 2 s alone is what still passes. No gate times it, so time a new or changed test alone before it lands. A sheet test takes no timeout argument: one overrides the 30 s, and synchronous work runs to its end before it fails. No sheet test skips itself or waits for an environment variable.

A law holds random books and batches against a model or a second book. It is a `test.each(seedChunks(seeds, size))` (`packages/sheet/src/test/seeds.ts`), so a failure names its seeds and `-t 'seeds 25 to 49'` replays them. The seeds run from 0 and are the same everywhere. `LAW_TIMES=20` runs twenty times as many, for a hunt by hand after a change to what the law covers; a hunt found the undo of a record changed and then deleted in one step. Most of the formula engine's laws read variables of their own instead ([FORMULA.md](FORMULA.md#tests-mirror-the-source-and-laws-check-what-examples-cannot)).

The last test of a law, "the seeds above drew every case", holds what its seeds drew to floors (`DrawnCases`), about half of the real counts, so a generator that stops drawing a hard case fails. It needs the tests above it, so it fails when it runs alone or shuffled. Before you cut the seeds or change a draw, compare the counts and check that the law still kills a mutant or two: halving let several mutants through until the draw favored the rare case. A case that comes up once or twice is written out by hand as a test of its own.

## A module mock lasts for the rest of its file

`mock.module` replaces a module for every later test of the file. A partial mock leaves omitted exports `undefined`: spread a copy of the real module into it and put the copy back in `afterAll`. It must be a copy (`const real = { ...(await import('…')) }`), since `mock.module` rewrites the loaded module's exports in place. Give that `afterAll` a block body: returning the `mock.module` result makes the module's next mock not take. A mocked hook returns one object, not a fresh literal per call, or effects that depend on it re-run forever.

Never mock `createFileRoute` or a route file: the route keeps the stub for the whole file. Render the real `routeTree` with `createRouter` and `createMemoryHistory` under the providers its pages need, and mock the hooks.

Globals and the DOM:

- Restore, never delete, a global you didn't create. A file's happy-dom `Window`s share one set of element classes, so a getter stubbed on `HTMLElement.prototype` reaches every later test. A spy on a module's export is `mockRestore`d in `afterAll`.
- Load the UI after `installHappyDom()`, even to render a string: Radix picks its layout effect at load, and without a `document` its Select shows no value. A happy-dom `Window` needs a `url`, or `api.ts` throws at load.
- happy-dom lays nothing out, so a virtualized list draws no row until the test sets `clientHeight`. It runs an animation frame at once, before React has drawn: a Docs test wraps the action in `withBrowserFrames` (`apps/docs/src/test/fixtures/`), and any React test waits for async work with `waitUntil(holds, what)` (`@workspace/lib/test/wait-until`), never a fixed sleep: `bun run standards` fails on a new one in any workspace.
- A module that keeps the first DOM object it made keeps the first stub too: stub the vector text measurer through `stubCanvasMeasure` (`packages/ui/src/test/canvas-measure.ts`).
- Enter in a form field is `pressEnter(field)`, which clicks the form's first submit button, so nothing submits while it is disabled.
- A form's test renders the real form and calls `expectFormContract` (`@workspace/ui/test/form-contract`) once, then tests only what is special about that form ([FORMS.md § Each rule is tested at its shell](FORMS.md#each-rule-is-tested-at-its-shell-and-every-form-proves-it-uses-it)).
- An `await act(async …)` ends on a `setImmediate`, and on a slow runner a `setTimeout(0)` set inside it, such as `FormShell`'s deferred Mod+Enter submit, runs first. A check that must read the form before that submit's save lands holds the save with `hold` (`form-contract.ts`) and releases it after.
- An editor route's view for a visitor without a login is tested on `visitorServer` (`packages/ui/src/test/visitor-server.ts`, imported as `@workspace/ui/test/visitor-server`): a fake API that answers a visitor only on the routes a public link opens, 401s the rest and records every request, so a test can say the visitor asked for nothing more. Each editor app's `src/test/routes/visitor.test.tsx` runs its shared `editorVisitorTests`.
- A failed `toBeNull()` on an element prints its whole tree, which takes seconds: assert on labels or titles.

## A cost is bounded by its output, a count or a ratio, never by milliseconds

- A new test never bounds a cost in milliseconds: a runner's speed varies two to three times between green CI runs, and the same work costs about twice the CPU seconds on a busy machine, so the limit measures the runner too. The standards check allows each test file only the CPU-clock and `performance.now` reads it holds ([CODE-STANDARDS.md § Standards Gates](CODE-STANDARDS.md#standards-gates)), so a new one fails. It does not count `Date.now()`, whose reads are nearly all timestamps and deadlines, so a bound on that clock is caught by review. The older time bounds, such as those that hold `ical.js` and the formula engine's products, stay until someone gives them a count or a ratio, and each file's allowance falls with them.
- A cost the output shows is asserted on the output and needs no other bound, such as the "Chart not imported" box a work budget leaves or the 413 of a cap.
- Otherwise a count: one production keeps and hands out, such as a budget's charge, or one `countCalls` (`@workspace/lib/test/count-calls`) takes through a spy on our own function or method at the innermost loop the fix touched. Never a library's prototype, such as ical.js's: its private paths bypass the spy. The call past the maximum throws, and the test's own `expect` on the count catches a throw the code swallowed.
- Otherwise a ratio: `costRatio` (`@workspace/lib/test/cost-ratio`) runs the guarded work and a baseline in alternating turns in one process and divides each side's fastest thread-CPU reading, so a collector pause fails nothing. The baseline is an honest input of the same size, or the same work at a fraction of n where the old cost is strongly super-linear. The bound sits at the geometric middle of the clean and the regressed ratio, which lie at least nine times apart. That margin is for the runner: with four test processes on a GitHub runner's four cores, one test's clean ratio varies up to 2.3 times between runs.
- `costRatio` throws on a baseline under 10 ms of thread CPU, and an idle or faster machine reads less than a loaded one, so a baseline reads at least 30 ms on a developer's machine.
- A hang guard runs in a child that is killed at a deadline, as `importInChild` in `apps/api/src/test/import/doc/docx/limits.test.ts` does, or against a work budget that throws: a test's timeout does not interrupt synchronous work, which hangs the worker.
- Functional assertions come before any measured one, so a failed bound still shows whether the output held.
- A deadline test bounds no cost and keeps its clock: the code's own timer runs on a faked clock or behind a held gate, and a real-clock upper bound stays only where the section sleeps rather than computes.
- A memory bound runs the work in a child process and reads `peakRss()` (`apps/api/src/lib/document/transform/peak-rss.ts`): on Linux a child's `maxRSS` starts at its parent's high-water mark, so CI's worker would read its own 1 GB.
- A Bun Worker sees `TMPDIR` as its process started, so a private temp dir needs a child process. A child that hands back more than 64 KB writes it with `await Bun.write(Bun.stdout, …)`: once anything reads `process.stdout` (lib0 does, so anything reaching yjs), Bun cuts a `console.log` into a pipe at 64 KB on exit.

## Slow suites run on CI and in `bun run check`, Linux-only ones on Linux

A test that can't fit bun's 5 s alone is skipped unless `runSlow` (`test-env.ts`) is true, which it is when `CI` or `EIGEN_SLOW_TESTS=1` is set. The preload then raises the default timeout to 30 s. `bun run check` sets the flag for the API suite, so only a run by hand skips these tests. The demo seeder contract test (`server/seed-demo.test.ts`) is one: run it after touching `apps/api/src/scripts/demo/` or a reader it decodes with. The docx import round trip (`import/doc/docx/round-trip.test.ts`) runs its first block of 200 random seeds locally, and all 5,000 with `runSlow`.

macOS refuses `setrlimit` for the data segment, so the transform's memory limit is tested on Linux only ([DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md#a-child-runs-under-the-machines-memory)). On a Mac, run those tests in an `oven/bun` container with a copy of the checkout and its own `bun install --frozen-lockfile`, since the Mac's `node_modules` holds macOS binaries.

## Storage faults are parked and driven, never slept through

The drive resilience suites run on doubles at the `src/test/` root, each listing what it fakes in its header. The test holds and releases every fault:

- `FaultStorage` (`fault-storage-helpers.ts`) wraps a real `LocalStorage` whose writes and `exists()` can fail, stall, hang or be parked. Hold a PUT with `parkWrites` and `waitForParked`, never `writeDelayMs` and `Bun.sleep`. A `FaultMount`'s upload queue never retries on its own (`holdUploadRetries` spies `uploadBackoffMs` to a minute, for the rest of the file): the test drives each retry with `uploadQueue.drain({ flushNow: true })`, so no backoff timer fires into a later step.
- A read fault needs `fake-s3-server.ts`: `S3Storage.read()` returns a lazy `S3File`, so a stalled GET happens inside Bun's client, out of `FaultStorage`'s sight.
- A test that waits out a storage deadline awaits `passStorageDeadline(start, held)` (`fault-storage-helpers.ts`): it fakes the clock, starts the call, runs the clock past the deadline once the fake holds the request, and gives the real clock back even when it throws. It hands the call back as `started`, and `settlesWithin` then bounds the wait. `passPutDeadline(start, held)` does the same for the upload queue's PUT deadline, so the PUT that `start` queues times out into an orphan while `parkWrites` still holds it.
- A test that the event loop stays free counts turns with `countLoopTurns` (`wait-test-helpers.ts`), never time. Work on another thread, such as `fsp.rm`, can end before the loop's next turn on a busy runner and count none, so a `spyOn` holds that call for one `eventLoopTurn()` first.
- A rejection is read one way: `rejectionOf(promise)` returns the error and `statusOf(promise)` the status of the `ApiError` (`rejection-test-helpers.ts`, which loads no app). Never `expect(...).rejects`: for a promise that settles after an event-loop turn, such as a backup, a restore or a storage read of 2 MiB or more, Bun sleeps there until the next timer fires, often past the test's timeout. A synchronous throw, such as a parser's refusal, stays `expect(() => …).toThrow`.
- The CalDAV and CardDAV stores keep their truth in a BLOB and need no double: `breakTransaction(domain)` (`db-test-helpers.ts`) throws inside the transaction, and the test asserts the previous bytes and projection survived.

`home-test-helpers.ts` is the one fake-Home harness: `openTestHome(create, dir, user)` builds a domain class such as `Contacts` over a temp directory without a booted app, and its `reopen()` simulates a restart.

## CI

`.github/workflows/check.yml` runs on a push to `main`, `develop`, `release-*` or `ci-*` (for work on the workflow itself) and on a pull request to `main` or `develop`. Its jobs run side by side:

- `checks`: the gates of `bun run check`.
- `packages` and `apps`: every other suite but the API's, formula's and sheet's, the packages (`@workspace/*`) one after another in dependency order and the apps (`@apps/*`) all together, each on a runner of its own. In one job the apps waited for the packages.
- `formula`: the formula suite on its own runner. Together with the sheet suite in `checks` it took that job past its 10 minutes.
- `sheet 1/3` to `sheet 3/3`: the sheet suite in three shards, one file at a time each, balanced by the per-file times in `packages/sheet/src/test/timings.json`. On one runner it took 10.5 minutes, and two suites side by side on one runner fail the tests that time a run.
- `api 1/3` to `api 3/3`: the API suite in three shards of four isolated workers each, in the one shuffled order of `--randomize --seed=11`, balanced by the per-file times in `apps/api/src/test/timings.json`. Only these install the PDF engine.
- `api-files` and `sheet-files` fail unless a suite's shards together ran every one of its test files.
- `launcher dash`, `launcher busybox` and `launcher host` run `docker/test-launcher.sh` under one shell each (`LAUNCHER_SHELLS`); the three in one job took about 8 minutes.
- `cli` runs `docker/test-cli.sh` on a built install, with the checks that Docker Desktop's file share skips on a Mac.
- `host-proxies` runs `docker/test-host-proxies.sh`: a built install behind nginx, Caddy and Apache. It runs on every push, not only on a change in `docker/`, since an API change can break its probes too.

`.github/workflows/soak.yml` runs the soak ([TESTING-DOCKER.md § The soak runs alone, for hours](TESTING-DOCKER.md#the-soak-runs-alone-for-hours)) on `develop` with 20 users: two hours each night at 02:17 UTC, and by hand from the Actions tab for 1 to 240 minutes. The run folder is the artifact `soak-<run id>`, kept 14 days, on every outcome; the job fails unless the summary opens with `PASS`.

`bun run check` (`scripts/check.ts`) runs the same gates and every workspace's suite locally, the API's on four isolated workers in CI's shuffled order, so a test that leans on an earlier file's or test's leftovers fails both. A fixed seed repeats its order, so it adds no flakes, but it finds only the order bugs that one order shows. It uses at most six cores, so the machine stays usable, and a step starts only while the cores it takes are free, the API suite taking one per worker, since tests that time a run or sit near the timeout fail by turns on a machine with more processes than cores. One check runs at a time per machine, whichever worktree it starts in: a second one waits on a lock file in the temp folder, because two side by side took four times as long and failed on timeouts. Every step runs to its end and the summary names each failure. It runs under `--no-env-file`, since the root `.env.development` would hand every suite `PRODUCTION` and `MAIL_DOMAIN`. The gates: dedupe, lint, typecheck, a typecheck of the repo's own `scripts/` (`scripts/tsconfig.json`, which no workspace covers), home imports, test layout, docs links (a relative link or a backtick'd `apps/`, `packages/`, `docker/` or `scripts/` path that doesn't exist), the ratcheting standards check ([CODE-STANDARDS.md § Standards Gates](CODE-STANDARDS.md#standards-gates)) and the primitives index.

`bun run test:api` runs the API files one after another in one process, each isolated in a run folder of its own, as on a worker. Without `--isolate` they would share one module graph, so one rate-limit bucket, and a file late in the run would get 429s. Still leave nothing outside the run folder: a socket at a fixed path or a stray s3 mount reaches every file.

`bun dedupe --check` fails when `bun.lock` holds two versions of a package one version could satisfy: two copies of `@codemirror/language` or of Radix's dismissable layer break at runtime without an error. Run `bun dedupe` and commit the lockfile.

- `SQLITE_IOERR_VNODE` in a sandboxed run is the sandbox: rerun outside before calling it a failure. A loaded or sleeping machine fakes timeouts: check `uptime`, run no second suite beside the check, and use `caffeinate -ims bun run check` on a Mac.
- Under `GITHUB_ACTIONS` the preload prints each worker's RSS after every file. Exit code 143 is an out-of-memory kill; `bun --filter` buffers output, so the last test in the log is not the culprit.

Refresh the timings after a batch of new API or sheet test files; each shard uploads its times as the artifact `api-shard-<i>` or `sheet-shard-<i>`. For the API (for the sheet, `sheet` and `packages/sheet`):

```bash
gh run download <run id> -p 'api-shard-*' -D /tmp/api-shards
jq -s '{version: 1, files: (map(.files) | add | to_entries | sort_by(.key) | from_entries)}' /tmp/api-shards/*/timings-*.json > apps/api/src/test/timings.json
```

## Work lands on develop, and main moves only for a release

Every change and pull request targets `develop`. `main` moves only on the owner's word, by a fast-forward (`git switch main && git merge --ff-only develop`), and a push to it publishes the `:main` images, so `:main` and the release tags carry only code the owner chose to ship. A release bumps the version and its CHANGELOG section on `develop`, fast-forwards `main` and tags `main`; `bun run release` prints the commands.

The nightly soak is read at two moments, since a red run nobody opens proves nothing: before a push to `develop`, a red latest run is told to the owner in one line with its reason, and before `main` moves, the latest run's verdict, commit and age always are; a red or missing one waits for the owner's word. `gh run list --workflow soak.yml --branch develop --limit 1` finds it, and `gh run view <id>` shows a failed run's reasons.

## A GitHub release says what changed in a few lines

`bun run release publish` posts the intro paragraph of the version's CHANGELOG section and a link to the whole section, and refuses a section with no intro. Its readers don't know Eigen yet, so it lists no bullets; the [changelog skill](../.claude/skills/changelog/SKILL.md) says how the intro reads.

## A release publishes only the images its gates tested

`.github/workflows/publish.yml` runs on a `v*` tag and a push to `main`, and fails on anything else. It builds every image for linux/amd64 and linux/arm64 under a candidate tag (`candidate-<version or main>-<platform>`), which is no version, `latest` or `main`, so the launcher refuses it.

On a tag, `docker/test-release.sh` updates the previous published release to the amd64 candidates and rolls it back, and `docker/test-boot.sh` boots the arm64 candidates. Before publishing, the workflow checks each candidate's build stamp and takes it by digest, so a candidate another run built is never published. Only when every image is built and both gates pass do the candidates become the `<version>` index, copied to `:latest` unless a newer stable release is out (a prerelease or a backport leaves `:latest` alone). A failed build or gate leaves no partial release.

- A version already published fails the gate: a release is never published twice.
- In CI the gate fails when no earlier release is published, unless none is published at all: only the first release has none to update.
- A release whose `CHANGELOG.md` lists breaking changes under its own `## [<version>]` heading fails too, since `./eigen update` refuses it on every install. Run the workflow on its tag with `breaking: true` to publish it anyway; that run fails if the release lists no breaking change.

A push to `main` runs no gates and publishes `:main`. A newer push waits for a running build and replaces a queued one, so a cancel never leaves `:main` half promoted. In CI arm64 only boots; its update and rollback are proven by the harnesses on an Apple Silicon Mac.

## Dependencies are bumped right after a release tag

Bump them and read `bun audit` right after a `v*` tag, never in the days before one, so an upstream break surfaces with weeks to fix it. Run `bun update --recursive` (a plain run updates only the root's dependencies), then `bun dedupe`. While the editor stack row in [ROADMAP.md](ROADMAP.md#every-app) is open, raise the versions in the `package.json` files by hand and run `bun install`, then `bun dedupe`, since `bun update --recursive` moves TipTap and y-tiptap too, even when you name other packages. The one exception before a tag is a security fix the owner asks for, bumped on its own.

A better-auth minor that adds a column lands with it, since better-auth refuses to boot without it ([DATABASE.md § Databases come in three kinds](DATABASE.md#databases-come-in-three-kinds)).

## See also

- [CONTRIBUTING.md](CONTRIBUTING.md): setting up a checkout and the pre-commit hook
- [DEMO_MODE.md](DEMO_MODE.md): the demo seeder that `server/seed-demo.test.ts` pins
- The [verify-in-browser skill](../.claude/skills/verify-in-browser/SKILL.md): proving a change in the running dev app
