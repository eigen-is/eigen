# Organizations & Teams

> **TLDR:** Eigen is single-org and self-hosted: setup creates one organization and every user joins it. Teams are flat groups inside it, used as ACL groups and as owners of shared drives (`TeamHome`). The data model is better-auth's `organization()` plugin (`apps/api/src/lib/auth/auth.ts`), and owner IDs carry their type as a prefix: a bare id is a user, `team_` a team, `org_` the org. Not obvious from the code: teams have no roles of their own, so managing a team is an org admin's job; team routes want the prefixed `team_` id; the org owner is out of reach of the admin plugin; every way to delete a user runs one teardown; and deleting a team deletes its files the same way.

Users, the org, its members and its teams are rows in one server-wide auth database that better-auth manages (`users3.db` in `data/server/`). The rest of Eigen meets them in three places. Each user and each team owns a Home, the folder that holds its data ([STORAGE.md § A Home is loaded on demand](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle)), and every route names the Home it acts on by its owner id. The ACL takes a team as one more kind of entry, so **Share with team** reaches whoever is in the team today ([ACL.md](ACL.md)). And the org role decides who may use the Admin app (`apps/admin/`), where admins add people, teams and team drives.

## One org, created at setup, and everyone joins it

Setup creates the organization with a system call (`auth.api.createOrganization` with no session) and pins its id in the server config. `allowUserToCreateOrganization: false` blocks every other creation, so a user can't spin up an org they own and escalate past `requireAdmin`. The plugin runs with teams enabled and the `apiKey()` plugin beside it. Its default 100-member cap is lifted (`membershipLimit`), because the cap fails every user creation past the hundredth in the create hook.

