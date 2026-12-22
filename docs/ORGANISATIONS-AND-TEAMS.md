# Organizations & Teams

> **TLDR:** Eigen is single-org and self-hosted: setup creates one organization and every user joins it. Teams are flat groups inside it, used as ACL groups and as owners of shared drives (`TeamHome`). The data model is better-auth's `organization()` plugin (`apps/api/src/lib/auth/auth.ts`), and owner IDs carry their type as a prefix: a bare id is a user, `team_` a team, `org_` the org. Not obvious from the code: teams have no roles of their own, so managing a team is an org admin's job; team routes want the prefixed `team_` id; the org role is the one admin role, written by one route; every way to delete a user runs one teardown; and deleting a team deletes its files and its mail the same way.

Users, the org, its members and its teams are rows in one server-wide auth database that better-auth manages (`users3.db` in `data/server/`). The rest of Eigen meets them in three places. Each user and each team owns a Home, the folder that holds its data ([STORAGE.md § A Home is loaded on demand](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle)), and every route names the Home it acts on by its owner id. The ACL takes a team as one more kind of entry, so **Share with team** reaches whoever is in the team today ([ACL.md](ACL.md)). And the org role decides who may use the Admin app (`apps/admin/`), where admins add people, teams and team drives.

## One org, created at setup, and everyone joins it

Setup creates the organization with a system call (`auth.api.createOrganization` with no session) and pins its id in the server config. `allowUserToCreateOrganization: false` blocks every other creation, so a user can't spin up an org they own and escalate past `requireAdmin`. The plugin runs with teams enabled and the `apiKey()` plugin beside it. Its default 100-member cap is lifted (`membershipLimit`), because the cap fails every user creation past the hundredth in the create hook.

