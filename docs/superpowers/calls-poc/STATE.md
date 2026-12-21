# Calls: proof of concept, state on 2026-12-21

Branch `poc/calls`, worktree `eigen-wt/calls-poc`, cut from local `develop` at af83d1cd2d. Nothing is pushed or merged. The spec is `docs/proposals/PROPOSAL_VIDEO_CALLS.md`, which this branch doesn't change.

## Run it

- `scripts/calls-poc/start.sh` starts everything on http://localhost:3010 and seeds an empty server once. `start.sh --build` builds every app first, `start.sh --build meet docs` only those. Running it again restarts the API and keeps a call going.
- `scripts/calls-poc/stop.sh` stops it and keeps the data.
- Data, secrets and logs are in the gitignored `.calls-poc/`. For a clean server: stop, delete `.calls-poc/stack`, start.
- Accounts: `anna@eigen.localhost` (admin), `tom@eigen.localhost`, `kim@eigen.localhost`, all with password `calls-poc-123`. Anna and Tom share the document "Budget 2027" and the chat "Anna and Tom". Kim has access to neither.
- The browser proofs are Playwright scripts in `/tmp/eigen-calls-proof`, with screenshots in `shots/`. They are not in the repo.

## What works

Proven in two or three separate browser contexts of real Chrome, with received bytes rising on every side (getStats):

- Talk in a document and in a chat, Join with faces, audio, camera, screen sharing, mute, leave, and a live level for your own microphone.
- The call goes on while the main window moves from Docs to Mail to Drive. The bar there shows faces, who speaks, mute, Show call and Leave.
- Knocking at a document or chat, with Can view and Not now. Can edit is covered by an API test only.
- Meetings: make one, copy its link, Trusted and Open, a visitor who types a name, waits and is let in, an early visitor who joins by themselves once the call starts. Restricted is covered by API tests only.
- Removing a visitor, Show a document (someone without access never reads its name), Float.
- One call per browser, with "Leave your other call and join this one?".
- An API restart during a call: the sound goes on, and a visitor who was let in reloads without knocking.
- After the last colleague leaves, the call ends for the others in about a minute.

The noes, proven in the browser and in API tests: no token for a colleague without access, none for a visitor who waits, and none after access is taken away. Someone who lost access was out after 6 seconds in the test, and at most 15 by design. LiveKit itself answers "token revoked" to the old token.

## What was not proven

- **A real microphone, camera, speaker or screen.** Camera and screen were Chrome's fake devices.
- **Microphone capture at all.** In a Chrome started from the agent's terminal, `getUserMedia({ audio: true })` never answered, not even with Chrome's fake microphone, headless or not. The proofs replace it with a generated tone, so sending and receiving sound is proven and opening a microphone is not. The cause is unknown; a macOS permission question that nobody could answer is a guess. Sharing a screen with its sound hung the same way, so that is unproven too.
- Safari, Firefox, phones, and two computers. LiveKit announces 127.0.0.1, so this stack works on this Mac only. TURN is switched on but was never exercised.
- A guest account in the browser (API tests only), removing a colleague, 25 people, five or more people joining muted.
- `bun run check` was not run.

## Checks

- 20 API tests in `apps/api/src/test/call/call-access.test.ts` hold the access rules, against a stand-in for LiveKit. The link route and Home tests pass.
- Every workspace typechecks, and biome, `check-standards` and `check-home-imports` are clean.
- UI: 1806 of 1807 passed; the calendar import dialog timed out on the loaded Mac and passes alone. Mail: all 258. Lib: all 1418 under `src/test/core`, the folder with this branch's lib code. A lib run of everything without the suite's `--isolate` flag had 31 failures, all in `src/test/core` files that pass with it.

## Where the proposal was wrong or incomplete

1. **"Show call" can't always find the window.** A browser lets a page find a named window only from the tab that opened it, or one related to it. From another tab, Show call opens a second window, which takes the call over: it works, but the sound drops for a moment. The proposal reads as if the bar can always bring the window forward.
2. **An open permission question can end your own call.** The window must keep asking the API while the browser waits for "Allow microphone", or it counts as silent and is put out after 45 seconds. The proposal doesn't mention it. Fixed here by not waiting for the microphone.
3. **A dropped connection and a running question must not both ask.** When access is lost LiveKit drops the window while its question is still on its way. The first version then asked twice and showed "Ask to join" instead of "You are no longer in this call".
4. **Plain http allows six connections per host in a browser,** and every Eigen tab holds one for its event stream. The call window has none, as the proposal says, but on this stack about six Eigen tabs in one browser will still stall. Production uses HTTP/2.
5. **The tooltip "everyone this document is shared with"** is wrong in a chat. It says "this" here.

Checked and right: `revoke_token_ts` one second ahead, and forwarding only `/livekit/rtc*`.

## Shortcuts

- LiveKit's settings, the Caddy route and the env names (`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`) are the POC's; there is no `calls` Compose profile and no setup step. `docker/caddy/site.Caddyfile` changed on this branch: the `/livekit/rtc*` route, Meet, and the camera only under `/meet/`.
- Not built: team calls, ringing, temporary messages, a dot in Drive and in the chat list, turning knocking off, Ask for access on a shown document, Rename apart from the edit form, team Meetings on Meet's start page (the API has them).
- The call window has no microphone and camera check the first time; it joins at once, and the devices are in a menu.
- `calls.db` is not in backups and does not count toward storage.
- Meet is missing from the command palette.
- The knock wakes the window through LiveKit, but nothing outside the call hears of it.
- Removing someone from a document's call is refused: take away their access in Share.
- An API restart forgets who was removed, as the proposal accepts.
- Meet has no UI tests.

## Decisions

- One address, http://localhost:3010: the API already trusts that port in dev, and the other session's ports stay free.
- The API runs on the Mac, since SQLite and Docker Desktop's mounts don't mix. Only Caddy and LiveKit are containers.
- `ReaderAccess` got a `byName` field, which the proposal's rule needs. `live` also counts people with an edit link.
- The access question is one relay call to the owner's Home (`drive:call-access`), beside `drive:members` and `call:meeting`.
- Meet is not in the static app list: `useEnabledApps` adds it when the server has calls.
- `linkAuth` is now also on the ask route, so the test that lists every route without a login names it.
- `livekit-client` 2.26.3 brings a peer dependency, `@types/dom-mediacapture-record`, and 14 packages in all. Only `apps/meet` uses it.
