---
name: write-tests
description: Use before adding, changing, moving or deleting any test in Eigen, in the API, an app or a package, including the test that ships with a feature or a bug fix. Also when a test is flaky, slow, times out, fails only on CI or only in some order, when choosing between a unit and an integration test, or when a test needs a wait, a mock, a fixture or a helper.
---

# Write tests

## What a test is for

A test fails when something a user or a client relies on breaks, and at no other time. It survives a rewrite of the code behind it, and its name says what Eigen promises.

- **Integration before unit.** Test through the door the caller uses: the API route with its real database, or the rendered form or page with a real click. One such test covers the route, the permission check, the domain class and the SQL together.
- **A unit test is for pure logic with many inputs**, such as a parser, a formula or date maths: one `test.each` table, plus one integration test that proves the logic is wired in.
- **Fast before slow.** The suite runs in every check, for everybody, so each slow test slows all development. Stay in process. Start a child process, a real document conversion or a browser only when that is the thing under test.

## The rules

They are in [TESTING.md](../../../docs/TESTING.md). Read [the seven-point checklist](../../../docs/TESTING.md#every-api-test-meets-a-seven-point-checklist) for any test: it is written for the API, but stable, proving, not a duplicate and cheap hold everywhere. Then the section for your kind of test:

- API: [Each API test file boots its own server](../../../docs/TESTING.md#each-api-test-file-boots-its-own-server)
- App or package: [A module mock lasts for the rest of its file](../../../docs/TESTING.md#a-module-mock-lasts-for-the-rest-of-its-file); a form: the [forms-and-dialogs skill](../forms-and-dialogs/SKILL.md)
- Sheet engine: [A sheet test runs under 2 s alone](../../../docs/TESTING.md#a-sheet-test-runs-under-2-s-alone-and-a-random-law-is-a-table-of-small-tests)
- Failing or slow storage: [Storage faults are parked](../../../docs/TESTING.md#storage-faults-are-parked-and-driven-never-slept-through)
- Dates: [`bun test` runs in UTC](../../../docs/TESTING.md#bun-test-runs-in-utc)
- A speed or memory limit: [A cost is bounded by its output](../../../docs/TESTING.md#a-cost-is-bounded-by-its-output-a-count-or-a-ratio-never-by-milliseconds)

## Steps

1. **Look first.** Grep for a test of the same behaviour; extend it or add a row to its `test.each`. A new route test goes in the file that covers that contract: booting the server costs each API file about 1.5 s, while a file without it runs in about 10 ms.
2. **Read two siblings and the shared helpers** at the root of the workspace's `src/test/`, and of `packages/ui` and `packages/lib`. Where a sibling breaks the checklist, follow the checklist.
3. **See it fail.** Run it before the fix, or break the line it covers, see it go red for the right reason, and put the line back.
4. **Run the file alone, then twice with `--randomize`**, except a sheet law, whose last test needs the ones before it; `bun run check` and CI test the API suite in one order only, seed 11, which misses some order bugs. A failing run prints its seed, and `--seed <n>` repeats it.

   ```bash
   cd apps/api && bun test --preload ./src/test/preload.ts ./src/test/<domain>/<file>.test.ts --randomize
   cd packages/lib && bun test ./src/test/<path>.test.ts --randomize   # any other workspace
   ```

## What the API test cleanup taught us

- **A flaky test is a bug until you know the cause**, and one was a real bug in how production opens a database. Never retry it, raise its timeout or add a sleep.
- **A slow test is usually waiting for something.** Find the wait, then shrink the fixture.
- **Order bugs come from a test that leans on another**: on data the test before it made, or on a setting, grant, active organization or `process.env` key it left behind. Each test makes what it needs, and `afterEach` puts shared state back.
- **"Nothing happened" needs a fence.** Right after the call nothing has happened yet, so the test always passes. Do a second action that leaves a trace, wait for that trace, then assert the first left none.
- **A refusal is its exact status, plus proof that nothing changed.** An empty list can be a 403 that a helper hid.
- **A test of a refusal can tell which guard refused**, by its message when two answer the same status, and a mock records who and which, such as the user and the id, not only what was done.
- **A rewritten or deleted test leaves no hole.** Break the code once and see the new version, or the duplicate that stays, go red.
- **A failing compare of happy-dom elements hangs.** `expect(elements).toEqual([])` that fails makes bun spin forever instead of failing, so the run ends at its timeout with no message. Compare `.length`, or map the elements to what the test reads first.
