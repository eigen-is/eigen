# Guest Access

> **TLDR:** A guest is an external person who signs in with an emailed code instead of a password and reaches only what was shared with them. Sign-in lives in `apps/api/src/lib/auth/guest-auth.ts`, the home in `apps/api/src/lib/home/guest-home.ts`. Access itself is the ordinary Drive ACL ([ACL.md](ACL.md)). Not obvious from the code: a guest gets a real disk-based `GuestHome` with no mail, contacts or calendar; the share registry outlives a deleted guest, so signing in again rebuilds the same shares; open signup is on by default, and closed signup admits only an address someone shared with; inactive guests are deleted once a day.

Guests are how a user shares with someone who has no account on the server. The user shares a document, a folder or a chat with an email address. Eigen mails that address a link, and the person signs in on the login page's Guest tab with a code sent to the same address. From then on the guest opens what was shared in the same Drive, editors and chat as everyone else.

Underneath, a guest is an ordinary account with `role: 'guest'`, so the rest of Eigen needs almost no guest case. What a guest may open is decided by the ACL, through the same `SharedDrive` check every user goes through. The guest's Home, the data folder every account has ([STORAGE.md § A Home is loaded on demand](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle)), keeps `shared.db`, the list of paths others shared with the guest. A share made before the guest exists waits in the share registry, a server-wide list of "this owner shared something with this address", and each sign-in reads it into `shared.db` ([ACL.md § Reconciliation](ACL.md#reconciliation)).