Every new non-guest user joins as `member` in `databaseHooks.user.create.after`. It runs no reconciliation of its own, because no share waits for a member's account: a share names a member by id, which exists only once the account does, so only the default team's shares reach the new member, through the team join ([ACL.md § Reconciliation](ACL.md#reconciliation)). Every sign-in re-attempts the join when the membership row is missing (`ensureDefaultOrgMembership` from `databaseHooks.session.create.after`). The sign-up join only logs a failure, so sign-in is its repair path: without it, an account whose join failed stays outside the org and invisible in Admin → Users. Accepted: until that sign-in, such an account that opens Admin sees "Couldn't check your role.", since its role read fails like any other. Guests never join ([GUEST-ACCESS.md](GUEST-ACCESS.md)).

A user has no username field. The "username" an invite or the admin's new-user form asks for becomes the local part of the user's email address.

## Every new user joins the default team

`createOrganization` also makes a team named after the org, the default team, and setup pins its id as `defaultTeamId` in the server config. It is the team every new user joins, because the ACL has no entry for the whole org ([ACL.md](ACL.md)). Renaming the org renames it by that id ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#renaming-the-organization-renames-its-default-team)).

The org join adds the user to the default team in the same `addMember` call, then reconciles the team's shares itself (`reconcileShares`), because `addMember` skips `afterAddTeamMember`. That delivers what was shared with the team before the user existed. `addMember` refuses a team that is gone before it writes anything, org join included, so the hook first checks that the team still exists: a deleted default team never keeps a user out of the org. Its undo covers only a failure after the member row is written, such as a team member limit. The team join runs only with the org join, so a member an admin later removes from the team stays out.

The public config carries `defaultTeamId` next to `orgId`, since the client has no other way to tell the default team from a team an admin made. Admin lists it like any team, in the user's Teams section and the team's own Members section, but neither has a remove button for it, and the **Add to team** picker never offers it, since every member is in it already.

## The owner holds server settings and admins manage people

| Role     | Can                                             |
|----------|-------------------------------------------------|
| `owner`  | Everything an admin can, plus the server settings, S3 config, sign-in providers, waitlist, onboarding, whole-server backups and the backups of the owner's own home. The setup admin |
| `admin`  | Users, teams, team drives, guests and per-home backups, except of the owner's home |
| `member` | Default. Uses the shared drives their teams own |

The org role, `member.role` on the person's row in the default org, is the one admin role. One route writes it, `PUT /settings/user/:userId/role` (`setMemberRole` in `apps/api/src/lib/user/member.ts`): it stores a single `admin` or `member`, never a list and never `owner`. Eigen has exactly one owner, the setup admin, and the route refuses the owner's row with 403, the owner's own call included. Every reader compares the stored value exactly: `isAdminRole` in `packages/lib/src/types/admin.ts` is the one rule that `admin` and `owner` make an admin, for the API's guards and the browser alike, and `requireOwner` and `getOrgOwner` look for the one row whose role is exactly `owner`. A guest has no member row, so the route answers 400 for one, and nothing turns a guest into a user ([GUEST-ACCESS.md](GUEST-ACCESS.md)).

`user.role` only marks a guest. It is a better-auth additional field with `input: false`, so no request can set it, and it grants nothing: an old `'admin'` in it makes nobody an admin.

Accepted: an owner row that holds a role list such as `owner,admin` gives the server no owner by `getOrgOwner`'s reading, and a role save on that row overwrites it with a single value. No screen ever wrote such a list. Reopen if a server turns up with one.

`requireAdmin` and `requireOwner` (`apps/api/src/lib/auth/access.ts`) read the org role. Which settings route is whose, and the Admin app's `_owner` guard, are in [SERVER-SETTINGS.md](SERVER-SETTINGS.md#settings-are-the-owners-the-pages-admins-need-are-theirs-too).

## Eigen's routes are the only admin routes

Eigen runs no better-auth admin plugin, so nothing mounts `/auth/admin/*`. An admin acts on a person's account only through Eigen's settings routes ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#settings-are-the-owners-the-pages-admins-need-are-theirs-too)): `POST /settings/users` creates a member and their role in one request, with a password or, for a plain member on a proven provider's domain, without one ([SSO.md](SSO.md#an-existing-account-is-linked-only-once-an-admin-marked-it)), the role route changes the role, and others reset the password, sign the person out everywhere, deactivate or reactivate them, or delete the account. A login system holding the SCIM key also creates and deactivates plain members ([SSO.md § A login system deactivates the people it removes, over SCIM](SSO.md#a-login-system-deactivates-the-people-it-removes-over-scim)). Each settings route runs `requireAdmin` and keeps the owner out of reach: deleting the owner answers 400, changing the owner's role 403, signing the owner out or deactivating them 400, and only the owner resets the owner's password ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#an-admin-password-reset-revokes-every-way-in)). Only the owner reaches the backups of the owner's home, its archives, safety copies and jobs alike, since its archive holds the owner's password hash and mount keys, and a restore replaces the owner's data ([BACKUP.md](BACKUP.md#the-owners-home-is-backed-up-and-restored-by-the-owner-alone)). Only the owner backs up or downloads a team's archive, which holds its mounts' S3 keys. The Admin app hides the Backup section on the owner's account, as it hides Reset password and Delete, except for the owner.

`createMember` (`apps/api/src/lib/user/member.ts`) makes every member account: setup's first admin, a waitlist registration, the demo seed and a person added in Admin. better-auth runs `validateUserInfo` and its user hooks only inside one of its own endpoints, and the create hook is what joins the org, so `createMember` calls a server-only endpoint of the `eigenMembers` plugin (`apps/api/src/lib/auth/auth.ts`), which has no HTTP route. A taken address answers 409. A waitlist registration claims its invitation before it calls `createMember`, so of two registrations racing one link only one makes an account, and a refusal such as a taken username gives the invitation back.

The organization plugin stays for the members, teams and roles, and `disabledPaths` closes every route of it Eigen does not call, such as `update-member-role`, `remove-member`, the invitations and `update`, which would let an admin rename the org past the owner's rename route. Open over HTTP are `set-active`, `list-members`, `get-active-member-role` and the team routes the Admin app uses: `create-team`, `update-team`, `remove-team`, `add-team-member`, `remove-team-member` and `list-teams`. The plugin checks the five that change a team itself, on the same `member.role`, so Eigen's role route is the one writer of a role but not its one reader. Both agree on every value the route can store.

Accepted: a member can read every team's name, every other member's name and address, and who is an admin. The plugin answers `list-teams`, `list-members` and `get-active-member-role` to any member of the organization, and `GET /team/:ownerId/members` answers anyone in the team, such as the default team every new user joins. Only Admin shows the first three on a screen. People in one organization may know who else is in it and who runs it, so hiding it is not worth a rule of our own. A guest is no member, so the plugin refuses them. Reopen if one server ever holds groups that must not see each other.

Accepted: a comma list in `member.role`, such as `admin,member`, which only a hand call to a better-auth route could store, makes no admin in Eigen and allows no SSO sign-in, but the plugin splits it, so its holder still creates and edits teams through the team routes. No open route stores a list, and a role save in Admin writes a single value. Find any in `data/server/users3.db` with `SELECT user_id, role FROM member WHERE role NOT IN ('owner','admin','member');`, and reopen if one turns up.

Accepted: a fresh install of this build has no `banned`, `ban_reason`, `ban_expires` or `impersonated_by` columns, which an older build's better-auth reads, so an older build can't use its users database. An update keeps an old database's columns, which nothing reads, so an update and its rollback stay safe, but for a deactivated account. Eigen supports no downgrade past an install; reopen if it ever does.

Deactivating locks someone out and keeps everything. `user.deactivatedAt` is checked where every way in passes, when better-auth makes a session and in `verifyProtocolAuth` for IMAP, SMTP and DAV, so the password, the app passwords and the SSO logins stay and Reactivate lets the person in as before, except that a start removes a password beside an SSO login ([SSO.md](SSO.md#a-member-who-signs-in-by-sso-has-no-password)) ([SERVER-SETTINGS.md § Deactivate closes every way in and keeps everything](SERVER-SETTINGS.md#deactivate-closes-every-way-in-and-keeps-everything)). better-auth's own ban, in its admin plugin, ended browser sessions only and left app passwords working, which is why Eigen keeps its own column. Deleting the account or resetting its password still locks someone out for good: either ends their sessions, app passwords and SSO logins and, within 15 s, closes their open collab sockets and event streams ([COLLAB.md](COLLAB.md#live-reading-and-the-session-are-checked-at-open-and-every-15-s-write-on-every-edit)). After a delete an SSO member is switched off at their login system too, since its next sign-in would make a new account, and so would the login system's next SCIM change for them ([SSO.md § A login system deactivates the people it removes, over SCIM](SSO.md#a-login-system-deactivates-the-people-it-removes-over-scim)).

Accepted: a build from before Deactivate doesn't know `deactivated_at`, so rolling back to one, or restoring an archive made now on one, lets every deactivated person sign in again with their password and app passwords; their sessions stay deleted. After updating again the column is back, but a session or IMAP connection opened during the rollback survives, since the check runs only when one is made, so an admin deactivates them again. Reopen if rollbacks stop being rare.

## The owner and admins sign in with a password

The owner and admins never sign in through a sign-in provider ([SSO.md](SSO.md#the-guards-check-every-sso-login-before-anything-is-written)). The SSO callback (`validateSsoLogin` in `apps/api/src/lib/auth/sso.ts`) refuses anyone whose org role is set and not exactly `member`, so a stored comma list fails closed. For the same reason the Users page gives an SSO state only to a plain member.

Making someone an admin is the role route, and it keeps that rule. A promotion sets a password first when the account has no password or has any SSO login (`promotionNeedsPassword` in `apps/api/src/lib/user/member.ts`), because a member who signs in by SSO has no password, and only a password reset ends an SSO login's sign-ins. Each row of `GET /settings/users` carries that answer, so Save in Admin opens **Make admin** for such a person, and the route refuses the promotion without a password. With one, the route resets the password (`resetUserPassword`), which ends their sessions, app passwords and SSO logins and clears the mark, then clears the mark on every promotion and writes the role. A member with a password and no SSO login keeps everything. A sign-in in flight during a promotion is in [SSO.md § A password reset or a promotion ends SSO](SSO.md#a-password-reset-or-a-promotion-ends-sso). All checks come before the first write, and a failure past the password leaves it set, so the dialog stays open and a retry with the same password finishes.

The organization's invitation routes are in `disabledPaths`, since an invitation could give an org role past the route, and so is `/unlink-account`, since an unlinked login would let its sessions outlive a promotion that needs no password. `/update-user` is there too, since it takes a name of any length or none, for a guest as well, and the name is copied into other people's notifications. A member's name changes through their own contact card (`updateUser` in `apps/api/src/lib/user/user.ts`), which cuts it to `MEMBER_NAME_MAX_LENGTH`.

## Teams are flat groups with no roles

A team serves two purposes: an ACL group (share with `team_{id}` instead of emails) and the owner of shared drives. A team member row has no role, so every member is equal. Adding a member runs `reconcileShares` for the team, which delivers the shares already made to it. Accepted: a join, a leave or a change to a team's mounts sends no event, so another tab shows the new team drives once its team list (`useMyTeams`, two minutes stale) refetches on a refocus, or on a reload. Reopen if that delay bites, with a shorter stale time rather than a new event.

Team routes (`apps/api/src/routes/team.ts`) use two guards from `apps/api/src/lib/auth/access.ts`. `requireTeamAccess` lets an org admin or owner in without membership and otherwise demands membership of that team; members may read the team's members and settings. The settings file also holds the mounts, so the settings route answers with the fields a member may read, named one by one, and a field added to the file stays private until it is named there. `requireTeamAdmin` demands org admin or owner, so only they read the team's mounts and change team settings, mounts, calendar and avatar. No route answers with a mount's S3 secret, to them either, and they test or harden a saved mount's bucket through the mount (`POST /team/:ownerId/mount/:mountId/s3check`, `.../s3harden`). A team's archive holds the secret, so only the owner backs one up or downloads it ([BACKUP.md](BACKUP.md#the-owners-home-is-backed-up-and-restored-by-the-owner-alone), [SERVER-SETTINGS.md § Settings are the owner's, the pages admins need are theirs too](SERVER-SETTINGS.md#settings-are-the-owners-the-pages-admins-need-are-theirs-too)).

## Every team route takes the prefixed team id

Team routes take `:ownerId` in its `team_{teamId}` form, not the bare team id. Every route parses it first (`teamId()` in `apps/api/src/routes/team.ts`) and answers 400 to an id that is not a team id, since `parseOwnerId` reads a bare id as a *user* id. Build the segment with `teamOwnerId(teamId)`. `useTeamMembers(teamId)` (`packages/lib/src/core/team/hooks/`) takes the raw id and wraps it itself.

## A team drive starts empty and its calendar starts off

`TeamHome` (`apps/api/src/lib/home/team-home.ts`) runs as a synthetic user with id `team_{teamId}` and holds a Drive, a Calendar and a Mail, with no contacts or notifications. Its Mail opens a mailbox only while the team has one ([§ A team's mail is off, a copy to every member or a mailbox](#a-teams-mail-is-off-a-copy-to-every-member-or-a-mailbox)). Its folder and idle window are in [STORAGE.md](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle). It starts with zero mounts: an admin adds each drive from the Admin app (`TeamHome.addMount`), which opens the mount before it saves it, so a closing home that refuses the mount keeps no record of it. A drive's new storage or on/off switch closes the whole team home ([STORAGE.md](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle)). The calendar is off until an admin turns it on (`settings.calendar.enabled`), and while off the calendar getter answers 404. Team settings live in the team's `settings.json` (`JsonStore<TeamSettings>`).

Nobody signs in to Eigen as a team, so members reach its data through their own account: its drives through `SharedDrive`, where they count as co-owners ([ACL.md § Design Decisions](ACL.md#design-decisions)), and its calendar and its mail through a check that they are a member now (`requireSelfOrMember` in `apps/api/src/lib/auth/access.ts`). Only a mail app signs in with the team's address, on the member's own app password ([IMAP.md](IMAP.md#a-team-mailbox-opens-with-a-members-own-app-password)).

## A team's mail is off, a copy to every member or a mailbox

A team has no mail until an org admin picks one of two kinds in the team's settings in Admin, where the choice shows only while hosted mail is on. Teams use a shared address in two ways, and one choice can't serve both. For `board@` everyone should see each message, so each member gets a copy. For `support@` whoever picks a message up answers it, so all members work from one mailbox.

| Choice | Row | Who gets the mail | Writes and organizes events as the team |
|---|---|---|---|
| Off | none | nobody, the address is refused | no |
| Copy to every member | `mailbox = 0`, `internal_only` either way | each member, in their own mailbox | no, as its mail never reaches the team's Home |
| Team mailbox | `mailbox = 1`, `internal_only = 0` | the team's own mailbox ([MAIL.md](MAIL.md#a-team-mailbox-is-one-mailbox-its-members-share)) | yes ([CALENDAR.md](CALENDAR.md#a-team-with-a-mailbox-organizes-its-events)) |

Both choices live on the address's row, because Postfix asks about the address for every message and must not open a team's Home for the answer. A Home decides once, as it opens, whether it has a mailbox, so turning a mailbox on or off closes the team's Home, and the team's open documents reconnect. Turning it off keeps the mail on disk, out of sight and counting toward the team's storage ([QUOTA.md](QUOTA.md#what-the-home-data-budget-counts)), and turning it on again shows it.

A team's aliases ([§ A team's aliases are marked rows of the same table](#a-teams-aliases-are-marked-rows-of-the-same-table)) follow the choice, since their mail goes wherever the main address's goes. Switching between copies and a mailbox keeps them, and Off removes them with the main address, which Admin says before the save.

Accepted: an admin who changes the choice while that team is being backed up makes the backup fail, with an error in Admin, since the Home closes under it. Reopen if admins meet it.

## A team's mail address is a row in users3.db

The address is a row of the `mail_address` table in `users3.db`, not a field of the team's `settings.json`, because whoever looks up an address, such as the account hook or a share, must read one server-wide index. A row names a team or a user, never both, its `mailbox` flag says whether it is a team mailbox, and its `internal_only` flag, off by default, whether it refuses mail from outside the server. `PUT /team/:ownerId/address` sets the address and both flags together, refuses Internal only on a mailbox with a 400, since a mailbox that writes to the world must hear its answers, and deletes the team's rows for a null address, which frees them. Only setting an address needs hosted mail: clearing one works with mail off too, or an address left from before would keep an account of that name from being made. The settings route adds all three to what members read, with whether any active member has a mailbox here (`teamMembersWithMailbox` in `apps/api/src/lib/team/team-address.ts`, which Postfix's expansion uses too), and none of them enters the file. The default team takes an address like any other team.

`addressOwner` (`apps/api/src/lib/user/address-owner.ts`) is the one answer to who owns an address: on the mail domain a team's main address, then an account, then a team's alias, then a role address; off it only an account. A team's main address comes first because an account can still end up beside one, through a sign-up racing the admin's save or a per-home restore, and it must not take the team's mail. An alias yields to an account, so nobody loses their own mail to a team. A row counts only on the mail domain, so an outside person with the same address is not kept out of shares, guest lists and sign-up. A reserved name is no owner: whoever hands an address out refuses it, the account hook every name `username.ts` (`packages/lib/src/validation/`) reserves and a team's address only the names reserved for everyone. So a team may take `support@` and the other names reserved for people only, while the role addresses and the names certificate authorities mail to stay blocked for everyone.

A renamed address stays with the team as an alias, so mail that still goes to it arrives, an outside guest's answer to an invitation included. It is free for others once an admin removes it there.

Accepted: an org that runs `sales@` as a shared account can't turn it into a team address, since an account's address can't change and deleting the account deletes its mailbox. The admin moves the mail out over IMAP first and then deletes the account. Reopen if an admin asks for it.

Accepted: an account that does end up beside a team's main address, which takes a race or a restore, loses that address's mail to the team. The web app still sends from it. A mail app doesn't: while the team has a mailbox the login is the team's, and with copies the `mailbox` map finds nobody who may send from the address ([MAIL.md](MAIL.md#submission-is-held-to-the-logins-own-address)). Reopen if one turns up.

Accepted: while hosted mail is off, Admin hides a team's addresses, so addresses saved before can be cleared only through `PUT /team/:ownerId/address`: all of them with `address: null`, one alias with `remove`. Turning hosted mail off on a running server is rare. Reopen if an admin gets stuck on it.

Accepted: when a save of the team's settings fails after its address was written, and the admin then puts the address choice back in the same open form, the form sees no change and what was written stays: the new address, or after a save to Off no address at all, with the aliases gone and mail refused. The team's page shows what is stored, and no stored mail is lost. It takes a failed save and a change of mind in one form. Reopen if an admin meets it.

## A team's aliases are marked rows of the same table

A team can have up to 30 aliases (`TEAM_ALIASES_MAX`), such as `contact@` and `press@` beside `support@`, and mail to them goes wherever mail to the main address goes. Each is a row of `mail_address` marked `alias`, so the address, the table's primary key, still has one owner whichever kind of row holds it. The team's one unmarked row is its main address and alone holds `mailbox` and `internal_only`, which `addressOwner` reads from it for an alias too; a partial unique index on `team_id` where `alias = 0`, made in `ensureAuthSchemaColumns`, keeps that row one. Only an org admin sets them, because an address speaks for the organization, and every member reads the list in the team's settings.

`PUT /team/:ownerId/address` changes one thing per request: it takes the main address with its two flags, or `{ add }` or `{ remove }` with one alias (`apps/api/src/lib/team/set-team-address.ts`). So two admins don't undo each other's aliases, a refused address holds up no other change, and adding one the team has or removing one it lacks does nothing. Adding needs hosted mail and a main address; removing needs neither. The cap holds for an added address only, so a rename at the cap still keeps the old address, as a 31st.

Naming one of the team's aliases as the main one swaps the two. An address in use is refused with a 409, which the form shows under the field. An alias takes any local part an SSO account may have, underscores included, up to 64 characters and minus the names reserved for everyone (`validateAliasLocalPart` in `username.ts`), so a leaver's address can pass to a team once the leaver's account is deleted; a deactivated account still holds it.

A team mailbox writes from its aliases too, in the web app and from a mail app signed in as the team; a team on copies writes from none of its addresses ([MAIL.md](MAIL.md#a-team-mailbox-is-one-mailbox-its-members-share)). A removed alias is free at once, mail to it is refused, and nobody writes from it any more. Deleting the team removes its rows, aliases included. The account hook and a per-home restore refuse a team's alias as they refuse its main one.

## A notification to a team goes to its members

Nobody signs in to Eigen as a team, so a notification addressed to a team id goes to every member except the actor, and so does its email. Only an access request on a team-owned path is addressed to a team ([GUEST-ACCESS.md](GUEST-ACCESS.md#an-access-request-notifies-the-owner-and-never-reveals-the-path)). The team's `notifyMembers` setting (missing means on) turns both off, from the admin team detail page. The default team holds every new user, so a request on its drive reaches nearly everyone, and an admin who finds that too loud switches it off there.

## A team avatar is one file, and the admin page busts its cache

Org admins set a team avatar from the admin team detail page (`POST`/`DELETE /team/:ownerId/avatar`, gated by `requireTeamAdmin`). Storage mirrors the user-avatar pipeline: one webp at `data/server/avatars/team_{teamId}.webp`, written via `writeTeamAvatar` in `lib/user/profile.ts`. File existence is the only source of truth: no settings pointer, no schema column. Deleting the team removes the file (`afterDeleteTeam`). Serving goes through `GET /p/avatar/team_{teamId}`, falling back to an SVG of seven circles in the team's color ([CONTACTS.md](CONTACTS.md#a-person-without-a-photo-has-a-picture-in-their-own-color)), with the same 24h public `Cache-Control` as user avatars.

The team filename is stable, unlike the per-upload UUID of a user avatar, so the editing surface would show the browser-cached copy. The admin team detail page appends a client-generated `?v={timestamp}` on mount, on team switch, and after upload or remove. A `?v` value must never repeat across page loads, because a repeated value serves the stale cache entry: never use a counter. Other surfaces accept up to 24h of staleness.

## An owner ID says which kind of home it names

Every drive route is `/drive/:ownerId/:mountId/...`, and `ownerId` encodes the type. `parseOwnerId` (`packages/lib/src/types/owner.ts`) reads it:

| Type | Format          | Home |
|------|-----------------|------|
| User | 32-character auth id | `UserHome`, or `GuestHome` for a guest |
| Team | `team_{teamId}` | `TeamHome` |
| Org  | `org_{orgId}`   | `OrgHome` |

Anything else, an address included, is `invalid`, which `getHome` answers with 400: an address names a mailbox, never a Home. A user's owner id is the user id itself. Build the others with `teamOwnerId` and `orgOwnerId`.

`getHome(ownerId)` (`apps/api/src/lib/home/get-home.ts`) dispatches on the type and checks that the user, team or org exists. `getSharedDrive(ownerId, user)` (`apps/api/src/lib/drive/get-drive.ts`) hands the owner their own `Drive` and wraps any other home in a `SharedDrive`.

`OrgHome` has no services, only its folder. The one `org_` id the code builds is the whole-server backup's: its jobs and its manifest carry `orgOwnerId(orgId)` as their owner (`apps/api/src/lib/backup/server-job.ts`), and nothing resolves a Home from it.

## A team ACL entry resolves through memberships

A team entry is `{ id: 'team_xyz', read: true, write: false }`. `canRead` and `canWrite` parse it and check `getMemberships(userId)` (`apps/api/src/lib/user/user.ts`), which returns `{ orgIds, teamIds }`. `filterRedundantACL()` leaves out a new team entry on a path that team owns. The rest of the model is in [ACL.md](ACL.md).

## The Admin app is for org admins and owners

`apps/admin/` reads the members and manages the teams through better-auth's client (`authClient.organization.*`), and everything else, creating people and changing roles included, through Eden. The route guard in `_auth.tsx` reads the caller's own org role (`useOrgRole` in `packages/lib/src/core/admin/hooks/use-is-admin.ts`, which `useIsAdmin` and `useIsOrgOwner` share) and shows an access-denied `EmptyState` to anyone who is not `admin` or `owner`. The app switcher shows "Admin" only to them. The admin hooks are in `packages/lib/src/core/admin/hooks/` and the team hooks in `packages/lib/src/core/team/hooks/`. What each page does for the user is in the help center (`apps/index/src/data/support/admin/`).

The Users page (`GET /settings/users`) lists org members **and** orphans, non-guest accounts with no membership in the org, so an orphan is visible and can be deleted from its detail pane. `/members` redirects to `/users`.

## Deleting a user runs one teardown from every entry point

`teardownUserData` (`apps/api/src/lib/user/delete-user.ts`) runs from the `databaseHooks.user.delete.before` hook in `auth.ts`, the one hook every better-auth deletion path passes through while the user row still exists. It first ends the open IMAP sessions on the user's own address (`kickAddress`, [IMAP.md § A sign-out ends the open IMAP sessions](IMAP.md#a-sign-out-ends-the-open-imap-sessions)), since a session left open could write their Maildir again once the home is gone. The home's deletion mark, set in the next step, refuses a mail app that reconnects after that; one that reconnects in the moment between gets in, which IMAP.md accepts. Its next two steps are `deleteHomeData` (`apps/api/src/lib/home/delete-home.ts`), which deleting a team shares:

1. Answers 409 while a restore, safety-copy delete or backup capture holds the home's job slot ([BACKUP.md](BACKUP.md#one-job-per-home-at-a-time-and-the-user-keeps-working)), since that work may hold the only good copy of the home and a capture reads through the live Home. Only then evicts the cached Home (closes its databases), and checks the slot again past that await
2. Deletes the home folder (`data/home/{userId}/`, or the guest home for a guest) and the safety copies a restore left beside it ([BACKUP.md](BACKUP.md#a-safety-copy-stays-until-it-or-its-user-is-deleted)), then, in the background, every object their `s3` mounts name in a bucket (`collectHomeObjects` and `deleteBucketObjects` in `apps/api/src/lib/backup/safety-copy.ts`). The folders go with an awaited `fsp.rm`, since a synchronous delete of a home of 100,000 mail files held the event loop for 21 s. Right after the second slot check, with no await between, each folder is renamed to a restore staging name beside it (`buildRestoreStagingDir`), so from then on a reader, such as the admin Users page sizing the home or a safety-copy restore, finds no folder and can't open a file in a tree being removed. Every scan of the homes folders skips that name, a second deletion of the owner finds nothing to remove, and a boot removes a renamed folder a crash left ([BACKUP.md](BACKUP.md#boot-recovery-finishes-or-undoes-an-interrupted-restore)). The deletion mark (`markHomeDeleting`) keeps an open of the Home answering 404 until the owner's row is gone. The keys are read before the folders go, since nothing else records whose objects they are. A mount with no S3 config of its own is on the server's, as the live one is. Each bucket gets the keys as DeleteObjects requests of a thousand, one after another (`deleteMany`). A key the bucket keeps is logged and the object stays: a revoked bucket must not make a user undeletable. A bucket that is down fails each request whole, so it costs one failed request per thousand keys. Then the user's avatar file goes (`writeAvatar` with no picture), as `afterDeleteTeam` drops a team's
3. Cleans the share registry of the entries the user created. Entries addressed to a guest stay, so a guest who signs in again gets the same shares back, and no entry is addressed to a member ([GUEST-ACCESS.md](GUEST-ACCESS.md#the-share-registry-is-a-durable-record-not-a-queue))
4. Removes the auth rows that reference the user (org and team memberships, 2FA, API keys, mail addresses) through `authDeleteUserReferences`, and then ends the sessions on every team mailbox the user was in, since their mail app could sign back in to those for as long as the membership and the app password stand. The deletion is explicit because SQLite's CASCADE does nothing with `PRAGMA foreign_keys` off, and a leftover member row 500s `listMembers` org-wide.

The teardown reaches into no other home. A recipient's **Shared with me** rows stay and list nothing ([ACL.md](ACL.md#shared-with-me-reads-each-path-from-its-owner)), and ACL entries naming the user stay on other owners' paths ([ACL.md](ACL.md#an-acl-entry-naming-a-deleted-person-stays)).

Every entry point funnels through better-auth's `deleteUser` (sessions and accounts, then the user row, with the hook firing before the user row goes):

- `DELETE /settings/user/:userId`: the admin route
- inactive-guest cleanup (system, no session)

Both call `deleteUserCompletely`, which goes through `auth.$context.internalAdapter.deleteUser()`.

A hook error aborts the user-row deletion (fail-closed). Sessions and accounts are already gone at that point, and nothing rolls them back, so a 409 from the hook would leave the user signed out with no password. `deleteUserCompletely` therefore checks the home's job slot before better-auth deletes anything, and the hook's check is the backstop. better-auth answers any error that is not its own `APIError` with a 500, so `busyHomeAsConflict` in `auth.ts` turns the backstop's 409 into a `CONFLICT`, as it does for a team. Retrying a deletion the hook aborted completes it.

The admin route has `requireAdmin`, a 400 for your own account and a 400 for the owner. The frontend is `useDeleteUser(organizationId)` in `packages/lib/src/core/admin/hooks/use-members.ts`, behind a confirmation in the user's danger zone.

## Deleting a team deletes its files

`teardownTeamData` (`apps/api/src/lib/team/delete-team.ts`) runs from the `organizationHooks.beforeDeleteTeam` hook in `auth.ts`, while the team row still exists. The hook first refuses the default team (`defaultTeamId`) with a 403: its drive is the org-wide one every member joins, and the teardown can't be undone. The admin team detail hides its bin and says why, by comparing the team with the public config's `defaultTeamId`, so the 403 only meets a caller outside the app. It first ends the open IMAP sessions on the team's mailbox, then runs `deleteHomeData` on the team's home (`data/team/{teamId}/`), so the team's folder, its mailbox included, its safety copies and every object its `s3` drives name go as a user's do, and a busy job slot answers 409 and keeps the team. It then drops the share-registry rows from and to `team_{teamId}`, since nobody can reach a share with a team that is gone, and last the team's mail address, so a refused teardown keeps it. better-auth's `removeTeam` deletes nothing before this hook, so a refusal needs no early check, unlike a user's deletion. The hook turns the slot's `ApiError` 409 into a `CONFLICT` through `busyHomeAsConflict`, as the user hook does. `afterDeleteTeam` then drops the team avatar. The admin's confirmation and the help center both say the team's files are deleted.

A team's teardown reaches into no other home either, so recipients' **Shared with me** rows of the team stay and list nothing ([ACL.md](ACL.md#shared-with-me-reads-each-path-from-its-owner)).

## What we could add next

- An admin could turn a shared account such as `sales@` into a team's address in one step.

The detail, sizes and decisions are in [ROADMAP.md § Mail pack](ROADMAP.md#mail-pack).

## See also

- [ACL.md](ACL.md): sharing, team entries and reconciliation
- [GUEST-ACCESS.md](GUEST-ACCESS.md): guests, who never join the org
- [STORAGE.md](STORAGE.md): homes, their folders and idle windows
- [SERVER-SETTINGS.md](SERVER-SETTINGS.md): the owner's settings and the admin routes
