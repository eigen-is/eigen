# Server Settings

> **TLDR:** A server keeps two JSON files in `data/server/`. `settings.json` holds the runtime settings the owner edits in the Admin app (`apps/api/src/lib/config/server-settings.ts`). `config.json` is the identity file (`server-config.ts`): the auth secret and what setup recorded. Neither holds the web address, whether this server hosts mail, or the relay outbound mail goes through: those are environment. Not obvious from the code: the mail domain is recorded once and a boot on another one exits, a settings file that does not parse stops the boot instead of being overwritten, S3 becomes the default only while a saved config connects, and one sender rule in `buildMailOptions()` decides whether mail goes out as the person or "via" the organization.

Server settings decide how the server behaves for everyone: the storage budgets, where a new drive keeps its files, whether any address may ask for a guest sign-in code, which events also send an email, who a system mail is from, and the nightly backup. Each domain reads them where it acts, and admins read them for their own pages. They sit in three places by how much a change costs. The environment is the shape of the deployment, which `./eigen setup` writes ([SELF-HOSTING.md](SELF-HOSTING.md)). `config.json` is fixed once setup completes, apart from the organization's name and its member domains. `settings.json` is what the owner may change at any time. Both files are kept by `JsonStore`, the same store behind every home's own settings.

## config.json is identity, settings.json is runtime

|  | `config.json` | `settings.json` |
|---|---|---|
| Holds | `secret`, `orgName`, `orgId`, `defaultTeamId`, `setupCompleted`, `setupCompletedAt`, `mailDomain`, `memberDomains` | quotas, mount defaults, onboarding, guests, landing, notifications, mail, backups, the security log's retention, whether 2FA is required |
| Written | The secret at first boot, `memberDomains` when a sign-in provider's domain is proven, the rest when setup completes | By the owner at runtime; setup writes the storage type and the sender |
| Changes after setup | `orgName` and `memberDomains` | Everything |

The secret is made at first boot and never changes, so a session signed in right after setup outlives the next restart. Setup writes `setupCompleted` last, so a failure in any earlier step leaves setup re-runnable (`completeSetup` in `apps/api/src/lib/setup/setup.ts`). The two stores are independent: the storage type and the S3 credentials are settings, under `defaults.mount`, and `config.json` has no storage field.

## The web address and the mail domain come from the environment