A guest is not a visitor. A visitor opens an item through its public link, the "Anyone with the link" General access, and has no account, no session and no Home: their requests carry no login and reach only the read routes that opt in through `linkAuth`, read-only and only for what the link opens ([ACL.md § A public link opens a path to anyone without a login](ACL.md#a-public-link-opens-a-path-to-anyone-without-a-login)). A guest who opens the same link is signed in, so they read it as any signed-in non-member does, the access list and the comment threads included, while public links are on. In a collab document a guest named on its ACL, as a viewer too, is a live reader with the socket and presence; one who gets in only through a link loads the stored state and sees no live edits ([COLLAB.md § Only a live reader gets the socket](COLLAB.md#only-a-live-reader-gets-the-socket)).

The sections cover the guest's Home and limits, the sign-in and its rate limits, the registry, access requests, the narrower frontend and the daily cleanup.

## A guest has a disk-based home with only drive and notifications

`getHome()` builds a `GuestHome` for a user with `role: 'guest'`. It holds a Drive and a NotificationCenter under `data/guest/{guestId}/` ([STORAGE.md](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle)), and leaves mail, contacts and calendar uninitialized. Its `settings.json` names no mounts, so the Drive only carries `shared.db`, which names what others shared with the guest. `sizeHome` reports zero everywhere for it.

The home is on disk rather than in memory so it reuses Drive and NotificationCenter unchanged. An in-memory stand-in would have to subclass `Drive`, whose `home` is private, and reimplement `receiveSharedPathChange`. On disk, `shared.db` and the notifications also survive idle eviction, restarts and the next session.

## A guest can do less than a user

| Restriction       | Mechanism                                                  |
|-------------------|------------------------------------------------------------|
| No personal drive | GuestHome's Drive has no mounts                            |
| No mail, contacts or calendar | The services are absent, and `requireNonGuest()` guards every mail, contacts and calendar route |
| No org or team membership | Guest creation skips the auth hooks, and `ensureDefaultOrgMembership` skips guests on sign-in |
| No app passwords  | `hooks.before` in `apps/api/src/lib/auth/auth.ts` refuses a guest on `/api-key/create`, and `verifyProtocolAuth` treats a guest's address as unknown, so a key would open nothing |
| No admin          | Admin checks read the org role, and a guest has none       |
| No sharing, access requests or mail to collaborators | `requireNonGuest()` on the ACL route, the chat `/invite` route, the drive `access-check`, `request-access` and `email-collaborators`. The File menu and Drive's item menu hide **Email collaborators** from a guest. One exception: a guest who assigns a comment or card mails the assignee, as anyone does ([COMMENTS.md](COMMENTS.md#assignment-is-a-reference-set-by-the-server)). The assignee must already be on the document, since a guest can add no one to an ACL. It goes out as `{name} via {org}` with Reply-To the guest ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#one-rule-decides-who-a-mail-is-from)) |
| Read/write per ACL| SharedDrive enforces the entries the owner set             |

Accepted: a guest who may edit a file by name, and the folder it is in, can move it into any other folder they may edit, and so open it to the people who see that folder, though a guest can't share. The guest could also copy the file there, or download it and upload it again, so a refusal would keep nothing secret, and it would stop a guest from sorting files in a folder they edit. An owner who wants neither restricts sharing on the file, which keeps moves to the owner too ([ACL.md § Re-Share Prevention](ACL.md#re-share-prevention)).

A calendar invitation treats a guest like an external address: an iMIP mail, and no registry entry or in-app copy (`invite-propagation.ts`, [CALENDAR.md § The organizer's writes fan out](CALENDAR.md#the-organizers-writes-fan-out-and-only-the-organizers)). A guest answers from their own mail, which reaches the organizer through [inbound iMIP](CALENDAR.md#inbound-imip-acts-only-on-a-sender-our-own-mta-verified). The home relay skips calendar messages for a home without a calendar (`hasCalendar`), so no calendar push crashes on a `GuestHome`. Reconciliation skips its calendar pulls for a guest, so a sign-in never scans an owner's calendar.

## Sign-in is a two-step code flow on custom endpoints

Guests do not use better-auth's emailOTP plugin. `POST /guest-auth/request-otp` mails a code of six letters, and `POST /guest-auth/verify-otp` checks it and signs the guest in (`apps/api/src/routes/guest-auth.ts`). Both routes bring the address into its one spelling first ([IDENTITY.md](IDENTITY.md#every-spelling-of-an-address-is-one-person)), so every spelling of it shares one code, one count of guesses and one request limit.

**While a code lives, asking again mails the same code and gives it a new hour.** Guests lose the mail, ask twice, and type the code from whichever mail they find first, and someone who moves from phone to laptop has to ask again there. A new code per request would end the one in a mail still on its way. So `verification` holds the code as it is, not a hash, since a hash can't be mailed again. The session tokens in the same database are stored as they are too. The mail's subject holds the code, so the server log names no subject of a mail that failed.

The letters are the 19 consonants without L and Y. No code reads as a word, and none holds an I, L or O, which look like each other or like a digit. The page takes small letters, drops everything but A to Z, such as pasted spaces and line breaks, and sends nothing that does not leave six letters, so that costs no guess. The authenticator's 2FA code stays six digits.

Accepted: a guest with a Greek or Cyrillic keyboard has to switch it to Latin, which digits would spare them. A look-alike map would guess wrong as often as right. Reopen if guests get stuck on it.

`request-otp` refuses an address on a member domain with "This address signs in on the Sign in tab." That covers every member whose domain still is one; `verify-otp` refuses any other member's address. `verify-otp` checks the member domains again before it creates a guest, since a sign-in provider's domain can become one while a code is out.

## Open signup decides who may ask for a code

`guests.openSignup` is on by default: any address may ask. Off, an address without an account needs a share-registry entry, so only someone a user shared with can become a guest. Both settings are in [SERVER-SETTINGS.md](SERVER-SETTINGS.md).

With open signup on, anyone can make the server mail a code to any address, up to the per-email cap. Turning it off closes that, and a closed server still tells a caller whether an address was ever shared with ([The access check tells a sharer whether an address was ever shared with](#the-access-check-tells-a-sharer-whether-an-address-was-ever-shared-with)).

## Code requests are rate-limited per email and per IP

`otp-rate-limit.ts` keeps a sliding window of an hour per key (`WindowLimiter`, which drops a key's aged-out hits when the key is touched, and sweeps every aged-out key once it holds more than 2,000 keys, then again each time the keys it kept have doubled, so a spray of new addresses neither piles up in memory nor walks every key on each request): 10 requests per email, 100 per IP. The per-IP cap leaves room for an office of guests behind one address. A successful sign-in hands back the email's slots, so only requests that never prove the mailbox count against it. It also hands back the IP's slots of the codes that email asked for from the IP it signs in from, so many guests behind one address don't lock each other out. A third window, keyed by IP and email and never checked, counts those requests, and its count is how many of the IP's oldest slots go back: the IP's window keeps when a slot was taken, not by which email, and clearing the whole IP would let one valid mailbox reset the count for codes mailed to strangers. The oldest go because a slot handed back must be one that would have aged out no later than the email's own: handing back the newest, which may be strangers', would leave the email's older slots to age out on top, and the IP could mail strangers more than its cap in an hour. Over a cap the route answers 429.

The state is per process: a restart clears it, and a second API process would not share it. Eigen runs one API process.

## Each request brings ten guesses, and a code mints one session

A wrong guess leaves the code usable. Each request brings 10 guesses (`MAX_OTP_GUESSES`), counted in memory per email. Past them even the right code answers 429, and asking again brings the same code and ten new guesses, so typing errors alone lock no one out. The code is consumed only on success. Nothing is awaited between reading the code and deleting it, so parallel guesses can't outrun the count and two requests with the right code mint one session.

What keeps a guesser out is the number of codes, 19⁶ or 47 million, and not a lock. The most anyone can try at one email is 10 requests × 10 guesses an hour, which is a chance of about 0.16% after a month without a pause, with 240 mails a day in that person's inbox. The hour a code lives doesn't change this, since requests and not time bring the guesses.

Accepted: the limits are per email, so requests and guesses by others count against a guest too. Nobody gets access by it. Counting per IP would let many IPs guess at one email without a bound. Reopen if a guest gets stuck on it.

Accepted: the answer to a wrong code tells whether a code is alive for that email, since a guest needs to know whether to look again or to ask again.

A sign-in and each refused code are written to the security log, the refusal naming nobody since most guests have no account before their first code. A code sent when none is on file, or past the ten guesses, checked nothing and writes nothing ([SECURITY-LOG.md](SECURITY-LOG.md)).

## Verification creates the guest and reconciles on every sign-in

A successful verify finds or creates the user with `role: 'guest'`. The insert is direct, so it bypasses `databaseHooks` and joins no org. A guest signs in with a code, never a password. `signInWithoutPassword`, a server-only endpoint of the `eigenMembers` plugin (`apps/api/src/lib/auth/auth.ts`), makes the session and its cookie from the account id. It is an endpoint because better-auth signs a cookie only inside one, and no HTTP path reaches it. Its caller has checked the code, and it refuses anyone who is not a guest, except on a demo server ([DEMO_MODE.md](DEMO_MODE.md#the-entry-route-signs-a-visitor-in-as-a-persona)). better-auth's own password sign-in would not do: it refuses valid addresses such as `zoe@münchen.de`, `zoë@example.com` and `a&b@example.com`.

Every successful sign-in, not only the first, calls `reconcileShares()` for the guest's address to seed `shared.db` from the share registry ([ACL.md § Reconciliation](ACL.md#reconciliation)). A failed first reconcile then heals at the next sign-in.

## The share registry is a durable record, not a queue

For a guest the registry records "owner X shared something with address Z" and is never consumed. Every share with an outside address writes the entry, whether the guest exists or not. It survives the guest's creation and deletion, so signing in again after a deletion rebuilds the same `shared.db`.

1. **Before the guest exists**: a share finds no account, so the address gets only its registry entry and a share mail. That mail is how the guest learns to come and sign in, gated by `notifications.email.guestOnAclAdd` (default on). Send-time mail grants ([MAIL.md § A send grants access only when the sender says so](MAIL.md#a-send-grants-access-only-when-the-sender-says-so)) mint the same entries but suppress this mail (`suppressShareEmail: 'all'`): the user's own message carries the `?email=` link.
2. **The guest verifies**: reconciliation reads (does not delete) the registry and writes `shared.db` idempotently through `receiveSharedPathChange`.
3. **After the guest exists**: a share also resolves the address to the guest and pushes into `shared.db` directly.
4. **The guest is deleted**: the teardown removes the home and the registry entries the guest created, and keeps the entries addressed to the guest ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#deleting-a-user-runs-one-teardown-from-every-entry-point)). The one exception is the DNS check that proves a sign-in provider's domain: it deletes every guest on that domain and removes the entries addressed to them too, since their addresses are a member's from then on ([SSO.md § The DNS check deletes every guest on the domain, last](SSO.md#the-dns-check-deletes-every-guest-on-the-domain-last)).

No entry names a member: a share names a member by id, and that id exists only once the account does ([ACL.md § Share Registry](ACL.md#share-registry)).

A share on a team drive path records the team as the source, and reconciliation handles that case ([ACL.md § Reconciliation](ACL.md#reconciliation)).

## A revoked share leaves its registry entry

Removing an address from an ACL does not remove its registry entry, since the owner may still share something else with it. Reconciliation re-reads the owner's current shares, so a stale entry delivers nothing. On a closed-signup server it still lets that address ask for a code and become a guest with nothing shared. The leak is bounded and only matters at very long lifetimes or very high revoke rates.

## The access check tells a sharer whether an address was ever shared with

On a closed-signup server, the drive `access-check` (`checkAccessForEmails`, used by the mail Share & send dialog) returns `needsGuestAdmission` per address. Any non-guest user who can read a path can therefore probe an arbitrary address for "has an account, or was shared with before". `request-otp` already exposes the same information and rate-limits it, so this is accepted.

## A signed-in user without access sees a request screen

| State                      | What the user sees                       |
|----------------------------|------------------------------------------|
| Authenticated + has access | The resource                             |
| Authenticated + no access  | "Request access" screen with owner info  |
| Not authenticated, public link | The item, view-only, as a visitor    |
| Not authenticated          | Login page with guest OTP option         |

Every document app (docs, stickies, slides, sheets, vector) renders `<RequestAccessView>` from `EigenDocEditorRoute` when `useCollabDocumentInfo()` says `!canRead`. Drive shows it when the folder listing fails with a 403 `AppError`, chat when `useCheckPermissions()` says `!canRead`.

A guest sees the same screen without the request form, told to ask the owner to share: `POST .../request-access` rejects guests with 403 (`requireNonGuest`). A person with no login never sees it: `RequestAccessView` sends them to the login page with the page as the way back, as the route guard `guardLinkRoute` does for an item no link opens, since a request needs an account.

## An access request notifies the owner and never reveals the path

`POST /drive/:ownerId/:mountId/path/:pathId/request-access` opens the owner's Home and passes it to `propagateAccessRequest` (`apps/api/src/lib/drive/access-request-propagation.ts`), which reads the path from that Home and pushes an `access-request` notification into it through the home relay. A request for a part of a document or chat, such as a comment thread or an attachment, asks for the whole document or chat, since a part has no sharing of its own. The route skips the SharedDrive facade by design: the caller has no permission yet, which is the point. It returns 200 whether or not the path exists or is trashed, and answers once the path is read, with the notifications and mails sent after, so neither the answer nor its timing reveals a path. An unknown owner or mount still answers 404.

The notification tag is `access-request:{ownerId}:{mountId}:{pathId}:{requester}`, with the requester's reference (`accessRequestTag`, `packages/lib/src/core/notification/tags.ts`), so a repeat request updates the same notification. The owner also gets an email when `notifications.email.ownerOnAccessRequest` is on (default), at most once an hour per requester, path and recipient. The notification folds a repeat on its tag, but a mail cannot be taken back, so without the window one user could mail an owner on every click. The window lives in the API process, as the OTP limiter's does. A failed send opens it again, so the next click retries the mail.

On a team-owned path the members stand in for the owner, since no one signs in to Eigen as a team: each member except the requester gets the notification and the email, unless the team's `notifyMembers` setting is off, which drops both ([NOTIFICATION-CENTER.md](NOTIFICATION-CENTER.md#every-user-and-guest-home-has-its-own-notification-database)). Members are co-owners of a team drive and may grant access ([ACL.md § Design Decisions](ACL.md#design-decisions)), so the mail's "grant them access from the share dialog" holds for each of them. Each member's mail has its own window, and a failed send reopens only that member's.

The "Access requested" state on the button is client-side only and resets on a refresh.

## A granted request refreshes the requester's view

Clicking the notification opens Drive with the share dialog pre-filled: `resolveNotificationLink()` (`packages/lib/src/core/notification/resolve-link.ts`) turns the tag into a Drive URL with `sharePathId` and `shareRef`. When the owner grants access, propagation sends `DRIVE_ACL_SHARED` to the requester. The SSE handler invalidates the drive permission keys and the `['collab', 'info', ...]` keys on `DRIVE_ACL_SHARED` and `DRIVE_ACL_UNSHARED`, so the waiting app shows the resource without a reload.

## The guest frontend is a narrower shell

The login page (`packages/ui/src/components/layout/pages/login-page.tsx`) has a "Guest" tab next to "Sign in": email, send code, the code, verify, reload. **Ask for a code again** under the code goes back to the email, filled in, so a guest can correct it. The email is a text field, because Chrome's email field refuses `zoë@example.com`. A login URL with `?email=` opens on the Guest tab with the address filled in, which is where the link in a share mail or an assignment mail lands. Admin's login page has no Guest tab, since a guest can't use Admin.

The topbar limits a guest's app switcher to Drive, Docs, Stickies, Slides, Vector, Sheets and Chat (`GUEST_APPS` in `topbar.tsx`), and gives them a reduced user menu with no settings, profile or theme.

## Inactive guests are deleted once a day

`cleanupInactiveGuests` (`apps/api/src/lib/auth/guest-cleanup.ts`) runs at startup and every 24 hours (`apps/api/src/lib/scheduler/jobs.ts`). It deletes a guest whose last activity is older than `guests.inactivityDays`, unless an admin deactivated them: a deleted guest could ask for a code and come back as a new guest to the same shares, so a deactivated one stays until an admin reactivates or deletes them, and Reactivate restarts the inactivity count ([SERVER-SETTINGS.md § Deactivate closes every way in and keeps everything](SERVER-SETTINGS.md#deactivate-closes-every-way-in-and-keeps-everything)).

Activity is the newest of the guest's latest `session.updatedAt`, `user.lastLoginAt` and `user.updatedAt`. Admin's Last active counts the first two. better-auth refreshes a session row when it validates it, so any authenticated request keeps the guest alive. The last sign-in counts too, because a guest may have no session left: signing out, or an admin's Sign out everywhere, deletes them, and a guest's `user.updatedAt` seldom moves after the invite.

A guest whose home is loaded (`atHome(userId)`) is skipped, to protect an in-flight collaboration session. The next sweep after the home idles out catches it.

The sweep calls `deleteUserCompletely(userId, null)`, the system mode that goes through better-auth's internal adapter instead of its admin API. The teardown is the same as any deletion, and the registry entries addressed to the guest stay.

## Guests have two Admin pages, and one is the org owner's

The Admin app has two guest pages. **Guests** (`/guests`) is every admin's: every `role: 'guest'` account from `GET /settings/users/guests`, drawn by the Users page's own table and detail (`AdminUsersTable`, `UserDetail` with `guest`). The route returns the Users row shape, so a guest comes back with no role and no teams. The table keeps name, email and last active, and the detail drops role, teams, storage, backup and the password reset: a guest has none of them, and `sizeHome` answers zero for it. **Guest access** (`/guest-settings`) holds the `guests.openSignup` toggle, the **Allow public links** switch (`sharing.publicLinks`, [SERVER-SETTINGS.md](SERVER-SETTINGS.md)) and the `guests.inactivityDays` threshold, since all three decide who from outside gets in, and only the org owner sees it, because it is server settings ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#the-owner-holds-server-settings-and-admins-manage-people)). No endpoint turns a guest into a regular user.

## See also

- [ACL.md](ACL.md): the sharing model, propagation and the share registry
- [SERVER-SETTINGS.md](SERVER-SETTINGS.md): the `guests` and `notifications.email` settings
- [ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md): user deletion
- [DEMO_MODE.md](DEMO_MODE.md): the demo entry, which makes its session through the same endpoint
