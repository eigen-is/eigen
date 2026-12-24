---
name: verify-in-browser
description: Use when a change must be proven in the running Eigen dev app rather than only in tests: driving it headless with Playwright or Chrome, taking and reading screenshots, pixel-gating a refactor, creating a throwaway test user or injecting an auth cookie, uploading and converting real documents, verifying on mobile viewports or touch, or whenever you start, check or stop the dev stack (API on :8000, vite apps). Also use when the dev app shows a blank page, a spinner that never ends, a `SQLITE_IOERR_VNODE` or `useContext` of null crash during verification.
---

# Verify in the browser

How an agent proves a change works in the real product, against real documents with a throwaway test user; the test-user and upload conventions apply to manual checks too. In a program this is step 7 of the [orchestrate skill](../orchestrate/SKILL.md).

## The dev stack

- **Check what runs first**, so you can restore it afterwards: `lsof -nP -iTCP:8000 -sTCP:LISTEN`, `lsof -nP -iTCP:<app port>` (it shows both address families) and `pgrep -f "bun --filter"`. Run them unsandboxed: inside the sandbox `lsof` and `curl` don't see `:8000`, and a running API looks down. A port says nothing about the code it serves: another session may run its API from a worktree on another branch, which refuses your branch's new request shapes with a validation error (a toast "Expected string"). Check the checkout with `lsof -a -p <pid> -d cwd`.
- **Check the load** before a headless run and at the first unexplained timeout: `uptime` and `ps -Ao pid,ppid,pcpu,rss,etime,command -r | head`. An eigen vite with ppid 1 is an orphan from an earlier `bun run serve`: kill it. Name any non-eigen process using a lot of CPU to the user. A page that hangs only headless on a busy machine is not an app bug: ask the user to look in their own browser before you debug it.
- **One stack, stopped when you're done.** You may stop and restart the local eigen dev servers; restore what ran before and stop what you started. A second API on the same data dir exits on the instance lock (`Another Eigen API process is already using the data dir`), but vite still double-binds, and the lock stops at one kernel: never run a Docker container on the same `data/` as a host API, since both would write and corrupt the databases.
- **The API runs unsandboxed.** Under the macOS sandbox SQLite WAL locking fails with `SQLITE_IOERR_VNODE` ("disk I/O error"), sometimes only on a cold reopen minutes later, once files carry `com.apple.provenance`. Symptoms: boards and docs stuck on the spinner, `[Drive] Failed to init mount` in the API log, 500s on drive routes, sessions that vanish after a restart. `run_in_background` keeps the sandbox even with `dangerouslyDisableSandbox: true`, so launch detached from a foreground Bash call with `dangerouslyDisableSandbox: true`: `nohup bun --filter '@apps/api' --filter './apps/<app>' dev > <scratch>/devserver.log 2>&1 & disown` (the pair the root `serve:<app>` scripts run).
- **Stopping**: by port or pid, not TaskStop, and eigen paths only (a broad `pkill -f node_modules/.bin/vite` kills other projects' vites). In zsh `kill $PIDS` silently does nothing; pipe through `xargs kill`.
- **Two fleets on one port.** A second `bun run serve` doesn't fail with EADDRINUSE: one vite binds `127.0.0.1:3000`, the other `[::1]:3000`, and `localhost` lands on either per connection. Both write `apps/<app>/node_modules/.vite/deps`, so a page mixes two optimizer generations and two React instances, and the lazy TanStack Router devtools crash with `Cannot read properties of null (reading 'useContext')`. Signature: a stack trace mixing hashed chunk names without `?v=` and dep URLs with `?v=`, or one page's optimized deps carrying different `?v=` hashes. Fix: stop every fleet (both address families, stale worktree vites on spare ports, orphaned APIs on 8000), `rm -rf apps/*/node_modules/.vite`, start one.
- **Ports and base paths**: the dev ports are `APP_PORTS` in `vite.shared.config.ts` (index 3000, mail 3001, drive 3002, …, sheets 3013, vector 3014; API 8000). An app serves under its name, so the sheets editor is `localhost:3013/sheets/sheet/<ownerId>/<mountId>/<pathId>`.

## A stack beside the user's

Use your own when the running server serves another branch, or a pixel-gate baseline must run while implementation continues.

- **Only a vite**: `cd <worktree>/apps/<app> && bunx vite --port 3999` from a git worktree, against the user's API.
- **A whole stack** (vites on 36xx, an API on 86xx): the API needs `EIGEN_API_PORT` and its own `EIGEN_DATA_ROOT` one level down, `/tmp/<name>/data`. Backups default to the data root's sibling `backups/`, so a `/tmp/<name>-data` stack shares `/tmp/backups` with every other one, lists their archives and wipes their `.staging` when it boots. Each vite needs `--port N --strictPort`, `VITE_API_HOST` and the `VITE_APP_*_URL` values set to the 86xx and 36xx addresses.
- **CORS, sign-in and writes**: in dev the API trusts only `localhost` without a port and `localhost:3000` to `localhost:3014`, beside the address it is served on (`getTrustedOrigins`). From any other port it answers 403 "Only a page of this server may do this" to every write and every collab WebSocket, with CORS off too. So run the vite of an app that writes or opens a document on a port in that range that the user's stack leaves free. For a pass that only reads, launch the browser with CORS off: `chromium.launchPersistentContext('/tmp/<name>-profile', { channel: 'chrome', headless: true, args: ['--disable-web-security'] })`, sign in with curl and `Origin: http://localhost:3014`, and inject the cookie. Don't shim `Access-Control-Allow-Origin` through Playwright route interception: it stalls vite's module graph mid-load (blank page, no error).

## Test users and auth

- **Creating users**: the public `POST /auth/sign-up/email` returns 403 (self-registration is off). Create test users server-side with `auth.api.signUpEmail` (see `apps/api/src/test/setup.ts`) or the admin Users page, then `POST /auth/sign-in/email` for the `better-auth.session_token` cookie. A scripted member or admin is made as an admin with `POST /settings/users` (`{ name, email, password, role }`), and a role changed with `PUT /settings/user/:userId/role`; `/auth/admin/*` is gone.
- **Convention**: one throwaway account per task, `<task>-verify@<MAIL_DOMAIN>` with password `<account>-password-123`, since sign-up refuses an address outside the server's own domain (`MAIL_DOMAIN` in `.env`, else `.env.development`). Older accounts are at `eigen.test` (`cycle8-verify@eigen.test` / `cycle8-verify@eigen.test-password-123`). Never verify in a real user's drive. Keep documents that are useful reproducers; trash the rest (`POST /drive/:owner/:mount/path/delete` with body `{ "ids": [...] }`, a soft delete).
- **Cookie injection**: cookies are host-scoped, not port-scoped, so a cookie from `:8000` authenticates every app port: `context.addCookies([{ name: 'better-auth.session_token', value, domain: 'localhost', path: '/' }])`. A release Docker install, such as a harness install, names it `__Secure-better-auth.session_token`, even over http.

## Driving the apps headless

- **Setup**: `bun add playwright` in a `/tmp` work dir; `chromium.launch({ channel: 'chrome' })` uses the system Chrome, with no browser download.
- **Launch native on Apple silicon**: an agent's shell may run under Rosetta (`sysctl -n sysctl.proc_translated` prints 1), and the Chrome it launches then runs as translated x86_64, about ten times slower. Run the script as `arch -arm64 /bin/zsh -c 'bun run.ts'`.
- **Patience**: a cold first load takes 15–20 s with one vite auto-reload (code-split routes discover deps late), a first heavy render (a sheets workbook) 20–60 s. Poll for the element (`canvas`), then settle a few seconds. Remove the TanStack Router devtools button from the DOM before clicking near it, as it can intercept clicks.
- **Stale-HMR crash** on long-running dev servers: the vite client may re-import `main.tsx?t=<ts>`, and the second `createRoot` and a fatal `removeChild` NotFoundError blank the app. For a one-off, `page.route(/src\/main\.tsx\?t=/, r => r.fulfill({ body: 'export {};', contentType: 'application/javascript' }))` and reload. While another process keeps writing repo files (a parallel agent, the lint hook), every write blanks the app again and a restart doesn't help: in `page.addInitScript`, replace `window.WebSocket` with a wrapper that returns an inert, already-closed stub when the subprotocols include `vite-hmr` and defers to the native constructor otherwise. The collab socket and SSE on `:8000` stay untouched.
- **A headless time on a loaded machine says nothing**: a workbook that took 55 to 124 s there opens in 2 s in a real Chrome. Time it in a real browser before you act on it.
- **Headless traps**: Radix animations hang, so inject `*{animation-duration:0s}`. An empty `<svg><g>` counts as hidden, so wait with `state: 'attached'`. `setPointerCapture` throws on a synthetic pointerId, so shim it in the page.
- **Dark mode** is `localStorage['eigen-theme'] = 'dark'`, set before the page loads. `prefers-color-scheme` applies only while the theme is `system`, and a theme saved in the Space app's settings comes from the server and overrides both.
- **A harness install over HTTPS** refuses sign-in from `https://localhost:<harness port>` (403), since the Origin must be exactly `https://localhost`: launch Chrome with `--host-resolver-rules="MAP localhost:443 127.0.0.1:<port>"` and open `https://localhost`. To drive a harness scratch install, use the helpers in `docker/probe-lib.sh` (`scratch_init`, `new_install`, `run_setup`, `stack_up`) with `HARNESS_KEEP=1`, which leaves it running when the script exits.

## Uploading and converting real documents

- `GET /drive/:owner/default/root` returns the root pathId.
- `POST /drive/:owner/:mount/file/:parentId` (multipart, field `file`) uploads.
- `POST /drive/:owner/:mount/file/:pathId/convert/eigensheets` (and peers) converts, and answers `{ path, summary }`.
- Real benchmark files never enter git; stage them under `/tmp`.

## Verdicts come from pixels

- **Screenshot every relevant state and read the screenshots**: data-shape assertions alone miss rendering bugs.
- **Behavioral probes beat static shots**: scroll (frozen panes), click (menus, dropdowns, buttons), type and reload (persistence).
- **Compare against a baseline**: the previous cycle's screenshots, or for round-trips the original document side by side. Pixelmatch for objectivity, eyes for judgment; read flagged regions at zoom.
- **Every storage backend the feature touches**, from the first pass: a local MinIO for S3 (`scripts/s3-local/`). The suite's fakes never preflight CORS, idle a queue or surface a real client's errors.
- **Data pipelines** verify as closed round-trips with feature counts. **Output for external software** (xlsx, ics, eml, tar) is opened in the real consumer (Excel, Google Sheets, a mail client): a valid file can still be mishandled there.
- **Pixel gates are for render paths.** A refactor of a render path (sheet canvas, export and preview renderers, layout CSS), where a wrong pixel is the failure and no test asserts it, is gated: baseline screenshots before, re-capture after, every decoded pixel identical or it doesn't merge (not the PNG bytes: Chrome can encode the same pixels differently), with baseline determinism proven by a double pre-capture. Each capture serializes the session (nothing may edit the tree meanwhile) and costs minutes, so a type-only or string-only refactor gets tests, typecheck and one behavioral probe instead.

## Mobile and touch

Screenshot at 390×844 and 360×800, with behavioral probes (tap, long-press, scroll, reload). Page-level overflow probes report 0 on portalled layers and `overflow:hidden` clips, so read the pixels. Long-press needs real CDP touch synthesis. The seeded `mobile-audit@eigen.is` account follows the password convention and signs in by cookie injection.

## Sheet editor

- Tab bar: `.app-statusbar`, items `div[tabindex="0"]:not(.hidden)`; click to switch (about 5 s render for big sheets).
- Canvas cell clicks need the header offsets (+46 px x, +20 px y); the name box confirms which cell was hit.
- The hyperlink preview card opens on hover (`onMouseMove`), not mousedown. For non-http navigation (`mailto:`), assert with an injected `window.open` spy, as headless popups are unreliable there.
