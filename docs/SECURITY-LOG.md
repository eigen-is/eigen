# Security log

> **TLDR:** The security log records who signed in, who failed to, what people changed about their own way in, and what admins and `./eigen` changed, so the owner and admins can find and look into misuse of an account later. It is one JSON-lines file per UTC day in `data/server/security-log/`, kept as many days as the owner sets, 90 by default, and Admin's Security log page reads one day at a time. The writer and reader are `apps/api/src/lib/security-log/`, the better-auth side `apps/api/src/lib/auth/security-log-hooks.ts`.

Every line is one JSON object: when (`at`), what (`kind`, and `outcome`, `change` or `action`), who, and for a sign-in or an own change where it came from (the client IP and the browser's User-Agent). The shape is `SecurityLogEvent` in `packages/lib/src/types/security-log.ts`. The files are the only record: there is no database and nothing alerts on them, by the owner's ruling. Admins read a day through `GET /settings/security-log/:day` ([§ Admins read one day at a time](#admins-read-one-day-at-a-time)), and an operator with `sudo tail` on the server.

Five kinds of line matter. A `sign-in` is a web sign-in with its outcome, or a refused mail or DAV sign-in. An `own-change` is a signed-in person's change to their password, 2FA or app passwords. An `admin` line is an action of an admin, the owner, `./eigen` (`by: 'cli'`), the setup link's holder (`by: 'setup'`) or a login system over SCIM (`by: 'scim'`, [SSO.md](SSO.md#a-login-system-deactivates-the-people-it-removes-over-scim)). A `password-removed` line says the server deleted a member's password and 2FA because they sign in by SSO, at that sign-in or at a start ([SSO.md](SSO.md#a-member-who-signs-in-by-sso-has-no-password)); nobody did it by hand, so it names only the member. A `cap-reached` line says a day's counter is full; a `started` line marks each boot.

What surprises people: a successful mail or DAV sign-in writes nothing ([§ Only refused mail and DAV sign-ins are written](#only-refused-mail-and-dav-sign-ins-are-written)), the better-auth side relies on the plugin order and a side effect of better-auth's session read ([§ A plugin after two-factor turns better-auth's routes into lines](#a-plugin-after-two-factor-turns-better-auths-routes-into-lines)), and a restore puts back the archive's log ([§ A restore brings back the archive's log](#a-restore-brings-back-the-archives-log)).

## A person is a reference, and what was typed is never stored

Every person in a line is a reference ([IDENTITY.md](IDENTITY.md#a-reference-says-who-is-meant-and-nothing-else)): a member's id, a guest's address, `team_<id>` for a team. A deleted member's id still reads as their name through the former members, so a line outlives the account. A failed sign-in names an account only when the typed address is one; an address no account has is left out, since people type their password into the address field. No line has a field for a password, code, key, token or session id.

Two kinds of address are stored as text, both ones an admin acted on: a waitlist entry's, which has no account yet, and a team's main address and aliases on the server's own mail domain.

## Writing never stops a sign-in or an action

`writeSecurityLog` catches everything and returns. A failed write, such as a full disk or a folder that is not writable, reaches the console: the first one, then at most one report an hour that counts the lines lost since the last. The better-auth hook awaits its account lookups inside one `try`, so a failed lookup is a console line, not a 500 (better-auth rethrows anything but its own error from an after-hook).

Each line is one `appendFileSync`, one `write` with `O_APPEND`, so lines land whole and in call order, and no open handle goes stale after a restore. The folder is 0700 and each day file 0600, and only the API (uid 1000) writes them.

Accepted: a full disk can leave half a line at the end of a day file, and the next write is glued onto it, so a reader that skips the line that does not parse loses that next line too. A disk that full loses lines anyway. Reopen if lines lost this way matter in an investigation.

## Every string is cut, and a reason is a code

The writer serializes each line with one `JSON.stringify` whose replacer cuts every string to `FIELD_MAX_LENGTH` characters with `…` and removes every control character, line and paragraph separator and bidi control, so a crafted User-Agent cannot grow a line, break it, send escape codes to a terminal or show it reversed.

A reason is a code, never free text. A reason the better-auth hook writes must be a code-shaped word, letters, digits, `_`, `-` and spaces, at most 64 (`REASON` in `security-log-hooks.ts`), else it becomes `other`. That keeps better-auth's codes and the OAuth codes an SSO callback brings back, and no address fits, so a typed one never reaches the log. The reasons of mail and DAV (`ProtocolRefusal`) and of guest codes are fixed in Eigen's code.

## Sign-ins and own changes are capped per account, method and outcome a day

The owner ruled that failures need a daily cap, one line when it is hit, and that made-up addresses from many IPs are what the rate limits do not stop. `counterOf` in `security-log.ts` derives each line's counter from its own fields. A sign-in counts by its way in and outcome, such as a web password that failed or waits for a code, a 2FA code, an SSO callback, or a mail or DAV refusal, with mail and DAV apart; an own change counts by its kind. That counter is the account's when the line names one, else the configured provider's for an SSO callback, else one shared by everyone for that kind.

So a flood of one kind never hides another kind for the same account: a run of wrong passwords against an account leaves that account's code-needed and successful sign-ins on record, and a run of new app passwords leaves a 2FA change. A flood against one account, the attacker's own included, hides nothing against another, and a flood of made-up addresses or forged callbacks hides no other kind of refusal. The caps are the constants at the top of `security-log.ts`: an account's are far above what a person does by hand, and a shared counter's are higher, since everyone's failures of that kind share it.

The slot after the last of a counter writes one `cap-reached` line that names the account (`who`) or the provider (`provider`) and what it counted (`counted`), so the flood itself is on record; then nothing more of that counter until the next UTC day. A valid account therefore cannot fill the disk: a day's file is bounded by the accounts and providers times their counters times a cut line.

The counts are one map in the API process, cleared at UTC midnight. Its keys are accounts, a bounded set, times their counters, plus the shared ones and one per configured provider, so it stays as small as the server's accounts.

Admin lines are never capped: an admin route needs a signed-in admin, `./eigen` the server's shell and the setup link its one-time token, so no stranger can flood them. Neither are `password-removed` lines, since each needs a password to remove, and no stranger can set a new one.

Accepted: like the rate limits, a restart in a flood allows one more cap's worth that day. Reopen if the log runs as more than one process.

## Only refused mail and DAV sign-ins are written

`verifyProtocolAuth` (`apps/api/src/lib/auth/protocol-auth.ts`) writes a line for each sign-in it refused, with `via` mail or dav, the IP the mail server forwarded or the DAV request came from, and why: `no-account` (an unknown address, or a guest's, which the protocols refuse alike), `deactivated` (a deactivated account, named, since it is an account and not a typed address), `wrong-app-password`, or `app-password-needed` for anything not shaped like an app password, such as the account password. A refused sign-in to a team mailbox writes the same kind of line (`verifyMailLogin`) and names the team, since the login is the team's address and nothing says who tried. A success writes nothing, to a team mailbox either: DAV clients sign in on every request, and a line each would bury the rest. A refusal by the failure limit writes nothing either, or one app that keeps retrying would fill the day.

## A plugin after two-factor turns better-auth's routes into lines

A web sign-in, a person's own changes and an admin's team changes go straight to better-auth's routes, so `securityLogHooks` (`apps/api/src/lib/auth/security-log-hooks.ts`), a better-auth plugin with an after-hook, writes their lines. It runs only for a request from a browser: a call through `auth.api` from Eigen's own code, such as the guest and demo sign-in or the demo seeder's teams, is logged by the code that makes it or is no person's action.

**It sits last in the plugin list.** better-auth runs the options' after-hook first, then the plugins' in order, and only after the two-factor plugin's hook on `/sign-in/email` is it known whether the session stood (no 2FA, or a trusted browser) or was swapped for a code challenge. A password sign-in writes `ok` (with `trustedDevice` when the account has 2FA), `code-needed`, or `failed` with better-auth's code. Every password sign-in does the one account lookup, known address or not, so the time to answer does not tell them apart.

A 2FA code without a session is a sign-in's second step, and its failure names the account through the row of the `two_factor` cookie. A code with a session is no sign-in: better-auth reads the session into `ctx.context.session` while the route checks the code, before a turn-on swaps it, so a first right code with 2FA off writes `two-factor-on` and any other writes nothing. `endsAppPassword` lives in the plugin file, and the IMAP kick in `auth.ts` calls it too ([IMAP.md](IMAP.md#a-sign-out-ends-the-open-imap-sessions)). The organization routes keep their session in a context of their own, so the team lines read it again with `getSessionFromCtx`.

Accepted: after too many wrong codes better-auth has used up the challenge's row, so that line names no account. A team's removal names only the team, whose row is gone when the hook runs; its creation's line names it.

## An SSO callback is written once its state was accepted

better-auth reads the sign-in's state before anything else, and a state it could not read checked no secret. So a callback that signed no one in writes nothing when its redirect carries no code or a code of a failed state read (one starting `state_`, `invalid_state` or `internal_server_error`); every other callback writes `ok` or `failed` with its code ([SSO.md](SSO.md#a-refused-sign-in-comes-back-as-a-fixed-sentence)). better-auth sends an `error` the browser brought back on before it checks the provider, so such a line names no provider: a callback at provider B's address with A's state would otherwise name B. Any other line names its provider when one with that id is configured.

Accepted: a provider changed in the middle of a sign-in comes back as `invalid_state` and writes nothing. The sign-in changed nothing, and the change to the provider has its own admin line. Reopen if a changed provider needs to show in the log.

Accepted: a callback with an accepted state can write a code-shaped word of the browser's choice as its reason, since better-auth passes on the `error` the browser brought. The reason rule keeps it to a short code with no address in it, and it fills only the shared SSO counter. Reopen if a log reader treats the SSO reason as trusted.

## An admin line is written by the route, after its action

Every route of the settings, sign-in provider, team, backup, waitlist and setup routers, and the control socket, that changes data or access writes its line through `logAdmin` once its action went through, deactivating and reactivating a member among them. The control socket is how `./eigen` reaches the running API, so `./eigen reset-password` and Admin's reset write the same line with another `by`. Logging in the route keeps the actor where it is known, and keeps a `lib/` call that is no admin action, such as the role set inside `createMember` or the guests a proven SSO domain deletes, from writing a second line. A refusal writes nothing.

A settings save is written as what it changed (`settingChanges`): each changed leaf as a dot path, with a boolean, a number or a cleared value as its new value and anything else, such as a secret or a mail's subject, only as `changed`. A home archive's download is logged though it is a read, since it hands one admin a whole home, password hash included. A home line names its owner when the home's id is a reference; an archive whose name holds no reference is logged by its archive name alone.

An alias a team gets or loses writes a line of its own, `team.address-added` or `team.address-removed`, with the address. Otherwise an admin could point a deleted leaver's address at anyone, themselves included, without a trace. Turning the team's mail off names the aliases that go with it in `removed` on the `team.address-changed` line. A request that changes nothing writes nothing.

`apps/api/src/test/security-log/admin-actions.test.ts` sorts every route of those routers but the reads, and every better-auth path a browser reaches, into logged or not logged with a reason, such as a check or a test mail, so a new route or a better-auth update fails until it is sorted. Every router that calls `requireAdmin`, `requireOwner` or `requireTeamAdmin` directly must be in its list, or its routes escape the check. The calendar routes reach `requireTeamAdmin` through `lib/calendar/get-calendar.ts` and are not logged: a calendar share, like a Drive ACL, is not in the rulings.

## Refusals that checked no secret write nothing

better-auth's own rate limit answers 429 before any hook runs, a guest's code sent when none is on file or past its ten guesses checked nothing, and an SSO callback whose state could not be read checked nothing. None carries a new fact, and each would only fill a counter. A mail or DAV sign-in refused past the failure limit writes nothing either: `refuse` in `protocol-auth.ts` checks the limit after the password and before the log line, since one app that keeps retrying would fill the day. A person's own sign-outs in Space's Signed-in browsers (one browser, the others or all), editing a name or photo, and reads are not in the rulings and write nothing, but for one read an admin makes, a home archive's download; an admin's Sign out everywhere is an admin action and writes `user.signed-out`. Neither does the daily sweep of expired sessions, which is no one's action, nor `./eigen restore`, whose swap runs as root with Eigen stopped and would leave a day file the API cannot append to.

## Admins read one day at a time

`GET /settings/security-log/:day` (`apps/api/src/routes/settings.ts`), for the owner and every admin, answers one UTC day, by the owner's ruling, so a busy day can't make one huge answer. The day must be a `YYYY-MM-DD` that names a day on the calendar (`isCalendarDay`), so no request names a path outside the folder and `2026-02-30` is refused rather than read as 2 March. A day without a file is an empty day: one still to come, one nothing was written on, and one the sweep deleted, under the setting now or an earlier, lower one. `readSecurityLogDay` reads the file line by line and keeps at most the last 5,000 lines (`SECURITY_LOG_READ_MAX`), and `matched` says how many lines of the asked kind the day holds, so the page can say how much it left out. The optional `kind` filters before that bound, so a flood of failed sign-ins cannot push the admin lines out of reach; a read with a `kind` still scans the whole file, which an admin-only route can afford.

Every line is our own writer's, so the reader only parses it, and `skipped` counts the lines that do not parse, such as a torn line after a full disk. The page asks no name for a person field that holds no reference, such as `cli`.

**A read writes nothing.** A line for every day stepped to and every filter shown would bury the lines worth finding, and admins are trusted with more than the log shows. The answer's `failingSinceAt` is when this process's writes began to fail, cleared by the next one that lands, so the page can say the log is not being written.

Accepted: every admin reads every line, including what owner-only pages hide: the owner's IP addresses and browsers, a backup schedule's numbers, the backup bucket's name and endpoint, an SSO provider's issuer, an accepted waitlist address and server archive names. Secrets are stored only as `changed`, and an admin can already reset any non-owner's password and download a member's home archive. Reopen if a line ever carries something that grants access.

## The page shows a day in UTC

Admin's Security log page (`apps/admin/src/routes/_auth.security-log.tsx`) is the owner's and every admin's, and its hook `useSecurityLogDay` caches each day and filter like any other query. A row shows its time in UTC like the day, so the list never jumps across the admin's midnight; the open line shows both. A row names its people through the same lookup as the rest of Admin, so a deleted member's line still shows their name. A `?day=` that is no date on the calendar opens today; one the sweep no longer keeps shows an empty day.

Accepted: the URL's `line` is the line's place in the answer, so on a cut day, whose answer moves as lines arrive, a kept link can open another line.

## The sweep keeps the owner's number of days

`sweepSecurityLog` runs at boot and then every 24 hours (`registerScheduledJobs`) and deletes each day file more than `security.logDays` days before today, UTC, so every line stays at least that many whole days. The owner sets it in Admin's Server settings, from 30 to 365, 90 by default ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#what-settingsjson-holds)). The floor of 30 keeps one save of the setting from emptying the log within days, the line that records that save included. A save does not sweep: a lowered number deletes the older days at the next sweep, within a day. Other names in the folder stay. A server that was down for days catches up at its next boot. Days are UTC because `at` is UTC and the backup schedule is, so a day file holds exactly the lines whose `at` starts with its name.

Accepted: a rollback to a version from before `security.logDays`, or a restore run by one, sweeps at that version's fixed 90 days, so with a higher number the older days are gone from `data/` and only the archives keep them. Reopen if owners keep more than 90 days and roll back.

## A restore brings back the archive's log

The folder is in `SERVER_FILES`, so a server backup takes it as plain files, like the avatars ([BACKUP.md](BACKUP.md#a-server-archive-is-a-plain-tar-of-home-archives-manifest-last)), and every archive holds the days the log kept before it for as long as the archive is kept. A restore swaps `data/` whole, so the log comes back as the archive holds it, and the days since stay in `data.pre-restore-<date>-<time>/server/security-log/` until the operator deletes them. The first boot after a restore sweeps the archive's days past the archive's own `security.logDays` again, since `settings.json` comes back with it. A per-home restore does not touch the log.

Accepted: anyone who runs code as the API's user can edit or delete the files. There is no hash chain and nothing leaves the box. Reopen with a forward to syslog.

## What we could add next

- A burst of failures against one account could alert the owner
- The log could go to syslog off the box, against tampering
- People could see their own sign-ins and changes

## See also

- [IDENTITY.md](IDENTITY.md): references
- [SSO.md](SSO.md): the SSO callback
- [BACKUP.md](BACKUP.md): the server archive and restore
- [SCALABILITY.md](SCALABILITY.md): what a second process would share