Every new non-guest user joins as `member` in `databaseHooks.user.create.after`. It runs no reconciliation of its own, because no share waits for a member's account: a share names a member by id, which exists only once the account does, so only the default team's shares reach the new member, through the team join ([ACL.md § Reconciliation](ACL.md#reconciliation)). Every sign-in re-attempts the join when the membership row is missing (`ensureDefaultOrgMembership` from `databaseHooks.session.create.after`). The sign-up join only logs a failure, so sign-in is its repair path: without it, an account whose join failed stays outside the org and invisible in Admin → Users. Guests never join ([GUEST-ACCESS.md](GUEST-ACCESS.md)).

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

Eigen has exactly one owner, the setup admin, and nobody changes the owner's row. An admin changes member and admin roles, but `beforeUpdateMemberRole` in `apps/api/src/lib/auth/auth.ts` refuses any new role whose list includes `owner`, the owner's own row included, because `requireOwner` and `getOrgOwner` look for one row whose role is exactly `owner`.

Accepted: an owner row that holds a role list such as `owner,admin` can't be repaired through the API, since the hook refuses a list with `owner` and better-auth refuses to take the role from the last owner. No screen offers such a list. Reopen if a server turns up with one.

`requireAdmin` and `requireOwner` (`apps/api/src/lib/auth/access.ts`) read the org role. Which settings route is whose, and the Admin app's `_owner` guard, are in [SERVER-SETTINGS.md](SERVER-SETTINGS.md#settings-are-the-owners-the-pages-admins-need-are-theirs-too).

## The owner is out of reach of the admin plugin

Every org admin also holds better-auth's `user.role: 'admin'`, which lets the admin plugin act on any user past Eigen's own checks. So `/admin/impersonate-user` is in `disabledPaths`, and a `hooks.before` on `/admin/*` (`apps/api/src/lib/auth/auth.ts`) refuses a call that targets the owner unless the owner makes it. An admin can neither demote, delete, rename nor sign in as the owner. Eigen's own routes hold the same line: deleting the owner answers 400, and only the owner resets the owner's password ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#an-admin-password-reset-revokes-every-way-in)). Only the owner reaches the backups of the owner's home, its archives, safety copies and jobs alike, since its archive holds the owner's password hash and mount keys, and a restore replaces the owner's data ([BACKUP.md](BACKUP.md#the-owners-home-is-backed-up-and-restored-by-the-owner-alone)). The Admin app hides the Backup section on the owner's account, as it hides Reset password and Delete, except for the owner. `/admin/ban-user` and `/admin/unban-user` are in `disabledPaths` too: Eigen offers no bans, because a ban would end a user's browser sessions only. The admin role Eigen gives the plugin has no ban permission either, so `update-user` and `create-user` refuse the `banned` fields. To lock someone out, an admin deletes the account or resets its password, which ends their sessions, app passwords and SSO logins and, within 15 s, closes their open collab sockets and event streams ([COLLAB.md](COLLAB.md#live-reading-and-the-session-are-checked-at-open-and-every-15-s-write-on-every-message)). An SSO member is switched off at their login system too, since after a delete its next sign-in makes a new account. A `banned` flag set before those paths closed still refuses the browser sign-in and every password over mail and DAV, an app password included, and nothing in Eigen lifts it, so the operator clears it in `data/server/users3.db`: `UPDATE user SET banned = 0, ban_reason = NULL, ban_expires = NULL WHERE email = '…';`. The plugin knows two roles, `admin` and `user`, so `set-role`, `create-user` and `update-user` refuse any other, and the same hook refuses `/admin/set-role` and `/admin/update-user` on a guest: a guest's account belongs to the emailed-code sign-in, and nothing turns a guest into a user ([GUEST-ACCESS.md](GUEST-ACCESS.md)).

## The owner and admins sign in with a password

Whoever holds the owner's or an admin's role, in `user.role` or the org role and also as part of a comma list, never signs in through a sign-in provider ([PROPOSAL_SSO.md](proposals/PROPOSAL_SSO.md)). The SSO callback refuses them, and giving someone either role, by any route, takes away what an SSO login gave them: `dropSsoOfAdmin` in `apps/api/src/lib/auth/sso.ts` runs after every write to a user row or an org role through better-auth and, when the person still has an SSO login, deletes it, clears the mark that would link one again, and ends every session and app password, as an admin's password reset does. A person with no SSO login keeps everything. So the organization's invitation routes are in `disabledPaths`, since an invitation could give an org role past these hooks and people join through the waitlist or an admin anyway, and so is `/unlink-account`, since an unlinked login would let its sessions outlive a promotion.

An account that SSO created has no password, and the promotion deletes its only way in, so the Admin app sets a password before the role. Saving the admin role on a member whose state is `linked` opens a password prompt, and `useMakeAdminWithPassword` (`packages/lib/src/core/admin/hooks/use-members.ts`) resets the password first, then writes both roles. In that order a failed write keeps the new password and the prompt stays open, so a retry sends the same password and the role again. The role write sets the org role first and `user.role` second: when the first fails the person is still a member, whose state is `eligible`, and when the second fails the org role is already admin. An `allowed` or `eligible` member has no SSO login to lose, so Save promotes them with no prompt.

A demotion goes the other way, `user.role` first, so a refused second write never leaves the admin plugin's powers behind a row that reads Member. So every role save in the Admin app reads the members and users again, whether it succeeded or failed.

Accepted: a promotion decided from a stale row, or of an `allowed` member who has no password, can leave the new admin with no way in until an admin resets their password. The Admin app asks for a password only from the state of the row it shows, and the browser's role writes can't check that state again. The real fix is the [ROADMAP.md](ROADMAP.md) row "One write for a member's role".

Accepted: a promotion that lands in the milliseconds between the callback's refusal and its writes leaves the new admin with an SSO login and the session it made, until the next write to their account or org role through better-auth takes both away. It needs the person's own sign-in at the moment an admin promotes them. Closing it would need a session to record how it was made, which is a migration.

Accepted: a person's first SSO sign-in that lands in the few milliseconds while an admin resets their password or promotes them, or that was already past the provider's check when the owner removed the provider, can keep its login or its session, because each clean-up sweeps the rows that exist at that moment (`revokeSignIns` in `apps/api/src/lib/auth/sso.ts`, `removeSsoProvider` in `apps/api/src/lib/auth/sso-providers.ts`). Closing it would need a second check at every write. Reopen if it shows up outside a forced test.

The clean-up deletes the SSO login last, so a step that fails leaves it, and the next write to the account or the org role through better-auth, such as an admin's edit, runs the whole clean-up again. A person's own change to their name or picture is Eigen's own write and runs nothing.

## Teams are flat groups with no roles

A team serves two purposes: an ACL group (share with `team_{id}` instead of emails) and the owner of shared drives. A team member row has no role, so every member is equal. Adding a member runs `reconcileShares` for the team, which delivers the shares already made to it.

Team routes (`apps/api/src/routes/team.ts`) use two guards from `apps/api/src/lib/auth/access.ts`. `requireTeamAccess` lets an org admin or owner in without membership and otherwise demands membership of that team; members may read the team's members and settings. `requireTeamAdmin` demands org admin or owner, so only they read the team's mounts, which carry the S3 secret, and change team settings, mounts, calendar and avatar.

## Every team route takes the prefixed team id

Team routes take `:ownerId` in its `team_{teamId}` form, not the bare team id. Every route parses it first (`teamId()` in `apps/api/src/routes/team.ts`) and answers 400 to an id that is not a team id, since `parseOwnerId` reads a bare id as a *user* id. Build the segment with `teamOwnerId(teamId)`. `useTeamMembers(teamId)` (`packages/lib/src/core/team/hooks/`) takes the raw id and wraps it itself.

## A team drive starts empty and its calendar starts off

`TeamHome` (`apps/api/src/lib/home/team-home.ts`) runs as a synthetic user with id `team_{teamId}` and holds a Drive and a Calendar, with no mail, contacts or notifications. Its folder and idle window are in [STORAGE.md](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle). It starts with zero mounts: an admin adds each drive from the Admin app (`TeamHome.addMount`), which opens the mount before it saves it, so a closing home that refuses the mount keeps no record of it. A drive's new storage or on/off switch closes the whole team home ([STORAGE.md](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle)). The calendar is off until an admin turns it on (`settings.calendar.enabled`), and while off the calendar getter answers 404. Team settings live in the team's `settings.json` (`JsonStore<TeamSettings>`).

No team user ever logs in, so team members always reach team data through `SharedDrive`, where they count as co-owners ([ACL.md § Design Decisions](ACL.md#design-decisions)).

## A notification to a team goes to its members

No one signs in as a team, so a notification addressed to a team id goes to every member except the actor, and so does its email. Only an access request on a team-owned path is addressed to a team ([GUEST-ACCESS.md](GUEST-ACCESS.md#an-access-request-notifies-the-owner-and-never-reveals-the-path)). The team's `notifyMembers` setting (missing means on) turns both off, from the admin team detail page. The default team holds every new user, so a request on its drive reaches nearly everyone, and an admin who finds that too loud switches it off there.

## A team avatar is one file, and the admin page busts its cache

Org admins set a team avatar from the admin team detail page (`POST`/`DELETE /team/:ownerId/avatar`, gated by `requireTeamAdmin`). Storage mirrors the user-avatar pipeline: one webp at `data/server/avatars/team_{teamId}.webp`, written via `writeTeamAvatar` in `lib/user/profile.ts`. File existence is the only source of truth: no settings pointer, no schema column. Deleting the team removes the file (`afterDeleteTeam`). Serving goes through `GET /p/avatar/team_{teamId}`, falling back to the deterministic team SVG, with the same 24h public `Cache-Control` as user avatars.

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

A team entry is `{ id: 'team_xyz', read: true, write: false }`. `canRead` and `canWrite` parse it and check `getMemberships(userId)` (`apps/api/src/lib/user/user.ts`), which returns `{ orgIds, teamIds }`. `filterRedundantACL()` drops a team entry on a path that team owns. The rest of the model is in [ACL.md](ACL.md).

## The Admin app is for org admins and owners

`apps/admin/` manages members and teams through better-auth's client (`authClient.organization.*`) and everything else through Eden. The route guard in `_auth.tsx` fetches the org members and shows an access-denied `EmptyState` to anyone who is not `admin` or `owner`. The app switcher shows "Admin" only to them. The admin hooks are in `packages/lib/src/core/admin/hooks/` and the team hooks in `packages/lib/src/core/team/hooks/`. What each page does for the user is in the help center (`apps/index/src/data/support/admin/`).

The Users page (`GET /settings/users`) lists org members **and** orphans, non-guest accounts with no membership in the org, so an orphan is visible and can be deleted from its detail pane. `/members` redirects to `/users`.

## Deleting a user runs one teardown from every entry point

`teardownUserData` (`apps/api/src/lib/user/delete-user.ts`) runs from the `databaseHooks.user.delete.before` hook in `auth.ts`, the one hook every better-auth deletion path passes through while the user row still exists. Its first two steps are `deleteHomeData` (`apps/api/src/lib/home/delete-home.ts`), which deleting a team shares:

1. Answers 409 while a restore, safety-copy delete or backup capture holds the home's job slot ([BACKUP.md](BACKUP.md#one-job-per-home-at-a-time-and-the-user-keeps-working)), since that work may hold the only good copy of the home and a capture reads through the live Home. Only then evicts the cached Home (closes its databases), and checks the slot again past that await
2. Deletes the home folder (`data/home/{userId}/`, or the guest home for a guest) and the safety copies a restore left beside it ([BACKUP.md](BACKUP.md#a-safety-copy-stays-until-it-or-its-user-is-deleted)), then, in the background, every object their `s3` mounts name in a bucket (`collectHomeObjects` and `deleteBucketObjects` in `apps/api/src/lib/backup/safety-copy.ts`). The keys are read before the folders go, since nothing else records whose objects they are. A mount with no S3 config of its own is on the server's, as the live one is. The deletes go eight at a time per bucket. A delete the bucket refuses is logged and the object stays: a revoked bucket must not make a user undeletable. After ten refusals in a row the bucket's remaining objects are counted as failed without a request each. Then the user's avatar file goes (`writeAvatar` with no picture), as `afterDeleteTeam` drops a team's
3. Cleans the share registry of the entries the user created. Entries addressed to a guest stay, so a guest who signs in again gets the same shares back, and no entry is addressed to a member ([GUEST-ACCESS.md](GUEST-ACCESS.md#the-share-registry-is-a-durable-record-not-a-queue))
4. Removes the auth rows that reference the user (org and team memberships, 2FA, API keys) through `authDeleteUserReferences`. The deletion is explicit because SQLite's CASCADE does nothing with `PRAGMA foreign_keys` off, and a leftover member row 500s `listMembers` org-wide.

The teardown reaches into no other home. A recipient's **Shared with me** rows stay and list nothing ([ACL.md](ACL.md#shared-with-me-reads-each-path-from-its-owner)), and ACL entries naming the user stay on other owners' paths ([ACL.md](ACL.md#an-acl-entry-naming-a-deleted-person-stays)).

Every entry point funnels through better-auth's `deleteUser` (sessions and accounts, then the user row, with the hook firing before the user row goes):

- `DELETE /settings/user/:userId`: the admin route, where `deleteUserCompletely` delegates to `auth.api.removeUser()`
- better-auth's raw `POST /auth/admin/remove-user`: the same teardown through the hook
- inactive-guest cleanup (system, no session): `deleteUserCompletely(id, null)` goes through `auth.$context.internalAdapter.deleteUser()`

A hook error aborts the user-row deletion (fail-closed). Sessions and accounts are already gone at that point, and nothing rolls them back, so a 409 from the hook would leave the user signed out with no password. `deleteUserCompletely` and `hooks.before` on `/admin/remove-user` therefore check the home's job slot before better-auth deletes anything, and the hook's check is the backstop. better-auth answers any error that is not its own `APIError` with a 500, so `busyHomeAsConflict` in `auth.ts` turns the backstop's 409 into a `CONFLICT`, as it does for a team. Retrying a deletion the hook aborted completes it.

The guards hold on both routes. The Eigen route has `requireAdmin`, a 400 for your own account and a 400 for the owner. better-auth's `/admin/remove-user` rejects a non-admin (403) and self-removal (400) itself, and `hooks.before` keeps it off the owner, so the raw endpoint bypasses nothing. The frontend is `useDeleteUser(organizationId)` in `packages/lib/src/core/admin/hooks/use-members.ts`, behind a confirmation in the user's danger zone.

## Deleting a team deletes its files

`teardownTeamData` (`apps/api/src/lib/team/delete-team.ts`) runs from the `organizationHooks.beforeDeleteTeam` hook in `auth.ts`, while the team row still exists. The hook first refuses the default team (`defaultTeamId`) with a 403: its drive is the org-wide one every member joins, and the teardown can't be undone. The admin team detail hides its bin and says why, by comparing the team with the public config's `defaultTeamId`, so the 403 only meets a caller outside the app. It runs `deleteHomeData` on the team's home (`data/team/{teamId}/`), so the team's folder, its safety copies and every object its `s3` drives name go as a user's do, and a busy job slot answers 409 and keeps the team. It then drops the share-registry rows from and to `team_{teamId}`, since nobody can reach a share with a team that is gone. better-auth's `removeTeam` deletes nothing before this hook, so a refusal needs no early check, unlike a user's deletion. The hook turns the slot's `ApiError` 409 into a `CONFLICT` through `busyHomeAsConflict`, as the user hook does. `afterDeleteTeam` then drops the team avatar. The admin's confirmation and the help center both say the team's files are deleted.

A team's teardown reaches into no other home either, so recipients' **Shared with me** rows of the team stay and list nothing ([ACL.md](ACL.md#shared-with-me-reads-each-path-from-its-owner)).

## See also

- [ACL.md](ACL.md): sharing, team entries and reconciliation
- [GUEST-ACCESS.md](GUEST-ACCESS.md): guests, who never join the org
- [STORAGE.md](STORAGE.md): homes, their folders and idle windows
- [SERVER-SETTINGS.md](SERVER-SETTINGS.md): the owner's settings and the admin routes
