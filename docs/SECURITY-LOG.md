# Security log

> **TLDR:** The security log records who signed in, who failed to, what people changed about their own way in, and what admins and `./eigen` changed, so the owner can find and look into misuse of an account later. It is one JSON-lines file per UTC day in `data/server/security-log/`, kept 90 days. The writer is `apps/api/src/lib/security-log/`, the better-auth side `apps/api/src/lib/auth/security-log-hooks.ts`.

Every line is one JSON object: when (`at`), what (`kind`, and `outcome`, `change` or `action`), who, and for a sign-in or an own change where it came from (the client IP and the browser's User-Agent). The shape is `SecurityLogEvent` in `packages/lib/src/types/security-log.ts`. The files are the only record: there is no database, no route reads them, and nothing alerts on them, by the owner's ruling. An operator reads them with `sudo tail` on the server.

Four kinds of line matter. A `sign-in` is a web sign-in with its outcome, or a refused mail or DAV sign-in. An `own-change` is a signed-in person's change to their password, 2FA or app passwords. An `admin` line is an action of an admin, the owner, `./eigen` (`by: 'cli'`) or the setup link's holder (`by: 'setup'`). A `cap-reached` line says a day's counter is full; a `started` line marks each boot.

What surprises people: a successful mail or DAV sign-in writes nothing ([§ Only refused mail and DAV sign-ins are written](#only-refused-mail-and-dav-sign-ins-are-written)), the better-auth side relies on the plugin order and a side effect of better-auth's session read ([§ A plugin after two-factor turns better-auth's routes into lines](#a-plugin-after-two-factor-turns-better-auths-routes-into-lines)), and a restore puts back the archive's log ([§ A restore brings back the archive's log](#a-restore-brings-back-the-archives-log)).

## A person is a reference, and what was typed is never stored

Every person in a line is a reference ([IDENTITY.md](IDENTITY.md#a-reference-says-who-is-meant-and-nothing-else)): a member's id, a guest's lower-case address, `team_<id>` for a team. A deleted member's id still reads as their name through the former members, so a line outlives the account. A failed sign-in names an account only when the typed address is one; an address no account has is left out, since people type their password into the address field. No line has a field for a password, code, key, token or session id.

Two addresses are stored as text, both ones an admin acted on: a waitlist entry's, which has no account yet, and a team's address on the server's own mail domain.

## Writing never stops a sign-in or an action

`writeSecurityLog` catches everything and returns. A failed write, such as a full disk or a folder that is not writable, reaches the console: the first one, then at most one report an hour that counts the lines lost since the last. The better-auth hook awaits its account lookups inside one `try`, so a failed lookup is a console line, not a 500 (better-auth rethrows anything but its own error from an after-hook).

Each line is one `appendFileSync`, one `write` with `O_APPEND`, so lines land whole and in call order, and no open handle goes stale after a restore. The folder is 0700 and each day file 0600, and only the API (uid 1000) writes them.

Accepted: a full disk can leave half a line at the end of a day file, and the next write starts a new line after it. A reader skips a line that does not parse. Reopen if a log reader shows up that cannot.

## Every field is cut, and each account's lines are capped per kind a day

The writer serializes each line with one `JSON.stringify` whose replacer cuts every string to 256 code points with `…` and removes every control character, line and paragraph separator and bidi control, so a crafted User-Agent cannot break a line, send escape codes to a terminal or show a line reversed. A reason is a code: better-auth's error code, one of Eigen's own, or for an SSO refusal a code from a fixed list, since the browser brings that code back itself; anything else becomes `other`. better-auth sends an `error` the browser brought back on before it checks the provider, so such a line keeps only an OAuth or OpenID Connect code and names no provider: a callback at provider B's address with A's state would otherwise name B. A callback that reached the provider check keeps only better-auth's and Eigen's own codes, and names its provider when one with that id is configured.

The owner ruled that failures need a daily cap, one line when it is hit, and that made-up addresses from many IPs are what the rate limits do not stop. So every counter but the shared ones is one account's, for one kind of line: its failed web sign-ins, its failed mail and DAV sign-ins and its successful sign-ins, 500 a UTC day each, and each kind of its own changes, such as new app passwords or 2FA turned off, 100 a day each. Only failures that name no account share a counter, 5,000 a day each: `web-failed` for web password sign-ins of addresses no account has, `protocol-failed` for mail and DAV sign-ins of such addresses, `sso-failed` for refused SSO callbacks, one per configured provider and one for those that name none, `guest-failed` for refused guest codes, and `second-step-failed` for 2FA codes whose waiting sign-in was used up. A flood against one account, the attacker's own included, then hides nothing against another, a flood of one kind of change hides no other kind, a flood of made-up addresses or forged callbacks hides no other kind of refusal, and a valid account cannot fill the disk with sign-ins. The slot after the last of a counter writes one `cap-reached` line that names the account (`who`) or the provider (`provider`) and what it counted (`counted`), so the flood itself is on record; then nothing more of that counter until the next UTC day. Admin lines are never capped: they need a signed-in admin.

The counts are one map in the API process, cleared at UTC midnight. Its keys are accounts, a bounded set, times a few kinds, plus the shared counters, a few kinds and one per configured provider, so it stays as small as the server's accounts. A day an attacker fills every counter of every account writes about 1 MB per account and 1.5 MB per shared counter.

Accepted: like the rate limits, a restart in a flood allows one more cap's worth that day. Reopen if the log runs as more than one process.

## Only refused mail and DAV sign-ins are written

`verifyProtocolAuth` (`apps/api/src/lib/auth/protocol-auth.ts`) writes a line for each password it refused, with `via` mail or dav, the IP the mail server forwarded or the DAV request came from, and why: `no-account` (an unknown address, or a guest's, which the protocols refuse alike), `wrong-app-password`, `app-password-needed` (the account password of a 2FA account) or `wrong-password`. A success writes nothing: DAV clients sign in on every request, and a line each would bury the rest. A refusal by the failure limit writes nothing either, since it checked no password.

## A plugin after two-factor turns better-auth's routes into lines

A web sign-in, a person's own changes and an admin's team changes go straight to better-auth's routes, so `securityLogHooks` (`apps/api/src/lib/auth/security-log-hooks.ts`), a better-auth plugin with an after-hook, writes their lines. It runs only for a request from a browser: a call through `auth.api` from Eigen's own code, such as the guest and demo sign-in or the demo seeder's teams, is logged by the code that makes it or is no person's action.

**It sits last in the plugin list.** better-auth runs the options' after-hook first, then the plugins' in order, and only after the two-factor plugin's hook on `/sign-in/email` is it known whether the session stood (no 2FA, or a trusted browser) or was swapped for a code challenge. A password sign-in writes `ok` (with `trustedDevice` when the account has 2FA), `code-needed`, or `failed` with better-auth's code. Every password sign-in does the one account lookup, known address or not, so the time to answer does not tell them apart.

A 2FA code without a session is a sign-in's second step, and its failure names the account through the row of the `two_factor` cookie. A code with a session is no sign-in: better-auth reads the session into `ctx.context.session` while the route checks the code, before a turn-on swaps it, so a first right code with 2FA off writes `two-factor-on` and any other writes nothing. `turnsOnTwoFactor` and `endsAppPassword` live in the plugin file, and the IMAP kick in `auth.ts` calls them too ([IMAP.md](IMAP.md#a-sign-out-ends-the-open-imap-sessions)). The organization routes keep their session in a context of their own, so the team lines read it again with `getSessionFromCtx`. An SSO callback is logged once its state was accepted ([SSO.md](SSO.md#a-refused-sign-in-comes-back-as-a-fixed-sentence)).

Accepted: after too many wrong codes better-auth has used up the challenge's row, so that line names no account. A team's removal names only the team, whose row is gone when the hook runs; its creation's line names it.

## An admin line is written by the route, after its action

Every route of the settings, sign-in provider, team, backup, waitlist and setup routers, and the control socket, writes its line through `logAdmin` once its action went through. The control socket is how `./eigen` reaches the running API, so `./eigen reset-password` and Admin's reset write the same line with another `by`. Logging in the route keeps the actor where it is known, and keeps a `lib/` call that is no admin action, such as the role set inside `createMember` or the guests a proven SSO domain deletes, from writing a second line. A refusal writes nothing.

A settings save is written as what it changed (`settingChanges`): each changed leaf as a dot path, with a boolean, a number or a cleared value as its new value and anything else, such as a secret or a mail's subject, only as `changed`. A home archive's download is logged though it is a read, since it hands one admin a whole home, password hash included.

`apps/api/src/test/security-log/admin-actions.test.ts` sorts every route of those routers, and every better-auth path a browser reaches, into logged or not logged with a reason, so a new route or a better-auth update fails until it is sorted. Every router that calls `requireAdmin`, `requireOwner` or `requireTeamAdmin` must be in its list, or its routes escape the check. A route reads the line's target before its action, so a target it cannot name refuses the call before anything happens, never after.

## Refusals that checked no secret write nothing

better-auth's own rate limit answers 429 before any hook runs, the protocol failure limit refuses before a password is checked, a guest's code sent when none is on file checked nothing, and an SSO callback whose state or provider was not accepted checked nothing. None carries a new fact, and each would only fill a counter. A person's own sign-outs in Space's Signed-in browsers (one browser, the others or all), editing a name or photo, and reads are not in the rulings and write nothing; an admin's Sign out everywhere is an admin action and writes `user.signed-out`. Neither does the daily sweep of expired sessions, which is no one's action, nor `./eigen restore`, whose swap runs as root with Eigen stopped and would leave a day file the API cannot append to.

## The sweep keeps 90 days

`sweepSecurityLog` runs at boot and then every 24 hours (`registerScheduledJobs`) and deletes each day file more than 90 days before today, UTC, so every line stays at least 90 whole days. Other names in the folder stay. A server that was down for days catches up at its next boot. Days are UTC because `at` is UTC and the backup schedule is, so a day file holds exactly the lines whose `at` starts with its name.

## A restore brings back the archive's log

The folder is in `SERVER_FILES`, so a server backup takes it as plain files, like the avatars ([BACKUP.md](BACKUP.md#a-server-archive-is-a-plain-tar-of-home-archives-manifest-last)), and every archive holds the 90 days before it for as long as the archive is kept. A restore swaps `data/` whole, so the log comes back as the archive holds it, and the days since stay in `data.pre-restore-<date>-<time>/server/security-log/` until the operator deletes them. The first boot after a restore sweeps the archive's days past 90 again. A per-home restore does not touch the log.

Accepted: anyone who runs code as the API's user can edit or delete the files. There is no hash chain and nothing leaves the box. Reopen with a forward to syslog.

## What we could add next

- The owner and admins could read the log in Admin, one day per request, with the retention as a setting ([ROADMAP.md](ROADMAP.md))
- A burst of failures against one account could alert the owner
- The log could go to syslog off the box, against tampering
- People could see their own sign-ins and changes

## See also

- [IDENTITY.md](IDENTITY.md): references
- [SSO.md](SSO.md): the SSO callback
- [BACKUP.md](BACKUP.md): the server archive and restore
- [SCALABILITY.md](SCALABILITY.md): what a second process would share
