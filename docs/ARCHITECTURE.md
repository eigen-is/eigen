# Architecture

> **TLDR:** The map of Eigen: where each backend, frontend and tooling concept lives and which doc explains it, then the package boundaries and the pitfalls that bit more than one domain. [AGENTS.md](../AGENTS.md) states the rules in short; [§ Package boundaries](#package-boundaries) and [§ Pitfalls](#pitfalls) give their reasons.

- The pieces. One Bun + Elysia + Drizzle API (`apps/api`) serves the Vite/React web apps in `apps/`. They share `packages/lib` (the types, hooks and logic both sides use), `packages/ui` (components) and `packages/sheet` (our fork of fortune-sheet). `packages/math` and `packages/formula` are leaf packages that import nothing from the others.
  - Imports run one way: `sheet → ui → lib`.
  - The backend uses only lib's React-free subpaths.
- Every owner has a Home: one per user, team, org or guest, with its own folder and its own SQLite databases. It loads when first needed, closes when idle, and stays open only while something holds it ([STORAGE.md](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle)).
  - Only three databases are server-wide: auth (`users3.db`), the share registry and the waitlist.
  - `:ownerId` is the second segment of every authenticated route, so a router could later pin a Home to one process.
  - Every call from one Home into another goes through `home-relay.ts`, as plain-data messages. That is the one file sharding would have to change ([SCALABILITY.md](SCALABILITY.md)).
- Drive has four layers: Route → `SharedDrive` → `Drive` → `Mount` ([§ Drive Architecture](#drive-architecture)).
  - `SharedDrive` wraps `Drive` instead of extending it, so a route can only call a method that has a permission check. `LinkDrive` is the read-only version for a visitor with a public link.
  - A Mount is a `metadata.db` table of paths over one storage backend: `local`, `local-key` or `s3`.
  - Each Eigen document is a container: a folder such as `Notes.eigendoc` that holds its own `data.db`, `comments.db`, `media/` and `versions/`. Inside it, people are named by reference and media by file name, so a copy needs no rewriting.
- Collaborative editing uses Yjs. The server passes each update to the other editors before storing it, and folds the stored updates into one snapshot once they grow large. On the client, `useCollabDoc` owns the editor's lifecycle and waits for `loaded`, never `synced` ([COLLAB.md](COLLAB.md)).
- The apps call the API through Eden Treaty, typed from the Elysia routes. Data hooks use TanStack Query with keys that always include `ownerId`. Server-sent events invalidate the cache ([SSE.md](SSE.md)), and a write updates the cached copy before it is sent. Pages are built from `ColumnLayout` and `Column`.
- Where the truth lives: for mail, the Maildir files, which Dovecot serves over IMAP; for calendar and contacts, the stored iCalendar and vCard text, with columns derived from it. CPU-heavy work runs in short-lived child processes ([DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md)).

Read the boundaries and pitfalls before your first change in an area new to you.

## Backend

Paths are under `apps/api/src/` unless they say otherwise.

| Concept | Location | What it is |
|---|---|---|
| **Home** | `lib/home/home.ts` | One instance per owner: `UserHome`, `TeamHome`, `OrgHome`, `GuestHome` ([STORAGE.md](STORAGE.md)) |
| **Domain classes** | `lib/[domain]/[domain].ts` | Each domain's business logic, called straight from the routes |
| **Routes** | `routes/[domain].ts` | Thin Elysia routers; `{auth: true}` guards a route, and `{linkAuth: true}` lets a read route answer a visitor with no login ([ACL.md](ACL.md#a-public-link-opens-a-path-to-anyone-without-a-login)) |
| **Databases** | `lib/[domain]/schema.ts`, `db-config.ts`, `lib/core/managed-database.ts` | A Drizzle schema and versioned migrations per database, opened by `ManagedDatabase` ([DATABASE.md](DATABASE.md)) |
| **Blob store** | `lib/core/blob-store.ts` | Base of the CalDAV and CardDAV stores: the blob is the truth, every column a projection ([CALENDAR.md](CALENDAR.md), [CONTACTS.md](CONTACTS.md)) |
| **Instance lock** | `instance-lock.ts`, `lib/config/data-lock.ts` | One API process per data folder, `./eigen restore` included ([DATABASE.md](DATABASE.md#one-api-process-owns-a-data-folder)) |
| **Collab storage** | `lib/collab/` | `CollabDocument`, with Yjs updates and snapshots in the container's `data.db` ([COLLAB.md](COLLAB.md)) |
| **Storage backends** | `lib/storage/` | `LocalStorage` (`local`, `local-key`) and `S3Storage`; every read has a deadline ([STORAGE.md](STORAGE.md#every-storage-read-has-a-30-s-idle-deadline)) |
| **Errors** | `lib/core/errors.ts` | `throw new ApiError(status, message)` |
| **Public routes** | `routes/public.ts` | `/p/*`, the deliberate unauthenticated surface; never add auth to one. `POST /p/users` and `GET /p/avatar/:id` answer a member's or a team's id with a name and a photo, never an address, and take no address |
| **XML reads** | `lib/core/xml.ts` | `parseXml`, the one XML reader: refuses a DOCTYPE, matches by namespace, never prefix ([WEBDAV.md](WEBDAV.md)) |
| **XML packages** | `lib/core/xml-package.ts` | `openXmlPackage`, a zip of XML parts, each parsed once under one budget ([DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md#a-packages-parts-have-a-parse-budget-before-the-memory-limit)) |
| **OOXML** | `lib/ooxml/` | What the docx, xlsx and pptx readers and writers share, apart so `export/` and `import/` never import each other (`lib/ooxml/README.md`, [EXPORT.md](EXPORT.md)) |
| **OpenDocument** | `lib/odf/` | The package, styles, text and drawings that the odt, ods and odp readers and writers share (`lib/odf/README.md`, [EXPORT.md](EXPORT.md)) |
| **Window limiter** | `lib/core/window-limiter.ts` | An in-memory sliding window per key (protocol auth failures, demo entry, access-request and assignment mail, away replies) |
| **SSE emission** | `lib/[domain]/sse-events.ts` | `home.broadcast(buildEvent(...))` ([SSE.md](SSE.md)) |
| **Notifications** | `lib/notification-center/` | `home.notify({...})` stores and broadcasts a notification, shown as a toast ([NOTIFICATION-CENTER.md](NOTIFICATION-CENTER.md), [ACTIVITY-ROWS.md](ACTIVITY-ROWS.md)) |
| **Auth** | `lib/auth/auth.ts` | better-auth over `users3.db`, which has no migrations: a new column goes into `auth-schema.ts`, the `setup.ts` DDL and `ensureAuthSchemaColumns` together, a new table into `auth-schema.ts` and `ensureAuthSchemaColumns`, or better-auth refuses to start ([DATABASE.md](DATABASE.md)) |
| **SSO** | `lib/auth/sso.ts`, `sso-providers.ts`, `routes/sso-providers.ts`, `packages/lib/src/core/settings/hooks/use-sso-providers.ts`, `apps/admin/src/routes/_auth._owner.sso.tsx`; the login side: `useSsoSignIn` (`packages/lib/src/core/auth/hooks/use-sign-in.ts`), `packages/ui/src/components/layout/pages/login-page.tsx`, `useHasPassword` (`use-security.ts`) and the before-hooks in `lib/auth/auth.ts`; SCIM: `routes/scim.ts`, `lib/user/scim.ts`, behind `EIGEN_SCIM_TOKEN` | An OIDC sign-in provider per member domain, added by the owner, and the login page's way in through it ([SSO.md](SSO.md), [SERVER-SETTINGS.md](SERVER-SETTINGS.md#the-sso-page-shows-what-the-server-returns)). Over SCIM the login system creates plain members and deactivates those it removes ([SSO.md](SSO.md#a-login-system-deactivates-the-people-it-removes-over-scim)) |
| **Ending access** | `lib/auth/auth.ts`, `lib/auth/sso.ts`, `lib/user/deactivate-user.ts`, `lib/mail/dovecot.ts` | `deleteSignIns()` ends a person's sessions, app passwords and trusted browsers. `revokeSignIns()` runs it and drops the SSO logins, and Admin's `DELETE /settings/user/:userId/sign-ins` runs it alone; `setUserActive()` sets `user.deactivatedAt` and ends the sessions, and `deactivateUser()` (`lib/user/deactivate-user.ts`), the one path that deactivates an account on the server, runs it and logs who did it, called by Admin's Deactivate and by SCIM; a restore inserts a deleted member already deactivated ([BACKUP.md](BACKUP.md#a-restore-never-grants-privilege)); the `session.create.before` hook and `verifyProtocolAuth()` refuse a deactivated account ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#deactivate-closes-every-way-in-and-keeps-everything)); each that ends access then calls `kickImap()`, which ends the open IMAP sessions on their address and on every team mailbox they are in, through doveadm. `removePassword()` keeps the app passwords, so it kicks nothing: it ends a member's password, 2FA and sessions at an SSO sign-in, or at a start ([SSO.md](SSO.md#a-member-who-signs-in-by-sso-has-no-password)). `kickTeam()` and `kickAddress()` end one team mailbox's, such as when a member leaves ([IMAP.md](IMAP.md#a-sign-out-ends-the-open-imap-sessions)). Turning 2FA on ends the account's other sessions, and a server that requires 2FA refuses a session until its account has it (`mustSetUpTwoFactor()`, [SERVER-SETTINGS.md](SERVER-SETTINGS.md#required-2fa-leaves-a-session-only-the-setup)). Space's Signed-in browsers (`use-signed-in-browsers.ts`) lists and ends one's own sessions on better-auth's routes ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#space-lists-the-signed-in-browsers-on-better-auths-routes)) |
| **Security log** | `lib/security-log/security-log.ts`, `lib/auth/security-log-hooks.ts` | One JSON line per sign-in, own change and admin action in a file per UTC day under `data/server/security-log/`, kept `security.logDays` (90 by default); `writeSecurityLog` never throws, and admins read one day through `readSecurityLogDay` on Admin's Security log page ([SECURITY-LOG.md](SECURITY-LOG.md)) |
| **Metrics** | `routes/metrics.ts`, `lib/config/metrics.ts` | `GET /metrics`, the server's state in Prometheus' text format behind `EIGEN_METRICS_TOKEN`, off without it ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#a-monitor-reads-the-status-at-metrics-behind-its-own-key)) |
| **Protocol auth** | `lib/auth/protocol-auth.ts` | `verifyProtocolAuth()`, the one login of a person over IMAP, CalDAV, CardDAV and WebDAV, with an app password only. Mail logins come in through `verifyMailLogin()`, which also opens a team mailbox with a member's app password |
| **Trusted networks** | `lib/auth/access.ts`, `trusted-networks.ts` | `requireLocalhost()` admits loopback or `TRUSTED_NETWORKS`, never a caller Caddy proxied ([MAIL.md](MAIL.md#mail-only-arrives-from-the-local-mta)) |
| **Mail lookup** | `routes/mail-lookup.ts`, `lib/mail/recipient-lookup.ts` | Postfix's socketmap on port 8001, for trusted networks only: who is behind an address on the mail domain: a person, a team's mailbox, or the members of a team whose mail is copied, and so which login may send from it ([MAIL.md](MAIL.md#postfix-asks-the-api-who-is-behind-an-address)) |
| **ACL and sharing** | `lib/drive/acl.ts`, `acl-propagation.ts`, `sharing.ts` | Per-path ACLs, additive down the tree, and who a path reaches ([ACL.md](ACL.md)) |
| **Guests** | `lib/auth/guest-auth.ts`, `lib/home/guest-home.ts` | Emailed-code sign-in into a Home with only drive and notifications ([GUEST-ACCESS.md](GUEST-ACCESS.md)) |
| **References** | `packages/lib/src/types/owner.ts`, `isReference` in `packages/lib/src/types/drive-access.ts`, `lib/user/references.ts` | How a person or a team is stored: a member's id, a guest's address or `team_` and an id, never a member's address ([IDENTITY.md](IDENTITY.md)). `parseReference` is the one grammar and `isReference` the one match; on the server `acceptReference` checks a person a request adds, `resolveReference` gives the accounts behind a stored one now. An address in data from before 0.5.0 matches only a guest with that address ([STORAGE.md](STORAGE.md#a-container-names-a-member-by-id-and-a-guest-by-address), [ACL.md](ACL.md)) |
| **Person lookup** | `routes/users.ts`, `lookUpReferences` in `lib/user/references.ts` | `POST /users/lookup`, signed in: a reference in, a member's name, photo and address, a former member's name, a team's name or an address as itself out, never who holds an address now. A visitor gets only the public route by id ([§ Frontend](#frontend), **Who a person is**) |
| **Organization and teams** | `lib/org/`, `lib/team/` | One organization per server; teams are flat ACL groups that own a `TeamHome` ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md)) |
| **WebDAV** | `lib/webdav/` | RFC 4918 over Drive mounts ([WEBDAV.md](WEBDAV.md)) |
| **CardDAV** | `lib/carddav/`, `lib/vcard/` | RFC 6352; a card's vCard bytes are the truth ([CARDDAV.md](CARDDAV.md), [CONTACTS.md](CONTACTS.md)) |
| **CalDAV** | `lib/caldav/`, `lib/ical/` | RFC 4791; a resource's iCalendar bytes are the truth ([CALDAV.md](CALDAV.md), [CALENDAR.md](CALENDAR.md)) |
| **Shared DAV core** | `lib/dav/` | What both DAV routers share: XML envelope, PROPFIND, REPORT, sync tokens, status mapping ([CALDAV.md](CALDAV.md)) |
| **Calendar invitations** | `lib/calendar/invite-propagation.ts`, `invitations.ts`, `imip.ts` | An attendee's linked copy of an organizer's event, kept in step by relayed and mailed updates ([CALENDAR.md](CALENDAR.md#a-linked-copy-is-an-ordinary-resource-with-the-organizers-stamp)) |
| **Calendar stamp** | `lib/ical/ical-component.ts` | `X-EIGEN-USER=<id>` on an `ATTENDEE` or `ORGANIZER` line names the member behind its address; `inheritStamps` keeps it with its address across the whole event ([CALENDAR.md](CALENDAR.md#a-person-stamp-belongs-to-its-address-in-the-whole-event)) |
| **Server config** | `lib/config/server-config.ts` | Identity and secrets, written at first boot and setup ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#configjson-is-identity-settingsjson-is-runtime)) |
| **Server settings** | `lib/config/server-settings.ts` | The owner's runtime settings: quotas, storage defaults, onboarding, guests, system sender ([SERVER-SETTINGS.md](SERVER-SETTINGS.md)) |
| **Setup token** | `lib/setup/setup-token.ts` | The setup link's one-time token, stored hashed; setup routes refuse without it |
| **Control socket** | `routes/control.ts` | The CLI's online commands over a 0600 Unix socket, never the web ([SELF-HOSTING.md](SELF-HOSTING.md)) |
| **Operator CLI** | `eigen`, `cli/` | `./eigen`, a POSIX `sh` launcher on the host, does every Docker step, since no container gets the Docker socket; the Bun CLI in the API image does the rest ([SELF-HOSTING.md](SELF-HOSTING.md)) |
| **Docker images** | `docker/`, `docker-compose.yml`, `.github/workflows/publish.yml` | Seven amd64 and arm64 images, pinned by digest in `.env.production` ([TESTING.md](TESTING.md#a-release-publishes-only-the-images-its-gates-tested)) |
| **Release pins** | `lib/config/release.ts` | `PIN_KEYS`, the `.env.production` keys that pin a release, for the CLI and the server backup. An image added after a release shipped also goes into `ADDED_IMAGES` in `eigen`, since older archives and launchers don't know it |
| **Backup** | `lib/backup/`, `routes/backup.ts`, `routes/server-backup.ts`, `apps/admin/src/components/admin/backup-settings.tsx`, `packages/lib/src/core/admin/hooks/use-server-backup.ts` | A home's backup and restore, and the owner's scheduled whole-server backup; the Backups page and each user's and team's detail show them in one `BackupPanel` ([BACKUP.md](BACKUP.md)) |
| **Offline restore** | `cli/restore*.ts`, `lib/backup/restore-server.ts` | `./eigen restore` stages beside the running API (so no module opens a file on load), then swaps under a marker ([BACKUP.md](BACKUP.md#eigen-restore-stages-while-eigen-runs-then-swaps-under-a-marker)) |
| **Update pass** | `lib/home/update-pass.ts`, `lib/user/update-accounts.ts` | `runUpdatePass`, run once at the start of 0.5.0 before the server listens: opens every Home folder's databases that name a person and converts members' addresses to ids with the accounts of that day; `eigen.db` at 2 marks it done ([DATABASE.md](DATABASE.md#the-update-pass-converts-every-home-once-before-the-server-listens)) |
| **Quota** | `lib/config/quota.ts`, `enforcement.ts` | A user's limits with team overrides, and their enforcement ([QUOTA.md](QUOTA.md)) |
| **Mailer** | `lib/mailer/` | `sendMail()` with one From rule; imports only config and `core`, so any domain can send ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#one-rule-decides-who-a-mail-is-from)) |
| **Environment** | `lib/config/env.ts` | `isProduction()`, `isDemo()` ([DEMO_MODE.md](DEMO_MODE.md)), `isMailEnabled()` ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#hosted-mail-and-the-relay-are-environment-not-settings)) |
| **Async singleton** | `utils/singleton.ts` | `createAsyncSingleton()`: one async build shared by every caller while it runs |
| **Home relay** | `lib/home/home-relay.ts` | Every call from one Home into another: `pushToHomes()` to deliver a message, `askHome()` for one Home's answer or refusal, `getFromHomes()` for a read across many, and `broadcastToHomes()` for the open tabs of loaded Homes. It opens with `getHomeInTurn()`, so at most four closed Homes build at once ([SCALABILITY.md](SCALABILITY.md#every-cross-home-call-goes-through-the-relay)) |
| **Data epoch** | `lib/home/data-epoch.ts` | Changes on a restore or update, so a stale tab reloads ([SSE.md](SSE.md#a-restore-reloads-every-tab-of-the-home)) |
| **Scheduler** | `lib/scheduler/` | In-process periodic jobs, registered in `jobs.ts` |
| **Document transforms** | `lib/document/transform/` | Every CPU-heavy transform, and the cleaning of a mail's HTML, in a bounded child process ([DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md)) |
| **Previews** | `lib/preview/` | Version-keyed preview cache and thumbnails ([PREVIEWS.md](PREVIEWS.md)) |
| **Upload pipeline** | `lib/mount/upload-queue.ts` | Write-behind uploads of an `s3` mount's databases, one queue per mount ([SYNC.md](SYNC.md)) |
| **Versioning** | `lib/versioning/` | Opt-in snapshots inside the container ([STORAGE.md](STORAGE.md#version-snapshots-live-inside-the-container)) |
| **Copy and move** | `lib/mount/copy.ts`, `lib/drive/drive.ts` | A move stays in its mount; a copy goes anywhere ([STORAGE.md](STORAGE.md#copy-goes-anywhere-a-move-stays-in-its-mount)) |
| **Zip download** | `lib/core/zip-response.ts`, `lib/core/zip.ts`, `lib/drive/zip-download.ts`, `lib/mail/mail-export.ts`, `packages/lib/src/core/download.ts` | A folder, a selection or a whole mailbox as one zip, streamed while it is made: `serveZip` and `serveMailExport` walk, `zipResponse` sends, and `submitDownload` asks for it in the browser. Compress (`compressPaths`) writes Drive's zip into the folder instead ([STORAGE.md](STORAGE.md#a-folder-or-a-selection-downloads-as-one-zip-made-while-it-is-sent), [MAIL.md](MAIL.md#a-mailbox-downloads-as-a-zip-of-its-files)) |
| **Import from Drive** | `lib/drive/import-source.ts` | `readImportSourceBytes`, the one import-from-drive reader, with the user's access and a byte cap |
| **Recent files** | `lib/drive/recent.ts`, `lib/drive/aggregate.ts`, `apps/drive/src/routes/_auth.recent.tsx` | Which paths a user opened or was notified about, in their own `shared.db`, checked against each owner on every load ([STORAGE.md](STORAGE.md#recent-files-stores-only-which-path-and-when)) |
| **File history** | `lib/drive/history.ts` | Typed file events and watcher notifications ([FILE-HISTORY.md](FILE-HISTORY.md)) |
| **Trash** | `lib/mount/trash.ts`, `lib/drive/trash.ts` | A delete moves to trash, out of the reach of the people it is shared with ([SOFT-DELETE.md](SOFT-DELETE.md)) |
| **Comments** | `lib/chat/`, `lib/drive/chats.ts` | A card in the Y.Doc and a chat thread in its container ([COMMENTS.md](COMMENTS.md)) |
| **Mail store** | `lib/mail/` | A Maildir++ per person and per team with a mailbox, which Dovecot serves too; the files are the truth; a folder delete drains into Trash through `deleted-folders/` beside the Maildir ([MAIL.md](MAIL.md#a-folder-delete-drains-its-mail-into-trash-then-renames-the-folder-out-of-sight)). `resolveMail()` opens it for its owner or a member of the team. Delivery also sends a person's away reply, once to each sender ([MAIL.md](MAIL.md), [IMAP.md](IMAP.md)) |
| **Export and import** | `lib/export/`, `lib/import/` | One HTML document per format (PDF via WeasyPrint), except the Office and OpenDocument files, which have their own readers and writers ([EXPORT.md](EXPORT.md)) |

### Drive Architecture

A Drive feature usually touches all four layers:

```
Route (thin handler)  →  SharedDrive (ACL wrapper)  →  Drive (business logic)  →  Mount (storage + DB)
```

- **Mount** (`lib/mount/mount.ts`): storage and `metadata.db` of one mount over one of three backends; trash, copy, search, sizes and temp files are sibling modules, and versioning is `lib/versioning/` ([STORAGE.md](STORAGE.md#a-mount-is-a-paths-table-over-one-of-three-backends)).
- **Drive** (`lib/drive/drive.ts`): the API over a Home's mounts, with ACL propagation, the collab document lifecycle, SSE and sharing.
- **SharedDrive** (`lib/drive/shared-drive.ts`): the ACL-checking wrapper, by composition. `getSharedDrive()` returns the raw `Drive` for the caller's own drive and a `SharedDrive` for another owner's, so a `Drive` method without a wrapper is a type error at the route.
- **LinkDrive** (`lib/drive/link-drive.ts`): the wrapper for a visitor with no login, holding only the reads a public link opens, each behind `canReadByLink`. Fifteen read routes, the collab info and stored state among them, opt in with the `linkAuth` macro (`routes/auth.ts`), which resolves `user: User | null`, and call `getReadDrive(ownerId, user)`: a `SharedDrive` or the owner's `Drive` for a user, a `LinkDrive` for a visitor. A `LinkDrive` has no write method, so a write route can't take one. Every other route keeps `auth: true`, the collab socket included ([ACL.md § A public link opens a path to anyone without a login](ACL.md#a-public-link-opens-a-path-to-anyone-without-a-login)).
- **Routes** (`routes/drive.ts` for the tree, with `drive-listings.ts`, `drive-sharing.ts` and `drive-content.ts` beside it): thin handlers through `getSharedDrive`, or `getReadDrive` on a `linkAuth` route.

A few owner-only routes, such as `/shared/by-me`, call `requireSelf` and then `getDrive(user)`; other unwrapped Drive methods serve server code (collab, chat, the relay). A new route that needs one gets a `SharedDrive` wrapper, not this escape hatch.

### Eigen file types

Every Eigen document is a Drive folder with its own `data.db` and `media/`. The MIME strings are the `DRIVE_MIME_*` constants in `packages/lib/src/types/drive.ts`; never type one (gated). MIME values and extensions are frozen.

| Type | MIME | Extension | Storage |
|---|---|---|---|
| Document | `application/eigendoc` | `.eigendoc` | `data.db` (Yjs) + `comments.db` + `media/` |
| Stickies | `application/eigenstickies` | `.eigenstickies` | `data.db` (Yjs) + `comments.db` + `media/` |
| Chat | `application/eigenchat` | `.eigenchat` | `data.db` + `media/` |
| Slides | `application/eigenslides` | `.eigenslides` | `data.db` (Yjs) + `comments.db` + `media/` |
| Sheets | `application/eigensheets` | `.eigensheets` | `data.db` (Yjs) + `comments.db` + `media/` |
| Vector | `application/eigenvector` | `.eigenvector` | `data.db` (Yjs) + `comments.db` + `media/` |

## Frontend

| Concept | Location | What it is |
|---|---|---|
| **API client** | `packages/lib/src/core/api.ts` | Eden Treaty, typed from the Elysia routes |
| **Data hooks** | `packages/lib/src/core/[domain]/hooks/` | TanStack Query with hierarchical query keys |
| **SSE handlers** | `packages/lib/src/core/[domain]/sse-handlers.ts` | Per-domain handlers that invalidate the query cache ([SSE.md](SSE.md)) |
| **Cache-first writes** | `packages/lib/src/core/bulk.ts`, `packages/lib/src/core/[domain]/hooks/keys.ts` | A write patches the cached copies it changes before it is sent, cancelling only their fetches (`cancelAndPatch`); its mutation key holds the domain's burst refetch (`heldBy` on `oncePerBurst`), which runs once when it is answered and puts back what failed, with no snapshot ([SSE.md](SSE.md#a-write-of-this-tab-shows-before-it-is-sent-and-holds-the-burst-until-answered)) |
| **Shared types** | `packages/lib/src/types/[domain].ts` | Types both sides use |
| **Validation** | `packages/lib/src/validation/` | Validation both sides share |
| **Colors** | `packages/lib/src/constants/colors.ts`, `packages/lib/src/background/gradient.ts` | The palette and `readHexColor`, the one reader of a written color ([LAYOUT.md](LAYOUT.md#pink-is-eigens-accent-color)); a soft surface's `softMark`, `softTone`, `softFill` and `softHighlight` in colors.ts, and `softHex`, `dullHex` and `dullColor` where only a hex will do ([LAYOUT.md](LAYOUT.md#an-item-is-one-square-block-and-an-opened-item-reads-block-meta-sections)) |
| **Fonts** | `packages/lib/src/constants/fonts.ts`, `scripts/fonts/` | Bundled faces in `unicode-range` slices, and every font stack ([TYPOGRAPHY.md](TYPOGRAPHY.md)) |
| **App URLs** | `packages/lib/src/constants/app-urls.ts` | `APP_URLS`, each app's production URL |
| **Who a person is** | `packages/lib/src/core/public/hooks/use-person.ts`, `packages/ui/src/components/user/` | `usePerson(ref)` and `usePeople(refs)` show a stored reference: signed in through `POST /users/lookup`, a visitor through the public route by id. Nothing in the browser asks who holds an address. `UserAvatar`, `UserItem` and their siblings take a `reference`, with the `name`, `avatar` and `email` the caller holds, such as a mail header's name or a contact card's photo and address. `shownPerson` is the one precedence: a member or a team shows the lookup's name and photo and a former member reads as deleted, whatever the caller gives; an address shows the name on the user's card for it (never for an own-domain address), else the caller's name, else the address, with the caller's photo or a square in the color of the address, and gives its address to mail, except an own-domain address, which gives one only when the caller holds that address itself: a stored one would mail today's holder of the mailbox; no reference, such as a card with no address or a photo being edited, shows what the caller gives. A mail names a member sender only by the `senderRef` the server adds (`messageGet` in `lib/mail/mail.ts`) |
| **Mail off** | `packages/lib/src/core/public/hooks/use-public.ts`, `packages/ui/src/components/mail/mail-off-state.tsx` | Without hosted mail, `useEnabledApps()` drops Mail and `MailOffState` is the one `/mail` screen ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#mail-off-hides-the-mail-app-and-keeps-outbound-mail)) |
| **Admin pages** | `apps/admin/`, `packages/ui/src/components/layout/app/settings-section.tsx` | The owner's pages behind `_auth._owner.tsx`; `useOrgRole` (`packages/lib/src/core/admin/hooks/use-is-admin.ts`) is the one read of the caller's org role, behind `useIsAdmin` and `useIsOrgOwner`, `PageForm` (`packages/ui/src/components/layout/app/page-form.tsx`) the one Save and Reset form ([SERVER-SETTINGS.md](SERVER-SETTINGS.md), [FORMS.md](FORMS.md)) |
| **Mail constants** | `packages/lib/src/constants/mail.ts` | Send caps, relay port and default sender, shared by mailer and admin |
| **Yjs utilities** | `packages/lib/src/core/collab/yjs-utils.ts` | `restoreYjsDoc` ([COLLAB.md](COLLAB.md)) and the stickies accessors ([STICKIES.md](STICKIES.md)) |
| **Menus** | `packages/ui/src/components/context-menu/menu-sections.tsx` | `MenuSections`, the one group order of every menu ([LAYOUT.md](LAYOUT.md#menus-draw-their-rows-in-one-order)) |
| **Leave guard** | `packages/ui/src/components/layout/app/leave-guard.tsx` | `LeaveGuard` asks before unsaved work is dropped; a page form gets it from `PageForm` ([FORMS.md](FORMS.md#a-page-form-with-unsaved-edits-asks-before-you-leave)) |
| **Form shells** | `packages/ui/src/components/form-shell.tsx`, `form-dialog.tsx`, `cards/card-form.tsx`, `layout/app/page-form.tsx` | `FormShell` under `FormDialog`, `CardForm` and `PageForm`: keys, "Discard changes?", focus, errors and pending for every form, proved by `expectFormContract` ([FORMS.md](FORMS.md)) |
| **Collab lifecycle** | `packages/lib/src/core/collab/hooks/use-collab-doc.ts` | `useCollabDoc` owns every collab editor's Y.Doc, provider and undo manager; gate loading on `loaded`, never `synced` ([COLLAB.md](COLLAB.md)) |
| **Presence and Follow** | `packages/ui/src/components/collab/` | The people in a document in the top bar, and `useFollow`, which makes your view go along with one of them; each editor adds a `FollowView` that says what its view is ([COLLAB.md](COLLAB.md#a-view-is-shared-as-a-place-in-the-document-never-as-pixels)) |
| **Replaced-home reload** | `packages/lib/src/core/home/` | A tab reloads when its data epoch changes ([SSE.md](SSE.md#a-restore-reloads-every-tab-of-the-home)) |
| **Canvas engine** | `packages/lib/src/vector/`, `packages/ui/src/components/vector/` | A React-free element model in lib, `CanvasEditor` in ui ([CANVAS.md](CANVAS.md)) |
| **Canvas editors** | `apps/vector/`, `apps/slides/` | The infinite canvas and a deck of frames on one engine ([CANVAS.md](CANVAS.md), [SLIDES.md](SLIDES.md)) |
| **Canvas image** | `packages/ui/src/components/vector/canvas-image.ts` | The SVG the editor downloads ([EXPORT.md](EXPORT.md#a-drawing-downloads-its-own-svg-and-prints-as-layers)) |
| **Picture crop** | `packages/lib/src/vector/image-crop.ts`, `crop-mode.ts`, `packages/ui/src/components/transform/crop-overlay.tsx`, `apps/docs/src/components/docs/extensions/figure-crop.tsx` | The stored text that says which part of a picture its box shows, the math of cropping by hand, and `CropOverlay`, the handles and the faded picture of crop mode ([CANVAS.md](CANVAS.md#a-crop-says-which-part-of-a-picture-its-box-shows)), which the canvas, Docs ([DOCS.md](DOCS.md#crop-mode-is-the-selected-figures-state-and-the-page-holds-still-until-the-drop)) and Sheets ([SHEETS.md](SHEETS.md#an-images-crop-mode-is-part-of-its-selection)) mount |
| **Canvas arrows** | `packages/lib/src/vector/binding.ts`, `elbow-route.ts` | A binding is stored on the arrow only ([CANVAS.md](CANVAS.md#a-binding-is-stored-on-the-arrow-only)) |
| **Charts** | `packages/lib/src/charts/`, `packages/ui/src/components/charts/` | One `ChartSpec`, drawn as plain SVG by every app ([CHARTS.md](CHARTS.md)) |
| **Docs editor** | `apps/docs/`, `packages/lib/src/docs/eigendoc/` | TipTap over Yjs; one eigendoc schema for the editor and every server renderer ([DOCS.md](DOCS.md)) |
| **Math** | `packages/math/` | One equation tree, read and written as OMML, MathML and LaTeX, and written as StarMath and plain text ([MATH.md](MATH.md)) |
| **Formula engine** | `packages/formula/` | The headless engine the Sheets workbook computes with: store, parser, recalc, functions, the xlsx dialect, number display and Excel's function names ([FORMULA.md](FORMULA.md)) |
| **Sheets engine** | `packages/sheet/src/engine/` | The half of the sheet package the server imports, with no DOM and no state: the workbook model and the A1, display, chart and rule helpers its readers share with the editor ([SHEETS.md](SHEETS.md#the-engine-is-the-half-the-server-imports)) |
| **Sheets workbook** | `packages/sheet/src/engine/book/`, `packages/lib/src/sheets/ops.ts`, `ops-validate.ts`, `book-codec.ts`, `book-format-3.ts`, `limits.ts`, `refusal.ts`, `rect.ts` | The headless workbook model, over the formula engine: the ops every reader applies in order (a lines op lists spans and a sheet op lists sheets, each in one form), the guard on ops a peer or a file wrote, the `eigensheets/4` snapshot and the converter that opens an `eigensheets/3` one, the limits `fits` weighs and the `Refusal` keys; every reader in the editor and the API loads and reads a workbook through it. In the editor the workbook lives in a web worker and the painting thread keeps one passive copy of its values and its dress ([SHEETS.md § The workbook model](SHEETS.md#the-workbook-model)) |
| **Sheet grid state** | `packages/sheet/src/state/session.ts`, `packages/sheet/src/context/index.ts` | The Session cuts a new Context per version, and each part of the grid subscribes to the fields it shows through `useWorkbook`; the canvas subscribes outside React ([SHEETS.md](SHEETS.md#a-part-of-the-grid-renders-only-for-the-fields-it-shows)) |
| **Sheet cell glyphs** | `packages/sheet/src/state/modules/data-validation.ts`, `cell-glyph.ts` | Tick boxes, list chevrons and corner marks on the canvas ([SHEETS.md](SHEETS.md#a-tick-box-is-a-validation-rule-and-the-value-is-its-state)) |
| **Sheet rules panel** | `packages/sheet/src/components/RulesPanel/`, `packages/sheet/src/state/modules/condition-draft.ts`, `validation-draft.ts`, `packages/sheet/src/state/writers/rules.ts` | The list and the editors of a sheet's conditional formats and validation rules, beside the grid ([SHEETS.md](SHEETS.md#one-panel-lists-and-edits-a-sheets-rules)) |
| **Sheets export** | `apps/api/src/lib/export/sheets/` | Class-styled HTML and PDF, and the accepted xlsx round-trip drifts ([SHEETS.md](SHEETS.md#the-full-export-styles-cells-by-class)) |
| **Everyday UI** | `@workspace/ui/components/…`, each from its own sub-path, such as `confirm-dialog` or `layout/app` | Check before building UI: `TooltipButton`, `ConfirmDialog`, `FormDialog`, `EmptyState`, `LoadingState`, `ErrorState`, `LoadStatus`, `LoadErrorState`, `ListPageStatus`, `SearchBar`, `FileMenu`, `RequestAccessView`; the rest: [SHARED-PRIMITIVES.md](SHARED-PRIMITIVES.md) |
| **App shell** | `packages/ui/src/components/layout/app/app-shell.tsx`, `eigen-app.tsx` | `EigenApp` (providers) around `AppShell` (topbar, sidebar, content) ([LAYOUT.md](LAYOUT.md#every-app-is-eigenapp-around-appshell)) |
| **Layout** | `packages/ui/src/components/layout/app/column-layout.tsx` | `ColumnLayout` and `Column`, one column on a phone; `packages/ui/src/styles/layout.css` holds every width, bar height and gutter ([LAYOUT.md](LAYOUT.md), [MOBILE.md](MOBILE.md)) |
| **Detail column** | `packages/ui/src/components/layout/app/detail-column.tsx`, `phone-detail.tsx`, `packages/ui/src/hooks/use-detail-history.ts`, `use-focus-in-detail.ts` | `DetailColumn`, `PhoneDetail`, `useDetailHistory` and `useFocusInDetail`: one opened thing at the right under the spanning bar, named by the URL, full screen on a phone, with the keymaps standing down while it has the focus ([LAYOUT.md](LAYOUT.md#a-detail-column-opens-at-the-right-under-the-bar-that-spans-the-screen)) |
| **Tiles and opened items** | `.eigen-block` in `packages/ui/src/styles/globals.css`, `packages/ui/src/components/layout/app/detail-item.tsx` | One square, flat shape for every tile and block, and `DetailItemBlock`, `DetailMeta` and `DetailSection` for an opened card, comment or event ([LAYOUT.md](LAYOUT.md#an-item-is-one-square-block-and-an-opened-item-reads-block-meta-sections)) |
| **Routing** | `apps/[name]/src/routes/` | TanStack Router, file-based; `_auth.tsx` guards, and a page a public link opens sits outside `_auth` behind `guardLinkRoute` ([LAYOUT.md](LAYOUT.md)) |
| **Command palette** | `packages/lib/src/core/command-palette/` | The ⌘K dialog ([COMMAND-PALETTE.md](COMMAND-PALETTE.md)) |
| **In-document search** | `packages/lib/src/doc-search/`, `packages/ui/src/components/search/`, Docs' controller in `apps/docs/src/components/docs/prosemirror-search-*.ts` | The ⌘F find bar of every eigendoc editor ([IN_DOCUMENT_SEARCH.md](IN_DOCUMENT_SEARCH.md)) |
| **Search** | `apps/api/src/lib/mount/search-index.ts`, `packages/lib/src/core/search/` | Full-text indexes of mail and drive ([SEARCH.md](SEARCH.md)) |
| **Contact suggestions** | `packages/lib/src/core/contacts/hooks/use-contact-suggestions.ts` | The one people-suggestion hook ([CONTACTS.md](CONTACTS.md)) |
| **New-chat wizard** | `packages/ui/src/components/chat/chat-create-wizard.tsx` | [CHAT.md](CHAT.md#the-new-chat-wizard-opens-an-existing-chat-before-it-creates-one) |
| **Mail app** | `apps/mail/`, `packages/lib/src/core/mail/` | Keyset-paginated lists, opt-in shortcuts, and a URL that names the account, your own or a team's ([MAIL.md](MAIL.md#a-mailbox-opens-for-its-owner-and-for-its-teams-members)) |
| **Eigen-doc icons** | `packages/lib/src/core/eigendoc-icons.ts` | `EIGEN_DOC_ICONS`, the icon per document type |
| **Drive copy and move** | `packages/lib/src/core/drive/hooks/writes.ts` | Move to, Copy to, Duplicate ([STORAGE.md](STORAGE.md#copy-goes-anywhere-a-move-stays-in-its-mount)) |
| **File subject** | `packages/lib/src/core/file-subject.ts` | One file a surface acts on, whatever holds it ([PREVIEWS.md](PREVIEWS.md#a-file-subject-stores-identity-everything-else-is-derived)) |
| **Drive actions** | `packages/lib/src/core/drive/drive-actions.ts`, `packages/ui/src/components/drive/drive-action-runner.tsx` | The one list of Drive item actions and their gates ([LAYOUT.md](LAYOUT.md#one-drivecapabilities-value-gates-every-drive-action)) |
| **File actions** | `packages/lib/src/core/file-actions.ts`, `packages/ui/src/components/file-actions/` | The one registry of file-subject actions, and its runner ([PREVIEWS.md](PREVIEWS.md)) |
| **Quick-look views** | `packages/ui/src/components/mail/message-view.tsx`, `calendar/event-detail-card.tsx` | A message and an event drawn from data alone, for their app and the quick look ([PREVIEWS.md](PREVIEWS.md)) |
| **Save to Drive** | `packages/ui/src/components/drive/save-to-drive-picker.tsx` | The one dialog for putting a file into Drive ([PREVIEWS.md](PREVIEWS.md)) |
| **Import to Calendar** | `packages/ui/src/components/calendar/import-to-calendar-picker.tsx` | The target calendar of an `.ics` import ([CALENDAR.md](CALENDAR.md#an-import-needs-a-target-calendar)) |

## Tooling

| Concept | Location | What it is |
|---|---|---|
| **Domain docs** | `.claude/skills/domain-doc/SKILL.md` | How a domain doc is written and checked |
| **Help center** | `.claude/skills/support-article/SKILL.md`, `apps/index/src/data/support/` | How an article is written ([HELP-CENTER.md](HELP-CENTER.md), [SUPPORT-STYLE-GUIDE.md](SUPPORT-STYLE-GUIDE.md)) |
| **Demo capture** | `apps/index/capture/` | `cd apps/index/capture && bun run capture` films the seeded demo world into the About pages' videos and stills, with its own install ([HELP-CENTER.md](HELP-CENTER.md#filming-the-demo)) |
| **App build** | `vite.shared.config.ts` | `createAppConfig()`, every app's Vite config; chunk groups name third-party packages only, since a workspace-package group drags its ui and lib imports into every page |
| **Release** | `scripts/release.ts` | `bun run release` bumps the version and drafts the GitHub Release ([TESTING.md](TESTING.md#a-github-release-says-what-changed-in-a-few-lines)) |
| **Release gate** | `docker/test-release.sh`, `.github/workflows/publish.yml` | Updates the previous release to the candidate images and back before they publish ([TESTING.md](TESTING.md#a-release-publishes-only-the-images-its-gates-tested)) |
| **Docker harnesses** | `docker/test-*.sh`, `docker/probe-lib.sh`, `docker/soak/` | Install Eigen in a scratch folder and probe the install, update and release path, apart from `bun run test`; the soak is a Bun workspace that runs hours of simulated users ([TESTING-DOCKER.md](TESTING-DOCKER.md)) |

## Package boundaries

[AGENTS.md § Critical Rules](../AGENTS.md#critical-rules) states these in short; here are their reasons.

### Dependency direction

**Dependencies run one way: `sheet → lib` and `ui → lib`, never back.** `lib` serves the backend too, while `sheet` and `ui` need React and the DOM, so a lib import of either would load React into the backend. A biome rule enforces it. `sheet` also builds on `ui`, such as its dialogs, inputs and list hooks, and `ui` never imports `sheet`. So the sheet types both sides need (`Cell`, `Sheet`, `Op`, `Range`, …) live in `packages/lib/src/sheets/`, re-exported by the sheet package.

`packages/math` is a leaf below all three: anything may import it, and it imports no package and no React, DOM, Bun or Node API, so the browser, the API, a Worker and Node run it unchanged. Its biome rule and tsconfig (`lib: ["ESNext"]`, no `types`) enforce it.

`packages/formula` is the second leaf, by the same rules and for the same reason, with one npm package: numfmt, imported only under `src/format/`. It owns its own types. `sheet` imports its `/text`, `/format` and `/names` entries, and its root entry only under `src/engine/book/` and its tests, where the workbook holds the engine and reads its error values; the API imports `/format`, `/text` for the xlsx import's and export's formulas, and the root entry there for `FUNCTIONS` and `staysFixed`. lib imports only `/format`, and from `/text` only the constants its op validators, limits and grid size read (`MAX_STORED_LENGTH`, `MOST_TEXT`, `GRID_ROWS`, `GRID_COLUMNS`, `ERROR_LITERALS`, `LAST_SERIAL`) and `sheetNameKey`, by which its snapshot codec refuses two sheets a formula would read by one name and `legalSheetNames` keeps a file's names apart, and `sheetFinder`, `parseRangeText`, `dateSerial` and `serialDate`, by which it converts an `eigensheets/3` snapshot's sheet names, ranges and dates as it opens one ([SHEETS.md](SHEETS.md#an-eigensheets3-snapshot-converts-as-it-opens-and-an-old-batch-is-refused)). A biome rule enforces both for package imports; a relative path into another package's `src` is outside what it checks. So lib carries number display, and takes those eleven names from the engine's text entry: a bundled page keeps only those, a server loads that entry ([FORMULA.md](FORMULA.md#it-is-a-leaf-that-computes-the-same-on-every-machine)).

The API imports `sheet` only through `@workspace/sheet/engine`, the half with no DOM and no state, and that half's leaf `engine/a1-notation`. It loads its `Workbook` there (`loadBook`, through `readBook`), so the server reads a workbook with the editor's code. The entry points at TypeScript source, so a DOM or state import in the engine fails the API's type check ([SHEETS.md § The engine is the half the server imports](SHEETS.md#the-engine-is-the-half-the-server-imports)).

Inside the API, `lib/odf/` and the OpenDocument readers and writers import nothing from `lib/ooxml/`, and neither do the files directly in `doc/`, `sheets/` and `slides/` of `import/` and `export/`, which the formats of one app share. A rule of Eigen's workbook that Excel set, such as `MAX_ROW_HEIGHT_PT` or `legalSheetNames`, sits in `packages/lib/src/sheets/`, and the day line in `packages/formula`. The OpenDocument readers look into the XML through `lib/odf/odf.ts` and never through `core/xml`, whose finders charge nothing to the read ([EXPORT.md](EXPORT.md#an-opendocument-read-pays-for-each-look-into-the-file)). Biome rules enforce both.

The soak (`docker/soak/`) sits on top: it may import the API's route types (`@apps/api`), lib's React-free subpaths and sheet's engine, its tests build the API's mount schema from source, and nothing imports it, so no shipped code depends on a test harness.

### Backend imports of lib

**The backend imports lib through React-free subpaths, never a `core/` domain barrel**, because every `@workspace/lib/<domain>` barrel re-exports React hooks. Safe by design: `types/*`, `constants`, `validation`, `sheets`, `vector`, `charts`, `background`, `docs/eigendoc` and the React-free leaves (`date`, `format`, `html`, `xml` and siblings). A React-free module inside a domain directory gets its own subpath in lib's exports map beside `collab/yjs-utils` and `mail/addresses`; lib has no wildcard exports into `core/`, so an uncarved deep import doesn't resolve.

Two names mislead: `download` is a leaf subpath but needs `document`, so it is frontend-only, and `@workspace/lib/docs` is the Docs domain's barrel of React hooks, while `docs/eigendoc` is the React-free schema. Every specifier: [CODE-STANDARDS.md § Imports](CODE-STANDARDS.md#imports).

### One source of truth per fact

**A set, map, schema or constant that answers a question** (which extensions are text-editable, which MIME is a spreadsheet, what a valid S3 config is) **lives in one module.** Import it and derive subsets; never re-list its members, since two lists drift apart.

### A primitive is shared only when its barrel exports it

**Reusable values go through the package's public entry** (`@workspace/ui/components/<name>`, `@workspace/lib/<domain>`), reusable types through `@workspace/lib/types/<domain>`. An unexported primitive is invisible to the next author, who rebuilds it, and a deep import past a barrel (`@workspace/lib/core/…`) usually means something should be exported. An export also needs a user outside its file ([CODE-STANDARDS.md § Standards Gates](CODE-STANDARDS.md#standards-gates)).

### Third copy → shared wrapper

**About to paste a scaffold into a third app? Extract one wrapper into `packages/ui` instead**, for route guards, `_auth.tsx` files, editor shells and loading, empty and error treatments as well as components. So `createEigenAppRouter` bootstraps every app but the marketing site, `createAuthRouteOptions` guards every app with a signed-in area, admin included, which adds the org-role check in its page, and `SidebarSection` is every sidebar's loading, error and empty treatment.

## Pitfalls

These caused bugs in more than one domain. `scripts/check-standards.ts` gates the MIME strings, `:ownerId` and hover without touch ([CODE-EXAMPLES.md § Standards Gates](CODE-EXAMPLES.md#standards-gates)).

- **Query keys include `ownerId`** for owner-scoped data ([CODE-STANDARDS.md § Key Patterns](CODE-STANDARDS.md#key-patterns)).
- **Every route-callable `Drive` method has a `SharedDrive` wrapper** with its permission check (`requireRead`, `requireWrite` or `requireDriveOwner`), and one a `linkAuth` route calls also has a `LinkDrive` read that runs the link rule ([§ Drive Architecture](#drive-architecture)).
- **MIME strings come from the constants** ([§ Eigen file types](#eigen-file-types), gated).
- **`validateSearch` in a shared route extracts every URL param the route uses**: a missing one, such as `uid`, silently breaks the shared item's detail pane.
- **Never mutate the TanStack Query cache in place**: use `setQueryData()` or `invalidateQueries()`.
- **The React Compiler caches what it derives by the identity of what it read**, so a value derived in render from something mutated in place, such as a `Y.Map` or the DOM, goes stale in the served app while a unit test, which runs uncompiled, passes. Use state set by an event, or `'use no memo'` on the hook. It also drops a statement without effect, such as `void version` or a bare `el.offsetWidth`, and a memo dependency the body never reads, so the memo no longer follows it: read the value, or use `'use no memo'`.
- **No `"use client"`**: this is Vite, not Next.js.
- **No route answers with an S3 secret, and every route that takes an S3 config makes it whole through `toS3Config`**, whose blank secret keeps the saved one only where it was saved ([SERVER-SETTINGS.md § Settings are the owner's](SERVER-SETTINGS.md#settings-are-the-owners-the-pages-admins-need-are-theirs-too)).
- **Every authenticated route has `:ownerId` as its second path segment** (gated): the Home that owns the resource, `user.id` or `team_{teamId}`, resolved by `parseOwnerId()` (`packages/lib/src/types/owner.ts`), and the route checks the caller may act on it. The fixed position would let a router pin a Home to one server ([SCALABILITY.md](SCALABILITY.md)). Server-wide endpoints that act on no Home (setup, server-wide settings, public surfaces, backup routes) have their own gate and are listed in `OWNER_ID_EXEMPT` in `scripts/check-standards.ts`.
- **Hover-revealed affordances use `HOVER_REVEAL_CLASS`**, never `invisible`, so the keyboard reaches them, and a hand-written one adds the `pointer-coarse:` variant so it rests visible on touch (gated; [LAYOUT.md § Hover-revealed affordances rest visible on touch](LAYOUT.md#hover-revealed-affordances-rest-visible-on-touch)).
- **One Home never calls `getHome()` for another's data**: it goes through `home-relay.ts` (`pushToHomes()` to push, `askHome()` or `getFromHomes()` to ask), so the relay is the one place sharding changes and the only caller of `getHomeInTurn()` ([SCALABILITY.md](SCALABILITY.md)). A route opens the Home its URL names, and a user acting on another owner's drive with their own permission goes through `getSharedDrive`, on a list the lint holds. An owner a request body names is asked through the relay, and that Home checks the caller itself, as a calendar move to another owner does ([CALENDAR.md](CALENDAR.md#a-move-to-another-owner-is-a-copy-then-a-delete)).
- **The `Home` base class imports nothing that reaches `getHome`**: `getHome` builds the kinds of home, which extend `Home`, so a module whose first import is `home.ts` would evaluate a subclass before its base and throw a `ReferenceError` at load. Work that needs the relay, such as sizing a home against its team quotas (`sizeHome`), lives beside the jobs in `home-jobs.ts`.
- **A page is `ColumnLayout` and `Column` with the toolbar as the `toolbar` prop**, never inside the page content ([LAYOUT.md § Every page is a ColumnLayout of Columns with the toolbar as a prop](LAYOUT.md#every-page-is-a-columnlayout-of-columns-with-the-toolbar-as-a-prop)).