`getDomain()` reads `DOMAIN` and `getMailDomain()` reads `MAIL_DOMAIN`, falling back to `DOMAIN`. Both are what `./eigen setup` wrote to `.env.production`, because they are deployment identity: DNS, certificates and the addresses of the accounts Eigen makes depend on them. The Admin app shows both read-only. [Hosted mail and the relay are environment too](#hosted-mail-and-the-relay-are-environment-not-settings).

## Another site's page can't use a person's login

The web address is also the one origin whose pages may write to the API or open a WebSocket (`getTrustedOrigins()` in `apps/api/src/lib/auth/auth.ts`, which adds the dev servers' origins outside production). The API answers 403 to a request that names any other `Origin` and either writes (any method but GET, HEAD and OPTIONS) or opens a WebSocket. `Origin: null`, which a sandboxed page sends, counts as another site.

The session cookie's `SameSite=Lax` does not stop such a page. A page on a sibling subdomain, such as a login system's, still sends the cookie, and a page anywhere could sign a visitor in to a guest account of its own, where its maker reads what they do next. CORS only keeps a page from reading the answer: a plain form post needs no permission, the API parses a form where a route expects JSON, and CORS does not cover WebSockets. So one check in `apps/api/src/app.ts` runs before every route, better-auth's included, and a new route needs nothing of its own.

Three kinds of request pass. One without an `Origin` comes from a program such as a script or Postfix, since a browser names one on every form post and every WebSocket. One to `/dav` or `/webdav` signs in with a password and never with the cookie, and its client may name an origin of its own. And a GET passes because CORS already keeps its answer from the page, so a GET route must never make a change that matters.

The same page could also set a cookie for the whole parent domain, and so sign a visitor in to an account of its own without a request to the API. So on https every better-auth cookie, such as the session and the 2FA ones, is named `__Host-better-auth.…` (`advanced` in `auth.ts`), a name a browser takes only from this host, over https and with no `Domain`. Odd whitespace before that name makes it another name to a browser, so the check in `app.ts` answers 400 to a request whose `Cookie` header holds such a lookalike. Accepted: that browser stays out until its person clears the site's cookies, as a sibling could also keep them out with cookies too large to accept. On plain http, as in dev, the name has no prefix, since a browser would refuse it. A change of this name signs everyone out once and asks for the 2FA code again on every trusted browser.

The list is not better-auth's `trustedOrigins`, which also holds the private origins of sign-in providers (`EIGEN_SSO_PRIVATE_ORIGINS`): a login system's page has no business writing here. An SSO sign-in comes back as a GET, so it passes. A SAML login system would post its answer from its own page, so a SAML endpoint would need an exemption from this rule. `apps/api/src/test/app.test.ts` pins the rule.

## The mail domain is recorded once and never changes

Setup, the Admin app and the waitlist make their accounts on the mail domain, the owner's first, so those accounts sign in on no other one. The one exception is in the Admin app, where an admin may also create an account on a proven provider's domain, with a password for any role, or without one for a plain member ([SSO.md](SSO.md#an-existing-account-is-linked-only-once-an-admin-marked-it)). An account made at a first sign-in through a sign-in provider is on that provider's domain too ([SSO.md](SSO.md#a-providers-domain-becomes-a-member-domain-at-its-dns-check)). Setup records `MAIL_DOMAIN` as `mailDomain` in `config.json`. Once it is recorded, `./eigen setup` states it instead of asking and refuses a different `--mail-domain` (`apps/api/src/cli/configure.ts`).

At boot `assertMailDomainUnchanged()` compares `MAIL_DOMAIN` with the recorded value. On a mismatch it exits in production, naming the value to put back, and warns in development.

## Renaming the organization renames its default team

`orgName` is the one identity field an admin edits after setup (`memberDomains` grows only by a provider's DNS check, [SSO.md](SSO.md#a-providers-domain-becomes-a-member-domain-at-its-dns-check)) (`PUT /settings/organization`, `renameOrganization` in `apps/api/src/lib/org/org.ts`). The rename writes `config.json` and the better-auth organization. It also renames the default team, found by its pinned `defaultTeamId` ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#every-new-user-joins-the-default-team)), while it still carries the old name. A default team renamed by hand keeps its name, and so does every other team, even one named like the org. The web address and the mail domain stay. The page's save (`useSaveServerSettingsPage`) then invalidates the public config, which carries the name to every app, and the team lists and the admin users list, which carry the default team's.

## JsonStore merges onto defaults and fails closed

`JsonStore` (`apps/api/src/lib/core/json-store.ts`) is the persistence behind `settings.json`, `config.json` and every Home's `UserSettings` and `TeamSettings`.

- `load()` deep-merges the file onto the typed defaults, so a key added to the defaults gets its value without a migration.
- A file that can't be read or doesn't parse rejects the load, so the Home or the server fails to boot. Only a missing file (`ENOENT`) loads the defaults. Loading them on any other error, such as `EACCES`, would let the next `set()` write them over the real bytes.
- The merge recurses into plain objects only. An array or `null` in an update replaces the stored value whole, and an explicit `undefined` clears the key. That is how `routes/team.ts` clears a member override.
- `set()` writes a temp file and renames it over the old one, and rolls the in-memory state back when the write fails.
- The file appears at the first `set()`, not at `load()`.
- A settings PUT takes a partial update, so its typebox schema is `t.Optional` all the way down, matching the `DeepPartial` the store merges.
- An optional enum in a body is `optionalEnum` (`routes/shared-schemas.ts`), not a bare `t.Optional(t.UnionEnum(...))`. Elysia gives a `UnionEnum` its first value as its default and fills it into a body that leaves the field out, at least at the top level, so a save that sends only other fields would set `theme` to `light`, and a team mount added without a storage type got `local` instead of the server default. A `t.Union` of mapped `t.Literal`s is no way out: it loses the tuple, and the Eden client then types the field as `undefined`.

## What settings.json holds

The shape is `ServerSettings` in `packages/lib/src/types/settings.ts`, and the defaults are next to the store in `server-settings.ts`.

| Branch | What it decides | Where it is read |
|---|---|---|
| `quotas` | The per-user budgets, the per-file upload cap, trash retention | [QUOTA.md](QUOTA.md), [SOFT-DELETE.md](SOFT-DELETE.md) |
| `defaults.mount` | The storage backend of a new drive, and the S3 config it uses | [S3 becomes the default only while it connects](#s3-becomes-the-default-only-while-it-connects) |
| `onboarding` | The waitlist, seeding the owner as a contact, the welcome mail, the waitlist invite mail | `requireWaitlistEnabled` gates joining the waitlist and the owner's waitlist routes, but not checking or redeeming an invite (`/p/invite/:token`), so an invite already sent still works with the waitlist off; `welcome.ts` skips the welcome mail without hosted mail |
| `guests` | Whether any address may ask for a sign-in code, and how long an idle guest lives | [GUEST-ACCESS.md](GUEST-ACCESS.md) |
| `sharing.publicLinks` | Whether an item may be opened by anyone with its link. On by default | [Public links are never on a demo server](#public-links-are-never-on-a-demo-server) |
| `landing.links` | Extra buttons on the public landing page | `GET /p/config`, which is unauthenticated |
| `landing.showInstall` | Whether the landing page shows the one-line install command. Off by default | `GET /p/config` as `showInstall`, read by `HomeComponent` in `apps/index`, which passes it to `LandingBlocks` |
| `notifications.email` | Which events also send an email | [The notification flags gate the email only](#the-notification-flags-gate-the-email-only) |
| `mail` | The system sender, and whether the relay may send as users | [One rule decides who a mail is from](#one-rule-decides-who-a-mail-is-from) |
| `security.logDays` | How many whole days the security log keeps, 30 to 365, 90 by default. The daily sweep applies a change, so a lowered number deletes the older days within a day | [SECURITY-LOG.md § The sweep keeps the owner's number of days](SECURITY-LOG.md#the-sweep-keeps-the-owners-number-of-days); Admin's Security log page shows it to every admin |
| `security.requireTwoFactor` | Whether an account with a password must have 2FA. Off by default | [Required 2FA leaves a session only the setup](#required-2fa-leaves-a-session-only-the-setup) |
| `backups` | The nightly whole-server backup (on, hour in UTC, Full + S3, how many to keep) and the bucket archives go to, with its own count. Its secret reaches no browser | [BACKUP.md § The schedule makes one attempt per UTC day](BACKUP.md#the-schedule-makes-one-attempt-per-utc-day), [§ Upload goes to a bucket of its own](BACKUP.md#upload-goes-to-a-bucket-of-its-own) |

The storage type is `local-id`, `local-fullnames` or `s3`. `mapStorageType()` translates it to the mount's own vocabulary (`local-key`, `local`, `s3`). It reaches only a drive made after the change: `UserHome` and `TeamHome` stamp it into a new mount, and an existing mount keeps its backend ([QUOTA.md](QUOTA.md#a-mount-keeps-what-it-was-stamped-with)).

## Public links are never on a demo server

`sharing.publicLinks` is the switch behind the "Anyone with the link" General access, **Allow public links** on Admin's Guest access page. The code never reads the setting alone: `arePublicLinksEnabled()` (`lib/config/server-settings.ts`) answers the setting and `!isDemo()`, because anyone can sign in to a demo server and upload, and a public link would publish what they upload. So on a demo server the setting may read on while public links stay off. `GET /p/config` carries the effective value as `publicLinks`, which the share dialog reads to offer the choice. Off closes every existing link, for visitors and signed-in non-members alike, and keeps the stored values ([ACL.md § A public link opens a path to anyone without a login](ACL.md#a-public-link-opens-a-path-to-anyone-without-a-login)).

## The notification flags gate the email only

Each `notifications.email` flag turns one email on or off. The in-app notification fires either way for a recipient with an account.

| Flag | Default | The email goes out when | Why the default |
|---|---|---|---|
| `guestOnAclAdd` | on | An address without an account, or a guest, is added to an ACL | A guest rarely has Eigen open, and one who never signed in has no bell, so the email is how they find out ([GUEST-ACCESS.md](GUEST-ACCESS.md)) |
| `userOnAclAdd` | off | A registered user is added to an ACL | The bell already tells them |
| `guestOnAssign` | on | An address without an account, or a guest, is assigned a comment or card, at most once an hour per person and document ([COMMENTS.md](COMMENTS.md#assignment-is-a-reference-set-by-the-server)) | A guest rarely has Eigen open, and one who never signed in has no bell |
| `userOnAssign` | off | A registered user is assigned a comment or card, under the same limit | The bell already tells them |
| `userOnCalendarInvite` | on | An Eigen user is invited to an event | An invitation is time-sensitive, and Google and Outlook mail it too |
| `ownerOnAccessRequest` | on | Someone asks for access to a path: the user who owns it, or each member of the team that owns it while the team's `notifyMembers` is on | A mail reaches an owner who doesn't have Eigen open |

The ACL flags are read inline in `propagateSharedPathChange` (`apps/api/src/lib/drive/acl-propagation.ts`), the access-request flag in `access-request-propagation.ts`, the invite flag in `invite-propagation.ts` and the assignment flags in `propagateAssignment` (`assignment-propagation.ts`). See [ACL.md](ACL.md).

## Settings are the owner's, the pages admins need are theirs too

`apps/api/src/routes/settings.ts` holds the routes. Changing the server's settings is the org owner's (`requireOwner`), and so are the waitlist (`apps/api/src/routes/waitlist.ts`) and the sign-in providers (`apps/api/src/routes/sso-providers.ts`). The client secret has a route of its own, so a new secret keeps the logins, the marks and the proven domain. In the Admin app the `_owner` route guard puts Settings, Onboarding, Guest settings, Single sign-on and Waitlist behind the same rule, and an admin who types one of those URLs sees "Only the server owner can open this page."

Admins keep what the Users, Guests, team and Security log pages need. They read `GET /settings/server`, because the team page shows the quota defaults, the team mount form starts from the S3 defaults and the Security log page says how many days the log keeps. The route answers with `serverSettingsView`, which names the groups of `settings.json` one by one, so a group added to the file reaches no browser until it is named there. The default mount's and the backup bucket's S3 configs come back as views without their secret, the owner's included ([BACKUP.md § Upload goes to a bucket of its own](BACKUP.md#upload-goes-to-a-bucket-of-its-own)). A non-owner reads the backup settings at their defaults, so neither the schedule nor the bucket reaches them. The owner saves the default mount's S3 config with the rest of the server settings, as `defaults.mount.s3Config` in `PUT /settings/server`. An admin tests an S3 connection and hardens a bucket for a new team mount with `/settings/s3check` and `/settings/s3harden`, and for a saved one with `POST /team/:ownerId/mount/:mountId/s3check` and `POST /team/:ownerId/mount/:mountId/s3harden`.

**No route answers with an S3 secret.** A route that answers an S3 config answers its `S3ConfigView` (`packages/lib/src/types/mount.ts`), which `s3ConfigView` builds field by field: every field but the secret, and `secretSaved`. The server settings, the team mounts list and a mount's add and edit answers have view types (`ServerSettingsView`, `MountSettingsView`), so one of those routes that returns a stored config does not compile. The team and user settings answers (`TeamSettingsView`, `UserSettingsView`) leave out the mounts by type only, which TypeScript does not hold a returned object to: their routes build them field by field. A form edits the view as an `S3Config` whose blank secret keeps the saved one. Every route that takes an S3 config makes it whole through `toS3Config` (`apps/api/src/routes/shared-schemas.ts`), which takes the saved config the body edits, or none for a new one: the default storage's, the backup bucket's, a team mount's and setup's. A typed secret wins. A blank one takes the saved one only for the same access key, endpoint, bucket and prefix (`keepsSavedSecret`): anywhere else the server would act with that credential on a bucket, host or folder the caller picked. The region stays free, since it names where the same bucket lives. Every other blank secret is refused with 400, a new mount's and setup's included, and so is a blank one over a saved blank, so Bun's S3Client never signs with the secret in the server's environment. A test or harden of the saved default sends `saved: 'default'`, which only the owner may; a saved team mount's goes through its team routes, which read the mount from the Home their URL names. The backup bucket is sent whole too; with uploads off and no bucket named it may stay half filled in, and is stored as sent. A home archive holds its mounts' secrets, as its `settings.json` does ([BACKUP.md § An archive is as secret as data/ itself](BACKUP.md#an-archive-is-as-secret-as-data-itself)), so the archive of every home that keeps one, the owner's and a team's, is backed up and downloaded by the owner alone ([BACKUP.md](BACKUP.md#the-owners-home-is-backed-up-and-restored-by-the-owner-alone)).

Accepted: Bun's S3Client reads S3_/AWS_ credentials and session token from the environment at startup and sends them to any endpoint, so keep them out of the API's environment (Eigen sets none).

Admins also manage user accounts: `POST /settings/users` creates a member and their role, with a password or, for a plain member on a proven provider's domain, without one, and `PUT /settings/user/:userId/role` makes a member an admin or an admin a member, never on the owner's row ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#the-owner-holds-server-settings-and-admins-manage-people)). Deleting refuses your own account and the owner's. Removing a user's 2FA takes only a member's ([§ Removing 2FA keeps the sessions and the app passwords](#removing-2fa-keeps-the-sessions-and-the-app-passwords)). Signing a user out everywhere refuses your own and the owner's ([§ Sign out everywhere ends every way in but the password](#sign-out-everywhere-ends-every-way-in-but-the-password)), and so does deactivating one ([§ Deactivate closes every way in and keeps everything](#deactivate-closes-every-way-in-and-keeps-everything)). They also mark a member as one who may use SSO (`PUT /settings/users/sso-mark`), and a member created without a password starts marked; who may be marked, and the SSO state on each row of `GET /settings/users`, are [SSO.md § An existing account is linked only once an admin marked it](SSO.md#an-existing-account-is-linked-only-once-an-admin-marked-it). The route only sets the mark: after the first SSO sign-in the login needs none, so the password reset is what takes SSO away ([§ An admin password reset revokes every way in](#an-admin-password-reset-revokes-every-way-in)).

In the Admin app a member's detail sends one id, and the Users toolbar's **Allow SSO for everyone** sends exactly the `eligible` rows the page loaded, so the count its confirm names is the count that gets marked. Both open one confirm, which says that the first SSO sign-in removes the password and 2FA ([SSO.md](SSO.md#a-member-who-signs-in-by-sso-has-no-password)), and to delete an account that isn't the person's own and to reset the password first when it's unclear who knows it, since the mark alone leaves the password and the sessions as they are, and the app passwords stay even after that sign-in. Neither offers an unmark, since a password reset is what takes SSO away.

## The SSO page shows what the server returns

The owner's Single sign-on page (`apps/admin/src/routes/_auth._owner.sso.tsx`) adds, proves and removes the sign-in providers and changes a client secret. It shows only what the provider routes return: the issuer, the domain, whether it is proven and the provider's own redirect address, which the server builds from the API's public address with the proxy's path (`AUTH_BASE_URL`), so the address the owner registers at the login system is the one the provider's callback answers. Each provider has its own, so a code one provider issues is never sent to another's token endpoint. Neither the client ID nor the secret comes back, so the page shows neither, and a wrong client ID means removing the provider, adding it again and proving the domain again. The re-add keeps the redirect address because the provider id is a hash of the domain.

## An admin password reset revokes every way in

`PUT /settings/user/:userId/password` calls `resetUserPassword()` (`apps/api/src/lib/user/reset-password.ts`), the same path as `./eigen reset-password`. It signs the user out everywhere, which closes their collab sockets and event streams within 15 s, revokes their app passwords, since those open IMAP, CalDAV and WebDAV without the password, and forgets the browsers they trusted to skip the 2FA code. It also deletes their SSO logins and clears the mark (`emailVerified`), the logins after the other steps, so their login system can no longer sign them in: better-auth links a login only to a marked account, and the address is taken. Last it ends their open IMAP sessions, those on their teams' mailboxes included ([IMAP.md § A sign-out ends the open IMAP sessions](IMAP.md#a-sign-out-ends-the-open-imap-sessions)), so an SSO sign-in that lands while that waits on Dovecot finds no login. `revokeSignIns` in `apps/api/src/lib/auth/sso.ts` holds these steps. Making someone an admin whose account has no password or has an SSO login runs this same reset first ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#the-owner-and-admins-sign-in-with-a-password)). It refuses a guest, who signs in with a code, and it refuses the owner unless the owner resets their own.

## Removing 2FA keeps the sessions and the app passwords

`DELETE /settings/user/:userId/two-factor` and `./eigen reset-2fa` (`/reset-two-factor` on the control socket) both call `removeTwoFactor()` (`apps/api/src/lib/user/remove-two-factor.ts`), for someone who lost both their authenticator and their recovery codes. The route removes only the 2FA of an account whose org role is `member`, the only rows the Admin app offers it on: it refuses an admin's, the owner's, an account with no role in the org, and your own. An admin's and the owner's come off in Space with their own password, and an admin or owner who can no longer sign in asks whoever runs the server, whose command may act on any account. Any admin may reset a peer admin's password, so a 2FA another admin could remove would let one admin sign in as another.

Accepted: an admin who first demotes another admin can then remove their 2FA and reset their password. Admins are trusted, and the lost admin role and the mail that tells the person 2FA went make it visible. A deactivated person whose mailbox is here never gets that mail, since mail to them is refused ([§ Deactivate closes every way in and keeps everything](#deactivate-closes-every-way-in-and-keeps-everything)); the security log still has the removal. Reopen if admins stop being trusted with each other's accounts.

Like better-auth's own `/two-factor/disable`, it sets `twoFactorEnabled` to false and deletes the `twoFactor` row. It leaves the browsers the person trusted alone, since better-auth reads a trust only while 2FA is on and the next setup forgets them ([§ Setting 2FA up forgets every trusted browser and ends the other sessions](#setting-2fa-up-forgets-every-trusted-browser-and-ends-the-other-sessions)). Sessions and app passwords stay, so a person who only lost a phone keeps their mail apps; when the lost phone was signed in, a password reset ends those too.

The person gets a mail that names who removed it, or the server's command line, and when, in UTC. It has no link, so a phishing mail dressed as it stands out, and it names the admin by address alone, since a display name is the admin's to change and could hold a link. It goes out after the change, and a failed send changes nothing. A repeat call finds 2FA off, so it changes nothing and sends no second mail; the route returns `{ success: true }` either way, and the command says 2FA was already off.

Each row of `GET /settings/users` carries `twoFactor`: `on`, `off`, or `sso` for an account without a password. better-auth asks for the code only on a password sign-in, so an SSO sign-in follows the provider's 2FA, and an account without a password can't turn 2FA on at all. The Users list shows it as a sortable column headed "2FA", whose tooltip says "2FA for password sign-in".

## Sign out everywhere ends every way in but the password

`DELETE /settings/user/:userId/sign-ins` (`apps/api/src/routes/settings.ts`), Admin's **Sign out everywhere**, calls `deleteSignIns()` (`apps/api/src/lib/auth/auth.ts`), the same steps a password reset's `revokeSignIns` runs: every session, app password and trusted browser of the person ends. An app password whose session ended while it was being made is deleted at once too, since it never expires and would outlive the sign-out. The route then kicks their open IMAP sessions ([IMAP.md § A sign-out ends the open IMAP sessions](IMAP.md#a-sign-out-ends-the-open-imap-sessions)). Their collab sockets and event streams close within 15 s, at the next session check. It is for a lost device or a person who left, when a reset would take more than needed: the password, the SSO logins, the mark and 2FA stay. So the password still signs in to a browser, which the Admin confirm says; only a password reset stops that ([§ An admin password reset revokes every way in](#an-admin-password-reset-revokes-every-way-in)).

Any admin may sign out anyone else, another admin included, since an admin can already reset that admin's password. The route refuses your own account with 400, since Space's **Signed-in browsers** signs out one's own browsers and keeps the one in use, and the owner's, like Remove 2FA, since the owner's sessions are the owner's to end in Space. The owner acting on their own account gets the own-account answer. A guest may be signed out: a guest signs in with an emailed code, has sessions and can't reach Space's page, so Admin is the only way to end them, and the guest's confirm leaves out the password and app passwords a guest doesn't have.

## Deactivate closes every way in and keeps everything

`PUT /settings/user/:userId/active` with `{ active }` (`apps/api/src/routes/settings.ts`), Admin's **Deactivate** and **Reactivate**, calls `setUserActive()` (`apps/api/src/lib/auth/auth.ts`). It is for a person who left or must be locked out for a while. Deactivate is `deactivateUser` (`apps/api/src/lib/user/deactivate-user.ts`), which a login system's SCIM calls too ([SSO.md § A login system deactivates the people it removes, over SCIM](SSO.md#a-login-system-deactivates-the-people-it-removes-over-scim)): it sets `user.deactivatedAt`, ends every session, then kicks their open IMAP sessions ([IMAP.md § A sign-out ends the open IMAP sessions](IMAP.md#a-sign-out-ends-the-open-imap-sessions)). The column goes first, so a sign-in that lands between the steps is refused, and a repeat keeps the first date, writes no second log line and ends any session the first left. Accepted: a deactivation that stopped right after the column was written gets no log line, also when a repeat finishes it. Their collab sockets and event streams close within 15 s, at the next session check.

**Two checks read the column, at the two places every way in passes.** better-auth's `databaseHooks.session.create.before` refuses a new session with 403 and the code `account_deactivated`, which covers a password, a 2FA code, SSO and a guest's emailed code. `validateSsoLogin` refuses an SSO sign-in earlier still, before better-auth links a marked member's login. The login page says it in words above the form, for a password, a code or SSO alike. `verifyProtocolAuth` refuses the account like an unknown address, for IMAP, SMTP and DAV ([IMAP.md § Dovecot asks the API whether a password is right](IMAP.md#dovecot-asks-the-api-whether-a-password-is-right)). A check at creation is enough because Deactivate deletes the sessions that exist. A column, not a state read from logins that are missing: Allow SSO for everyone or a password reset would undo such a state, and a guest's emailed code makes a new credential at every sign-in.

Nothing else is deleted: the password, the app passwords, the trusted browsers, the SSO logins, the mark and 2FA stay, so Reactivate clears the column and the person signs in as before at once. Other admin actions on a deactivated account stay allowed and change nothing about the lockout, since the checks refuse whatever they would open; a password reset or Sign out everywhere does delete the app passwords, which Reactivate then can't give back. The guard is Sign out everywhere's, in both directions: any admin, another admin included, but never your own account or the owner's. A guest may be deactivated, and the inactive-guest sweep keeps them ([GUEST-ACCESS.md](GUEST-ACCESS.md)). Mail to a deactivated person's own address is refused at RCPT like an unknown address, so its sender hears at once, while a team's copy still reaches them and waits for Reactivate ([MAIL.md § An address nobody holds is refused at RCPT](MAIL.md#an-address-nobody-holds-is-refused-at-rcpt)).

Accepted: a sign-in whose check read the row just before Deactivate's write gets in once. On the web it keeps one session, if it lands after the sessions were deleted; the window is microseconds. A mail or DAV login reads the account before the password check, so one already in flight can be answered yes after the IMAP kick, and an IMAP connection it opens stays until the client closes it. Reactivate and Deactivate again ends both.

Accepted: with the optional fail2ban installed, a deactivated person's mail app that keeps trying can get the IP it uses banned on every published port for an hour, longer on repeats, the web included, so on a shared office IP everyone behind it loses Eigen for that time. The API's own failure limit fills the same way once several such apps share the address.

Accepted: a password sign-in to a deactivated account answers "deactivated" only after the password checks out, so the web login tells someone trying passwords that one was right. Refusing earlier would tell anyone without the password that the account is deactivated.

## Space lists the signed-in browsers on better-auth's routes

Space's **Signed-in browsers** page (`apps/space/src/routes/_auth.security.browsers.tsx`, hooks in `packages/lib/src/core/auth/hooks/use-signed-in-browsers.ts`) runs on better-auth's `/auth/list-sessions`, `/auth/revoke-session` and `/auth/revoke-other-sessions`, with no route of Eigen's. It shows for every account, one without a password included. It lists web sessions only: a mail, calendar or file app signs in with an app password, so its intro points to Integrations. A row names the browser from the session's user agent with a small ordered match (`describeBrowser`), the address it signed in from (`X-Real-IP`, which Caddy sets, so dev often shows none), the day it signed in and the day it was last used. better-auth moves a session's `updatedAt` at most once a day (`updateAge`), so both are days, never times. A browser signs out at once, since signing in again brings it back; **Sign out all other browsers** asks first, with a red yes, since it ends access on browsers that may be in use, as Admin's Sign out everywhere does. The browser in use signs out from its row as the top bar's Sign out does, without asking: `logout()` clears the signed-in user and the query cache, and the page goes to `/`, where the guard sends a signed-out visitor to sign in.

`/list-sessions` runs better-auth's `freshSessionMiddleware`, which refuses a session older than `session.freshAge`, a day by default. `auth.ts` sets `freshAge: 0`, so any session lists its account's sessions. That turns off every age check better-auth keys to `freshAge`:

| Reader | Route | With `freshAge: 0` |
|---|---|---|
| `freshSessionMiddleware` in `listSessions` | `GET /auth/list-sessions` | any session lists its account's sessions, which is this page |
| `freshSessionMiddleware` in `unlinkAccount` | `POST /auth/unlink-account` | no age check, but the route is in `disabledPaths`, so it answers 404 first |
| the inline `freshAge !== 0` check in `deleteUser` | `POST /auth/delete-user` | no age check, but `auth.ts` sets no `user.deleteUser.enabled`, so it answers 404 first |
| Eigen's own call in `hooks.before`, on `/api-key/create` | an app password for an account without a password | replaced by a comparison with `APP_PASSWORD_FRESH_MS`, still a day ([SSO.md](SSO.md#without-a-password-an-app-password-needs-a-recent-sign-in)) |

`/revoke-session`, `/revoke-sessions`, `/revoke-other-sessions` and `/change-password` use `sensitiveSessionMiddleware`, which has no age check. On a better-auth bump, grep its `dist` for `freshSessionMiddleware` and `freshAge`: a new reader loses its check silently. `signed-in-browsers.test.ts` pins the two closed routes, so enabling either fails a test.

better-auth never deletes an expired session row, and `/revoke-other-sessions` reads only the account's first 100 rows, expired ones included, then deletes the live ones among them. An account with many old rows kept its newer browsers signed in while the route answered OK. So `deleteExpiredSessions` (`auth.ts`) deletes every expired row at startup and once a day, beside the guest sweep; `expired-sessions.test.ts` pins it. better-auth's main already reads every row there (changeset `paginate-session-revocation-and-hooks`, not in 1.7.31); the sweep stays, since expired rows should go anyway.

A revoked session is out at its next request. `auth.ts` sets no `session.cookieCache`, so `getSession` reads the session row on every call, and the `auth` macro (`apps/api/src/routes/auth.ts`) calls it on every request. A collab socket and an event stream check their session every 15 s. A web session is no IMAP login, so the page kicks no IMAP.

The list hands the browser the other sessions' raw tokens, which `/revoke-session` takes, and `/get-session` already hands it the current one. Neither opens anything: Eigen runs no better-auth `bearer()` plugin, and the session cookie is signed. Turning `bearer()` on would make both lists credentials. The page keeps `token` off anything it renders.

The routes leave the trusted-browser rows and the app passwords, so the page's note tells someone with a lost device to change their password, when the account has one, and to delete the device's app password under Integrations. In demo mode `DEMO_BLOCKED_AUTH_PATHS` answers all three routes with 403 and Space leaves the page out of its nav; opened by its address, it shows its load failure.

Accepted: anyone holding a valid session, however old, can list and end the person's other sessions, as better-auth's routes already allow; with `freshAge: 0` an old stolen session can also read the browsers and IP addresses of the account's other sessions, but it could already read the account's data. No re-sign-in check guards these routes: it would add little against a session that can read everything, and a sign-in step to every visit.

## Required 2FA leaves a session only the setup

With `security.requireTwoFactor` on, an account that has a password and no 2FA can do nothing but set 2FA up. The rule is one function, `mustSetUpTwoFactor` in `apps/api/src/lib/user/member.ts`, and reads the account as it is now, so it holds at once for every session, whenever it signed in, and ends with the setup. Nothing is stored on a session and nobody is signed out. Guests and members who sign in with SSO have no password, so the rule skips them. App passwords go on working, since a mail or calendar app can't ask for a code.

A session reaches the server's data in four places, and each asks the function: the `auth` macro answers 403, `linkAuth` treats the person as a visitor, `getSessionUser` finds no user, which closes open documents, event streams and running exports, and the `before` hook in `apps/api/src/lib/auth/auth.ts` refuses better-auth's own routes. That hook holds a list of the few paths the setup needs, beside signing in and out, so a route a better-auth update adds is refused until someone lists it.

`/auth/get-session` marks such a session with `mustSetUpTwoFactor`. `AuthProvider` then has no user, so every app treats the person as signed out and shows its login page, which goes on to Space's `/setup-2fa` with the way back. A page that was open when the setting went on shows refusals until it is loaded again.

The owner can turn the setting on only with 2FA on their own account, so the one person who can turn it off again isn't stopped by it.

A setup someone began before better-auth had its `verified` column and never finished holds no value there, which better-auth reads as 2FA in use, so it would refuse a new setup. `ensureAuthSchemaColumns` marks such a row as unverified at boot.

Turning one's own 2FA off stays possible, since that is how someone moves to a new phone; Space then loads again into the setup.

Accepted: until someone has set 2FA up, their password alone is enough to do it, for a thief too. The 2FA column of Admin's Users page shows who is left.

## Setting 2FA up forgets every trusted browser and ends the other sessions

2FA is an authenticator app (TOTP) and its recovery codes, which better-auth and the code call backup codes. better-auth's codes by email are left out: Space never offered them, and a signed-in session could turn them on without the password and lock the account out.

When someone ticks Trust this device at the code step, better-auth keeps a `verification` row whose identifier starts `trust-device-` and whose value is the user's id, and skips the code on a later password sign-in from a browser whose trust cookie still finds its row, but only while 2FA is on. When a setup turns 2FA on, the user update hook in `apps/api/src/lib/auth/auth.ts` (`databaseHooks.user.update.before`) deletes every such row of the user with `forgetTrustedDevices`, so each browser they once trusted asks for the code at its next password sign-in. An admin's password reset forgets them too ([§ An admin password reset revokes every way in](#an-admin-password-reset-revokes-every-way-in)). The forgetting sits at turn-on, not in the three ways to turn 2FA off (Space, Admin's Remove 2FA and `./eigen reset-2fa`): one place covers all three, the rows an older release left behind, and the row a trusted sign-in writes while a removal runs. A row that outlives a removal does nothing, since 2FA is off.

The same hook deletes the user's other sessions, whether 2FA is required or not: a browser someone signed in to with the password alone would otherwise stay in, past the code that now guards the account. The browser in use goes on, with a new session better-auth makes for it. App passwords stay.

A password sign-in takes a moment to check the password, and better-auth decides whether to ask for a code on the user it read before that. So the `after` hook hands it the user as they are now, and a sign-in that ran during the turn-on asks for the code too.

Accepted: a trusted sign-in that read 2FA as on, then spans both a removal and a whole new setup before it writes its row, keeps that row. It needs a person to set 2FA up again within one sign-in request, a few milliseconds. Reopen if sign-in grows a slow step between its 2FA check and the trust write.

## The Users page sizes homes without booting them

`GET /settings/users/usage` sizes every user through `sizeUserHome` (`apps/api/src/lib/home/home-jobs.ts`), which reads the home's own databases and folders instead of booting the Home. A boot apiece costs seconds. `getAllUsersUsage` (`apps/api/src/lib/user/admin-users.ts`, beside the queries behind the Users and Guests lists) still caps the disk work at four homes at once and skips a home that fails rather than failing the page. The server keeps no cache: the Admin client keeps the answer a day (`useAdminUsersUsage`, `STALE_TIME.ONE_DAY`), since sizing every home is disk work, and refetches it after a change to the users and when a backup or restore job ends. What each number counts is in [QUOTA.md](QUOTA.md#a-cold-read-reports-what-a-live-home-reports).

## The status section is what ./eigen status reports

`getServerStatus()` (`apps/api/src/lib/config/server-status.ts`) answers both `GET /settings/status` and `/status` on the CLI's control socket (`apps/api/src/routes/control.ts`), so the page and the command never disagree. The certificate is read from `data/certs/cert.pem`, where Caddy's export script copies its Let's Encrypt certificate. Without one, Dovecot writes a self-signed stand-in, which the report flags. Whether the bundled Caddy runs is the `edge` profile in `COMPOSE_PROFILES`, which the API reads from `.env.production` through Compose's `env_file`.

## A monitor reads the status at /metrics, behind its own key

`GET /metrics` (`apps/api/src/routes/metrics.ts`, built by `renderMetrics` in `apps/api/src/lib/config/metrics.ts`) gives a monitor such as Prometheus the build, the backup state, the disk, the accounts by kind, the members active in the last 7 days, and the failed and refused sign-ins, in Prometheus' text format. It reads `getServerStatus()` and the Users and Guests rows of Admin (`getAdminUserRows`, `getAdminGuestRows`, whose `lastActiveAt` it counts) on every scrape, all local reads with no cache, so it never disagrees with the status page or the Users list. The key is `EIGEN_METRICS_TOKEN` in `.env.production`, which reaches the API through `env_file`. Without it, or before setup is done, when there are no accounts to count, the route answers 404, so a server shows nothing until its operator turns it on; with it, a request without the right bearer token gets 401, compared over sha256 hashes in constant time as the setup token is. `requireBearerToken` in `apps/api/src/lib/auth/access.ts` makes both checks, for the SCIM key too. The gateway serves it at `/eigen/metrics` like any API route, under the global rate limit, which a scrape every 15 seconds stays far below and which slows anyone guessing the key.

The two sign-in counters live in the API's memory and start at zero with the process, an exception to the rule that the API keeps no state a restart loses. A Prometheus counter works that way: `increase()` and `rate()` read a drop as a restart, so only the failures since the last scrape are lost, and a counter of events copies nothing Eigen stores. Every label starts at 0, so each series exists from the first scrape. Failures are counted in `writeSecurityLog` before its daily cap, by the `via` each sign-in line carries, so guest codes and SSO callbacks count, and a flood the log stops writing still shows. Refusals are counted where `checkProtocolAuthLimit` answers 429, which writes no log line, so during a flood this is the number that keeps rising. better-auth's own web rate limit is not counted. There is no metric for the last day: `lastActiveAt` moves at most once a day, so a one-day window would leave out people who worked that morning and read too low. There is none for 30 days either: a session not used for 7 days expires and is swept, after which `lastActiveAt` falls back to the last sign-in, so the count would miss a member who last used Eigen two weeks ago on an older sign-in. A true number needs a stored last-used date, which is a migration.

Accepted: `eigen_backup_last_failed` stays 0 when the nightly backup could not even start, such as in a folder it can't write, since such a try leaves no record, and it drops to 0 while the next one runs. So the help article's alerts watch the age of the last good backup, which catches both.

## S3 becomes the default only while it connects

`PUT /settings/server` runs `checkS3Connection` once on the default S3 config it saves, or on the saved one when it sets `storageType: 's3'` alone, and refuses `'s3'` with none saved. So new drives never default to a bucket the server cannot reach, and switching to S3 and entering its config is one Save. The Server settings page keeps a bucket typed before a switch away from S3, so it is still there on the way back, but sends it only while S3 is picked: the route would check and store any config it gets. A team mount's own S3 config gets the same check when it is added or changed (`TeamHome.addMount`, `updateMount`). An endpoint on a private address is allowed: MinIO on the LAN is a real setup, and first-run setup is a window in which only the trusted operator acts.

## The settings page asks before it drops changes

The Admin settings page (`apps/admin/src/components/admin/server-settings.tsx`) edits a draft on one `PageForm`, which saves every section together and whose `LeaveGuard` asks before the page is left with unsaved changes. Backups, Landing page, Guest access and Onboarding are owner pages of their own, each a draft on its own `PageForm` that sends only its part of the settings, since `PUT /settings/server` takes any part alone. So each page stays short, and its Save writes only what it shows. What each section does for the owner is in the help center: [Server settings](../apps/index/src/data/support/admin/server-settings.md), [Storage quotas](../apps/index/src/data/support/admin/storage-quotas.md), [Back up and restore the whole server](../apps/index/src/data/support/self-hosting/back-up-and-restore.md) and [Add your own buttons to the landing page](../apps/index/src/data/support/admin/landing-page-buttons.md). The hooks are in `packages/lib/src/core/settings/hooks/`.

## Hosted mail and the relay are environment, not settings

Whether this server hosts mailboxes, and which server the API hands mail to, are deployment shape rather than runtime settings. They live in `.env.production`, which `./eigen setup` writes: `isMailEnabled()` (`apps/api/src/lib/config/env.ts`) and `createTransport()` (`apps/api/src/lib/mailer/mailer.ts`). With hosted mail the API hands everything to the bundled Postfix at `SMTP_HOST`, and Postfix relays through `SMTP_RELAY_*` when it is set. Without hosted mail the API sends through `SMTP_RELAY_*` itself. How an operator picks a relay is in the help center ([Choose a mail relay](../apps/index/src/data/support/self-hosting/mail-relay.md)), and the keys are listed in [SELF-HOSTING.md](SELF-HOSTING.md).

| Variable | Default | Effect |
|---|---|---|
| `MAIL_ENABLED` | on | `0` on a server run without the `mail` Compose profile: no hosted mailboxes |
| `SMTP_HOST`, `SMTP_PORT` | `postfix`, `25` in Compose | Where the API hands mail with hosted mail (Mailpit in dev) |
| `SMTP_RELAY_HOST` | unset | The outgoing relay. Unset, Postfix delivers directly, and without hosted mail every email fails |
| `SMTP_RELAY_PORT` | `587` | `465` is implicit TLS, any other port STARTTLS |
| `SMTP_RELAY_USER`, `SMTP_RELAY_PASSWORD` | unset | SASL credentials. A user without a password is a config error |

With no server to hand mail to, `createTransport()` throws. Outside production, `sendMail()` then logs the message instead of sending it, and a demo box always does.

## Credentials to a relay travel only over verified TLS

A relay that takes credentials must accept TLS and present a valid certificate (`requireTLS` and `rejectUnauthorized` follow `SMTP_RELAY_USER`). Without `requireTLS`, a relay that offers no STARTTLS would get the password in the clear. The hop to Postfix and an anonymous relay keep opportunistic TLS, because Postfix's own certificate is self-signed or missing. `SMTP_RELAY_USER` without `SMTP_RELAY_PASSWORD` makes `createTransport()` throw rather than sign in with a blank password.

## One rule decides who a mail is from

`buildMailOptions()` (`mailer.ts`) holds the sender rule for every outbound mail. A message's `from` is the person it is from. Without one, it is the system's own mail and goes out from the system sender: `mail.senderName` and `mail.senderAddress`, where empty means the org name and `noreply@` the mail domain.

A person on the mail domain sends as themselves when Postfix hosts the domain, or when the owner says the relay takes any address on it (`mail.relaySendsAsUsers`). Everyone else goes out "via": the From is the system sender's address with `Ada via Acme` as its name, and Reply-To is the person. A relay refuses an address it does not allow, and receivers enforce DMARC. The envelope sender follows the resolved From, except for an away reply, which has none ([MAIL.md](MAIL.md#an-away-reply-answers-people-and-never-programs)).

`storedSender()` stores a sender name or address only when it differs from the derived default, for both the setup wizard and `PUT /settings/server`. So renaming the organization renames a default sender too. `POST /settings/mail/test` sends one mail from the owner to the owner, so it exercises the same rule, and answers 502 with the transport's error when it fails.

## Mail off hides the Mail app and keeps outbound mail

`GET /p/config` carries `mailEnabled`, which is `isMailAppEnabled()`: hosted mail, or a demo box, which seeds mailboxes without an MTA. `useMailEnabled()` (`packages/lib/src/core/public/hooks/use-public.ts`) is the one read of it, for what the whole server offers, such as `useHomeDataLabel()` and which sentence `MailOffState` (`packages/ui`) shows. It reports on until the config lands, so the common deployment never flashes a missing Mail app. What one user sees asks `useHasMailbox` beside it: hosted mail and an address on the mail domain, which a member on a sign-in provider's domain lacks ([SSO.md](SSO.md#a-member-off-the-mail-domain-has-no-mailbox)). The `mailOnly` `FILE_ACTIONS` rows build on it, since they mail from the user's own mailbox. `useHasMailAccount` also says yes to someone who is in a team with a mailbox, and `useEnabledApps()` and Space's mail page build on that. Mail's root route shows only `MailOffState` to someone with neither, so no Mail page, `useMailboxes` included, asks a server that keeps no mailbox for them.

Outbound mail goes on without mailboxes, as long as a relay is set. Share notifications, invites and "Email collaborators" go out through it. Without a relay every email fails, including guest sign-in codes, and `./eigen setup` says so when it writes that shape.

## What a server without hosted mail leaves out

- No Mail app, no IMAP and no inbound mail. A Home opens no Maildir and starts no watcher, and a mail search finds nothing.
- Every `/mail/` route, the local delivery route included, answers 403 (`requireMailEnabled()`, `apps/api/src/lib/auth/access.ts`). The UI hides them.
- No welcome mail, since nobody would ever read it.
- No calendar mail comes in: inbound iMIP rides on the local delivery route, so only a server that hosts mail reads an invitation, an update or an answer from outside ([CALENDAR.md](CALENDAR.md#inbound-imip-acts-only-on-a-sender-our-own-mta-verified)). Invitations still go out, an address on the mail domain included, but an outside attendee's reply lands in the organizer's own mailbox elsewhere and Eigen never updates their status.
- The role addresses `postmaster@`, `abuse@` and `noreply@` stay unclaimable, and an address on the server's own mail domain is never a guest, even when its mailbox lives elsewhere.

## See also

- [QUOTA.md](QUOTA.md): how the quota settings resolve and where they are enforced
- [GUEST-ACCESS.md](GUEST-ACCESS.md), [ACL.md](ACL.md): the guest and notification settings in use
- [SELF-HOSTING.md](SELF-HOSTING.md) and the [self-hosting help center](../apps/index/src/data/support/self-hosting/): setting up the environment
- [MAIL.md](MAIL.md): the Mail app on top of hosted mail
