# Single sign-on

> **TLDR:** Single sign-on (SSO) lets a member sign in through their organization's own login system, such as authentik or Keycloak, over OpenID Connect, instead of with an Eigen password. The owner adds each login system in Admin as a sign-in provider for one email domain and proves the domain with a DNS record. A login belongs to the provider and the fixed id it gives the person, never to the address. The server side is `apps/api/src/lib/auth/` (`sso.ts`, `sso-providers.ts`, the hooks in `auth.ts`), around better-auth's SSO plugin; the login side is `packages/lib/src/core/auth/hooks/use-sign-in.ts` and the login page in `packages/ui`.

Eigen names a member by a permanent account id, never by their address ([IDENTITY.md](IDENTITY.md)). Most SSO rules answer one question: which member id does this login belong to? Beyond it, only the login page, the app-password check, Space's security pages and Mail ask how someone signs in.

A login system is the company's own identity server. In Eigen it is a sign-in provider: a row in the plugin's `sso_provider` table in `users3.db`, the server's auth database, with the issuer, the client ID and secret and exactly one domain. Each person who signs in through it gets a login, an `account` row that holds the provider and the `sub`, the fixed id the login system gives that person. A provider is proven once its DNS record checked out. Only a proven provider signs anyone in, and proving it makes its domain a member domain, a domain whose addresses can only belong to members (`memberDomains` in `config.json`, [IDENTITY.md § Members and guests never share a domain](IDENTITY.md#members-and-guests-never-share-a-domain)). The mark is the account's `emailVerified` flag, which an admin sets to let a member's first SSO sign-in link to the account they already have.

better-auth's SSO plugin runs the OpenID Connect flow, stores providers and logins, and proves domains. Eigen wraps it: the owner's routes are the only way to change a provider, a guard checks every SSO login before anything is written, and the login page starts the sign-in. The owner and admins always sign in with a password, so the account that still works when the login system is down is never an SSO one.

Four things surprise people:

- Proving a domain deletes every guest on it ([§ The DNS check deletes every guest on the domain, last](#the-dns-check-deletes-every-guest-on-the-domain-last)).
- A member who had a password before is not linked until an admin allows it ([§ An existing account is linked only once an admin marked it](#an-existing-account-is-linked-only-once-an-admin-marked-it)).
- A member on a provider's domain has no Mail, unless that domain is the mail domain ([§ An account the server does not host gets no Mail](#an-account-the-server-does-not-host-gets-no-mail)).
- Signing out of Eigen leaves the login system signed in ([§ A refused sign-in comes back as a fixed sentence](#a-refused-sign-in-comes-back-as-a-fixed-sentence)).

## An SSO login belongs to the provider and its `sub`, never to the address

better-auth stores the `sub` on the login's `account` row and looks a sign-in up by provider and `sub` first, so a known `sub` signs in to its account whatever address the provider sends. A sign-in never copies the provider's address over the account's either, since Eigen adds every provider without `overrideUserInfo`. That is what keeps a new Anna, who gets the old Anna's address, out of the old Anna's account: she comes with a new `sub`.

Two things Eigen cannot see from outside, so the login system must hold them, and the owner's help article on single sign-on says both. The provider must never give a `sub` to a second person: one set to use the username or the address as `sub` lets a new Anna sign in to the old Anna's account, and no guard can tell. And people must not pick or change their own address there, because until a first SSO sign-in links a `sub`, the address picks the account ([§ An existing account is linked only once an admin marked it](#an-existing-account-is-linked-only-once-an-admin-marked-it)). The owner's add dialog repeats the first rule.

## The owner adds a provider from its settings page

The owner's Single sign-on page in Admin (`apps/admin/src/routes/_auth._owner.sso.tsx`) takes a domain, the issuer, a client ID and a client secret. `addSsoProvider` in `apps/api/src/lib/auth/sso-providers.ts` reads the login system's OpenID settings page once, through the plugin's own fetch, and stores its addresses, so no sign-in fetches the page again. It refuses an address without https unless its origin is listed in `EIGEN_SSO_PRIVATE_ORIGINS`, since over plain http anyone on the way could answer for the provider and sign in as anyone on its domain ([SELF-HOSTING.md](SELF-HOSTING.md)). It refuses an issuer that is a template, such as Microsoft's `common` page, which signs in people of every tenant.

The server fetches the provider's addresses, the settings page at the add and the token, keys and userinfo at every sign-in, only from a public address, from Eigen's own origin, which is always trusted, or from an origin in `EIGEN_SSO_PRIVATE_ORIGINS`. The provider's DNS is trusted as the provider is: each fetch checks what the name resolves to, not the connection that follows.

Accepted: for the addresses a provider's settings page lists, the add checks only the hostname as written. A public name that resolves to a private address passes the add and fails at the first sign-in, when the server fetches the token, the keys or the userinfo. The authorization address is opened by the browser, never by the server.

The provider id is a hash of the domain. That keeps the TXT record's name one DNS label and the id off the plugin's reserved names, and a provider removed and added again gets the same redirect address. Each provider has its own redirect address, `<API>/auth/sso/callback/<providerId>`, built from the API's public address with the proxy's path, which the owner registers at the login system ([SERVER-SETTINGS.md § The SSO page shows what the server returns](SERVER-SETTINGS.md#the-sso-page-shows-what-the-server-returns)).

A provider's issuer and domain can't be edited, because a login is bound to its provider: to change either, the owner removes the provider and adds it again. Only the client secret changes in place, and the plugin counts it no part of who the provider is, so the logins, the marks and the proof stay.

## A provider's domain becomes a member domain at its DNS check

The owner proves a provider's domain with a TXT record, `_eigen-<providerId>` on that domain. The plugin hands out the token; Eigen checks the record and marks the domain proven itself. Until then the plugin signs nobody in through the provider, so it creates and links no account. The check, not the add, puts the domain into `memberDomains`, so a typo or a domain the organization does not own never becomes a member domain. The proof stays although only the owner adds a provider: a stolen owner session could otherwise add a login system of its own for the organization's real domain and take over every marked member at their next SSO sign-in. With the proof it also needs the organization's DNS. The plugin's token would expire after a week, but it only says who put it in DNS, and a DNS change can take longer, so `getSsoDnsStep` keeps it without an expiry.

`memberDomains` is an object keyed by domain, `{ "acme.com": true }`, not a list: `JsonStore` merges a change into an object key by key but replaces an array whole, so two checks at once could lose a domain from a list. `isMemberDomainAddress` reads it from memory, since it runs in every identity check. The object only grows. A domain stays after its provider is removed and after its last member is deleted, so it never turns back into a guest domain, and an old stored address on it never matches a returning guest.

A domain has one provider and a provider one domain, matched exactly: a provider for `acme.com` refuses an address on `sub.acme.com`. The add refuses a second provider for a domain, and `UNIQUE` on the provider table's `domain` holds the rule when two adds race.

## The DNS check deletes every guest on the domain, last

A guest never has an address on a member domain, so the check deletes every guest on the domain, together with the share registry rows addressed to them, which deleting a guest alone keeps ([GUEST-ACCESS.md](GUEST-ACCESS.md)). The Single sign-on page shows the guests and the owner confirms them, but the check takes no list. It reads the guests once the domain is a member domain, when no new guest can be made on it, so a guest who signed in while the owner read the page goes too. Their old shares and messages stay under the plain address and belong to nobody. The people sign in by SSO as new members, and what they need is shared again.

`checkSsoDnsRecord` in `apps/api/src/lib/auth/sso-providers.ts` runs three steps in order: verify the record, add the member domain, delete the guests. The guests go last, so a record that DNS does not show yet fails the check with 409 and every guest keeps their account. Between the proof and the deletion the plugin already trusts the provider, so the guards refuse a link to a guest ([§ The guards check every SSO login before anything is written](#the-guards-check-every-sso-login-before-anything-is-written)).

**Eigen checks the record itself.** Each check asks a fresh `node:dns` `Resolver` for the TXT record and takes the strings, joined and trimmed, that equal `<name>=<token>` or the token alone, as the plugin would, and then sets `domainVerified` on the provider row. Admin's DNS step shows only the token; the other form stays so a record set the way the plugin documents it proves the domain too. The plugin's own `verifyDomain` reads through Bun's shared `node:dns` lookup, which keeps a miss for the zone's negative TTL, so a record added after a too-early check would stay unseen until that ran out.

Accepted: a check that fails after the record is verified leaves the provider verified while the member domain or the guests' deletion is unfinished. The guards refuse each guest left at an SSO sign-in, and an admin can delete them in Admin's Guests page; without the member domain, `user.create.before` refuses every new account on the domain. So the failure locks people out and lets nobody in, and removing the provider and adding it again repairs it. Reopen if such a failure shows up outside a forced test.

## The guards check every SSO login before anything is written

better-auth calls `user.validateUserInfo` (`validateSsoLogin` in `apps/api/src/lib/auth/sso.ts`) before it writes the user or the login, with the action: a new account, a link to an existing one, or a sign-in. A refusal there leaves nothing behind. `account.create.before` would be too late: better-auth writes the user first and the login second, Eigen's adapter has no transactions, and by then `user.create.after` has put the new user in the default team. The hook acts only on a login through a provider; a password sign-in and every account Eigen makes itself pass unchanged. For an SSO login it refuses:

- any login through a provider that is not proven.
- a login system whose own `email` claim is not one plain string ([§ An SSO address is a plain one](#an-sso-address-is-a-plain-one)). better-auth lower-cases the address before the hook sees it, so the hook checks the claim as it was sent and refuses one that lower-cases to anything but the address better-auth uses. Otherwise a Kelvin sign that lower-cases to `k` would link the marked account with the plain address or make that account, and a leading space would make a look-alike member.
- an address that is not on the provider's own domain, with its own code, `address_off_domain`. An owner who entered the wrong domain, such as the one Eigen runs on, meets it at the first sign-in, and the sentence on the page names that cause. Every other refusal of the address or the provider shares `address_not_allowed`.
- a link to or a sign-in by a guest's account.
- anyone whose org role is set and is not exactly `member`, so the owner and admins sign in with a password ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#the-owner-and-admins-sign-in-with-a-password)).
- a second login from the same provider for one account. An unknown `sub` with the address of an account that already has this provider's login is another person.

So when a login system gives a departed person's address to someone new while the old account still exists, the newcomer cannot sign in until an admin deletes the old account. A mistake ends in "cannot sign in", never in "the wrong person signed in".

## An SSO address is a plain one

Plain means a local part of letters, digits, dots, hyphens and underscores, with no dot at either end or two in a row, one `@`, and a domain of labels of letters, digits and hyphens, none starting or ending with a hyphen. Capitals pass, since better-auth lower-cases the address. Many mail servers read a quoted, tagged or routed local part, such as `"postmaster"`, `jan+x` or `jan%evil.com`, as another mailbox, so such an address would make a look-alike member and get past the reserved addresses. A second `@` fails too, which matters because the plugin reads the domain after the first `@` and Eigen after the last.

One predicate holds the rule, `isSsoAddress` in `packages/lib/src/validation/email.ts`, for every SSO address: the login system's claim at a sign-in, the address of a member an admin creates without a password, checked as typed before it is lower-cased so a Kelvin sign is refused, and a member an admin may mark, so a member whose address fails it gets no SSO state in Admin. A login system's address with any other character, such as `jürgen@acme.com` or `jan+x@acme.com`, can't sign in by SSO, so such a person signs in with a password, which an admin can still give them.

## A first sign-in makes a plain member

An SSO sign-in with an unknown `sub` and an address no account holds creates the account, with no admin step. `user.create.before` in `apps/api/src/lib/auth/auth.ts` holds the same rules as for every member: the address must be on a member domain, and on the mail domain a team's address and every reserved name, such as postmaster or info, are refused, which matters when the provider's domain is the mail domain. Accepted: a first SSO sign-in as a reserved name on the mail domain, such as `info@` or `test@`, is refused, since a login system rarely holds such an account. Reopen if a server's users meet it. A login system may send no name, so an empty one becomes the address's local part. The account starts unmarked, and `user.create.after` joins it to the default team as every new member ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#every-new-user-joins-the-default-team)).

Anyone the login system lets use Eigen's client, with an address on the domain, becomes a member this way. So the owner lets only the people who should use Eigen use the client, as the help article says.

## An existing account is linked only once an admin marked it

When the `sub` is unknown, better-auth looks for an account with the provider's address and links the login to it. That is how a team that started with passwords moves to SSO. It links only when two things hold. The provider's domain is proven, since only then does the plugin trust the provider's address; the provider's `email_verified` claim counts for nothing, as Eigen leaves `trustEmailVerified` off. And the account has `emailVerified` set, which better-auth requires before it links (`requireLocalEmailVerified`, on by default).

Members use `emailVerified` for nothing else, so it is the SSO mark. `user.create.before` starts every member unmarked, whatever a provider says of the address, and an admin sets it in Admin with **Allow SSO** on a member, or **Allow SSO for everyone** on the Users page. Both call `allowSso` in `apps/api/src/lib/user/member.ts`, which marks only members `canUseSso` accepts, a plain member whose address is plain and on a proven provider's domain, and refuses the whole list when one is not (`PUT /settings/users/sso-mark`, [SERVER-SETTINGS.md](SERVER-SETTINGS.md#settings-are-the-owners-the-pages-admins-need-are-theirs-too)). An admin can't read the providers, so each row of `GET /settings/users` carries its SSO state, `sso`, decided by the same predicate: the owner, an admin, a guest and an account outside the org never have one. So a mark is always given for the provider that is there now, which removing it relies on. An account nobody marked cannot be linked, so a forgotten mark means "cannot sign in". An account that SSO creates is not marked: its person signs in by a known `sub`, which needs no mark.

A guest is created marked (`createGuestUser` in `apps/api/src/lib/auth/guest-auth.ts`), so the mark alone does not keep SSO from a guest. The provider's address must be on its own domain, a member domain where no guest lives once the check is done, and the guards refuse a guest for the moment in between.

One account starts marked: a member an admin creates with **Signs in with SSO only**, without a password, with a plain address on a proven provider's domain, so the first SSO sign-in with that address opens it (`createMember` in `apps/api/src/lib/user/member.ts`, behind `POST /settings/users`). It writes no `credential` login, and its checks come before the account is written: without a password, an admin gets 400, and so do an address off every proven domain and one with a character SSO refuses ([§ An SSO address is a plain one](#an-sso-address-is-a-plain-one)). With a password, an address on a provider's domain is made unmarked. Whoever first signs in through the provider with that address gets the account, which is why people must not change their own address at the login system. An admin is always created with a password, since an admin never signs in by SSO.

Accepted: if the provider stops being proven between `createMember`'s check and its mark, the create answers 400 and leaves an account with no password and no mark, which an admin deletes. It is rare, and nobody gets in. Reopen if admins meet it.

Accepted: an admin can set a password on any member but the owner, also on one who signs in by SSO, so an admin can sign in as a member with or without SSO. Eigen trusts its admins with members' accounts, and dropping such a password at the first SSO sign-in, or marking only accounts without one, would close nothing while the reset route exists. Reopen if admins lose the right to reset a member's password.

## A password reset or a promotion ends SSO

Admin has no unmark. A password reset is what takes SSO away: `revokeSignIns` in `apps/api/src/lib/auth/sso.ts` ends the sessions, deletes the app passwords, forgets the trusted browsers, clears the mark and deletes the SSO logins, the logins after the other steps, so a step that fails leaves the login for a retry to find. Then it ends the open IMAP sessions, which waits on Dovecot, so a sign-in through the provider meanwhile already finds no login. A sign-in through the provider then finds neither a login nor a mark, and the address is taken, so it is refused ([SERVER-SETTINGS.md § An admin password reset revokes every way in](SERVER-SETTINGS.md#an-admin-password-reset-revokes-every-way-in)).

An admin signs in with a password alone, so making someone an admin whose account has no password or has any SSO login needs a new password, and that runs the same reset (`promotionNeedsPassword` and `setMemberRole` in `apps/api/src/lib/user/member.ts`). Every promotion clears the mark too, so a demotion never brings an old one back ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#the-owner-and-admins-sign-in-with-a-password)).

Accepted: an SSO sign-in already past the callback's check when an admin promotes the person or resets their password, or when the owner removes the provider, can keep its login or its session, because each clean-up sweeps the rows that exist at that moment (`revokeSignIns`, and `removeSsoProvider` in `apps/api/src/lib/auth/sso-providers.ts`). A member promoted without a password while such a sign-in is in flight ends up an admin with one SSO session and one SSO login: their next SSO sign-in is refused, their row shows `promotionNeedsPassword`, and an admin's password reset ends what is left. Closing it would need a second check at every write. Reopen if it shows up outside a forced test.

## Removing a provider runs ordered steps through the plugin's own delete

Removing a provider deletes its logins, so after a re-add every `sub` is unknown and each person's next sign-in goes through the address link. If the login system gave the old Anna's address to someone new in the meantime, and her account still exists, that person would be linked to her whole account. So the remove clears the mark of every account on the domain, also of one that never signed in by SSO, and after the re-add an admin marks the accounts again.

`removeSsoProvider` marks the provider unproven, clears the marks, ends the sessions of the accounts that have a login from it, deletes the TXT token and then deletes the provider through the plugin's own delete. An unproven provider refuses every sign-in, so none lands between the later steps, and the provider goes last, so a remove that failed halfway finds it on a retry and finishes. It stays a sequence of steps that can be retried rather than one transaction of Eigen's own deletes, so a later plugin version's own clean-up still runs. Eigen clears the marks itself because the plugin's guard on a delete needs an adapter with native transactions, which Eigen's is not. Only the accounts with a login from the provider are signed out, not everyone on the domain: the owner is usually on it and has no SSO login. App passwords stay.

## Only Eigen's owner routes change a provider

The plugin's own routes under `/auth/sso/` take any body, so a guard in front of the mount in `apps/api/src/routes/auth.ts` closes them over HTTP with an allowlist, which also closes a route a later plugin version adds. Only `GET /auth/sso/callback/<providerId>` stays open. Each provider has its own redirect address, because the plugin's shared callback finds the provider in the sign-in's state alone, which would let a rogue provider receive an honest one's code. The start of a sign-in, `/auth/sign-in/sso`, is open.

The owner's routes (`apps/api/src/routes/sso-providers.ts`, behind `requireOwner`) hold every provider rule and call the plugin through `auth.api`, which skips the HTTP guard. Two more locks sit behind them: `providersLimit` lets only the owner register a provider, and a provider gets no `organizationId`, so the plugin's own access check admits only the owner who registered it. Which pages and routes are the owner's is in [SERVER-SETTINGS.md](SERVER-SETTINGS.md#settings-are-the-owners-the-pages-admins-need-are-theirs-too).

The scopes a sign-in asks for can't bind it, and nothing in Eigen reads a provider's tokens, so better-auth's `account` hooks write the access, refresh and ID token away on every save (`NO_PROVIDER_TOKENS` in `sso.ts`). No token reaches a backup.

## A member signs in with SSO from any login page but Admin's

`/p/config` lists `ssoDomains`, the proven providers' domains (`provenSsoDomains`). When it lists any, every app's login page but Admin's shows **Sign in with SSO** below the password form. Admin's login route passes `adminsOnly`. Only admins use Admin, and an admin always signs in with a password, so its page shows the password form alone, with no SSO and no Guest tab. With one domain the button goes straight to its provider. With several it asks for the **Work email**, with **Use your password instead** as the way back, and the plugin finds the provider by the address's domain (`useSsoSignIn` in `packages/lib/src/core/auth/hooks/use-sign-in.ts`). A domain with no provider (404) or one not proven yet (401) gets a fixed sentence. The password form sends a full address whole, for a member on a provider's domain who was given a password.

An SSO sign-in asks for no second factor of Eigen's, since better-auth's two-factor step runs on password sign-ins only, and the provider asks its own. Space leaves **Change password** and **Two-factor authentication** out for an account without a password, since both ask for the current one (`useHasPassword`); **Signed-in browsers** shows for every account.

## An SSO sign-in returns only to a page of this server

better-auth's `hooks.before` in `auth.ts` checks the start's body on `/sign-in/sso` as better-call parsed it: each way back is an absolute address of at most 8192 characters (`SSO_RETURN_MAX_LENGTH`) on one of the origins `getTrustedOrigins` lists, which leave out the login systems' private origins, and equals its own canonical form, `URL.parse(value).href`, with no backslash. The cap lets a login page whose own `redirect` carries a deep link, with each non-ASCII character ten to fifteen after double encoding, still start a sign-in.

The sign-in's state stores the ways back as JSON for a caller who has not signed in, so each is bounded, and canonical because JSON writes a quote or a control character as an escape, and UTF-8 stores a character past ASCII in up to three bytes. Canonical form refuses those, a space and a host in capitals, but keeps a backslash in a query or a fragment, so the hook refuses a backslash on its own. A browser's address is canonical, and the client sends `withoutSsoError(…).href`, which writes the query again with a backslash percent-encoded, so a real page always passes.

## A refused sign-in comes back as a fixed sentence

A refused SSO sign-in comes back with a code to the page it started from, the login page or Space's Integrations page, and to Space's login page when better-auth lost the sign-in's state (`onAPIError` in `auth.ts`). A sign-in in progress when its provider is removed comes back to its page with a code, `invalid_state` while the remove runs and `invalid_provider` once the provider is gone, and the page shows the general sentence: the plugin compares the provider, its proof included, with the one the sign-in started on before anything else.

Each callback whose state was accepted writes a sign-in line to the security log, `ok` or `failed` with the code, which reads `other` unless it is code-shaped (letters, digits, `_`, `-` and spaces, at most 64), so no address fits. The line names the provider only when better-auth checked it and one with that id is configured: better-auth redirects on an `error` the browser brought before it looks the provider up, so that line names none ([SECURITY-LOG.md](SECURITY-LOG.md#an-sso-callback-is-written-once-its-state-was-accepted)).

The page shows a fixed sentence for each code (`ssoErrorMessage`) and never the description beside it, since anyone can write a login link with any code and text in it. `useReturnedSsoError` in `packages/ui/src/hooks/` reads the code once and drops `error` and `error_description` from the address in one replace, so a reload doesn't show it again.

Accepted: any error inside the callback that is not an `APIError` answers with better-auth's raw error page instead of coming back to the page, such as a network failure while the plugin fetches the person's details from the login system, or two first sign-ins for one address that hit the unique email at once. The plugin sends only its own refusals back with a code. Nothing is created, and a second try works. Reopen if people report the raw page.

Accepted: signing out ends only Eigen's session, not the login system's, so on a shared computer the next click on **Sign in with SSO** enters as the last person without a prompt. The member's help article tells them to sign out at the login system too. Reopen when RP-initiated logout is wanted.

## An app password needs a recent SSO sign-in

A member without a password reaches mail, calendar and file apps with an app password, which opens IMAP, CalDAV and WebDAV and never expires. So an account without a password makes one only from a session that signed in within `APP_PASSWORD_FRESH_MS` (`apps/api/src/lib/auth/auth.ts`), one day: `hooks.before` compares the session's `createdAt` with it on `/api-key/create` for such an account. better-auth's own `session.freshAge` is 0, so `/list-sessions` serves Signed-in browsers from a session of any age ([SERVER-SETTINGS.md § Space lists the signed-in browsers on better-auth's routes](SERVER-SETTINGS.md#space-lists-the-signed-in-browsers-on-better-auths-routes)). An older session gets better-auth's `SESSION_NOT_FRESH`, and the page's Sign-in section asks the member to click **Confirm with SSO**, a new SSO sign-in that comes back to the Integrations page. The confirm sends `prompt=login`, which asks the login system to sign the person in again instead of passing on a session it still holds. A member with a password is never asked.

Accepted: `prompt=login` comes from the page, so the server can't prove it was sent, and a person at an unlocked browser that holds both sessions can start the sign-in without it. Reopen if the plugin can check the ID token's `auth_time`.

Accepted: a confirm whose sign-in state is lost or expired lands on Space's login page, which sends a signed-in person on to Space home, so no reason shows. Reopen if members report a confirm that seems to go nowhere.

Accepted: without SCIM, removing a person at the login system ends no Eigen session and no app password they made before. better-auth renews a session that is in use and an app password never expires, so both keep working until an admin acts in Eigen too. Deactivate is the one step that stops every way in at once, the password and app passwords included ([SERVER-SETTINGS.md § Deactivate closes every way in and keeps everything](SERVER-SETTINGS.md#deactivate-closes-every-way-in-and-keeps-everything)), and a login system that speaks SCIM takes that step itself ([§ A login system deactivates the people it removes, over SCIM](#a-login-system-deactivates-the-people-it-removes-over-scim)).

## A login system deactivates the people it removes, over SCIM

SCIM is the protocol a login system such as authentik uses to tell an app who joined, changed or left. Eigen answers it under `/scim/v2` (`apps/api/src/routes/scim.ts`, the rules in `apps/api/src/lib/user/scim.ts`), for people only, so a person the login system disables or removes is deactivated here within seconds, with no admin's click. The login system sends the key in `EIGEN_SCIM_TOKEN` as a bearer token, checked by `requireBearerToken` (`apps/api/src/lib/auth/access.ts`) as the metrics key is: unset, or before setup, every route is an empty 404 like an unknown path, and a wrong key is a 401 ([SERVER-SETTINGS.md § A monitor reads the status at /metrics, behind its own key](SERVER-SETTINGS.md#a-monitor-reads-the-status-at-metrics-behind-its-own-key)). The routes take no session, so their paths carry no owner id, and the gateway serves them at `/eigen/scim/v2`.

It reaches only a member `canUseSso` accepts, a plain member on a proven provider's domain: a POST for any other address is a 403, and a GET, PUT or DELETE on any other id is a 404, so the owner, an admin or a guest is never touched. A POST that would create an account at an address a team uses, by its main address or an alias, or at a reserved name is a 403 too, by the same `accountAddressRefusal` (`apps/api/src/lib/user/address-owner.ts`) the account's create hook asks. Every deactivation goes through `deactivateUser` (`apps/api/src/lib/user/deactivate-user.ts`), the same function Admin's Deactivate calls, and the security log names the login system as `by: 'scim'`.

| Request | What Eigen does |
|---|---|
| `POST /Users`, no account has the address | Creates a member without a password, marked for SSO, as Admin's **Signs in with SSO only** does ([§ An existing account is linked only once an admin marked it](#an-existing-account-is-linked-only-once-an-admin-marked-it)), named once from the body, and answers 201. With `active: false` it creates nothing and answers 400 |
| `POST /Users`, a member has the address | Answers with that member's id and changes nothing, the SSO mark included, which stays an admin's choice. `active: false` deactivates a member who is still active, so a person disabled before the login system linked them doesn't wait four hours for its next full sync |
| `PUT /Users/:id` | `active: false` deactivates first and answers 200, whatever else the body holds. Nothing else is written |
| `DELETE /Users/:id` | Deactivates and deletes nothing; an account already deactivated answers 204 too |
| `GET /Users`, `GET /Groups` | An empty list |
| Any other `/Groups` request | 501 |

**`active: false` wins over everything else in a PUT.** authentik sends the whole person in each PUT, and a person who leaves often loses their address there first. Refusing the PUT for its address would refuse the deactivation in it, so a PUT never changes the address or the name: a member sets their own name in Space, as an SSO sign-in leaves it too.

**SCIM never reactivates.** A POST or PUT with `active: true` for a deactivated account answers `active: false` and writes nothing, so bringing somebody back stays an admin's click, also after a mistake at the login system. authentik then sends that person a PUT at every full sync, which costs one request.

**A DELETE deactivates.** RFC 7644 deletes the resource, but a misclick at the login system would then lose a person's mail and files. A deactivated person is locked out and mail to their address is refused until an admin reactivates them ([SERVER-SETTINGS.md § Deactivate closes every way in and keeps everything](SERVER-SETTINGS.md#deactivate-closes-every-way-in-and-keeps-everything)). An unknown id answers 404, which authentik takes as done.

**Every answer repeats the body it got**, with Eigen's `id` and the `active` Eigen holds. authentik stores each answer and, at its full sync every four hours, sends a PUT for any person whose data differs from it, so a dropped key, such as `photos` or `locale`, or an address in lower case would send that person a PUT every time. So the routes read the body as text after the key check and parse it themselves: Elysia parses JSON only under `application/json`, while authentik sends `application/scim+json`, and a body schema would drop the keys it doesn't name. Answers and errors are `application/scim+json`, errors in SCIM's error shape. The app's error handler gives them that shape through `scimErrorAnswer`, with the status and words it gives every route, so an unexpected error is logged and answers a 500 that names no internals. The SCIM router has no `onError` of its own: in Elysia, a plugin's `onError` costs every route registered before it the app's handler, which then answers a raw message.

**The lists are empty.** authentik lists people before a full sync only to link those it hasn't linked yet, by exact user name or address, and a POST links them too; an empty list also keeps the key from reading who is on the server. It lists groups too and retries the whole sync if that fails, so `/Groups` answers an empty list and refuses every write. `GET /ServiceProviderConfig` names every optional part as unsupported, so authentik sends a PUT, never a PATCH.

Accepted: one key covers every proven provider's domain, so on a server with two login systems, the admin of one can deactivate the members of the other. Reopen with a key per provider when a server has two.

Accepted: Eigen has no route for SCIM's partial update, PATCH, and `ServiceProviderConfig` says it is unsupported. authentik sends the whole person in a PUT, so nothing is lost for it. Microsoft Entra ID sends every change as a PATCH and disables a person with one that sets `active` to false, so it can create members but not deactivate them. `active` is taken as a boolean or as the string "True" or "False", which Entra sends. Reopen with PATCH for `active` alone when a team on Entra or Okta asks.

Accepted: two POSTs for one new address at once both pass the lookup, and the second fails with a 500 or a 409, depending on how far the first got. authentik retries it, and the retry finds the account.

Accepted: the API's limit of 1000 requests a minute per address covers the login system too, so a first sync of more than about a thousand people gets 429s for the rest, which authentik retries at its next full sync four hours later. Reopen if a team that size asks.

Accepted: a POST matches an account by address alone, so two people in the login system with one address get the same Eigen id, and removing either one deactivates the account. Telling them apart needs a stored SCIM link, a migration. Reopen if a team reports it.

Accepted: an account an admin deletes in Eigen while the login system still reaches the person comes back empty. authentik's next PUT for them answers 404, so it drops its link and sends a POST, which creates a new account. Shown against authentik 2026.11.1. The help article says to take the person out of the application first. Reopen if a team deletes accounts it still provisions.

## An account the server does not host gets no Mail

The server keeps a mailbox only for an address on its mail domain, with hosted mail on (`isHostedAddress` in `apps/api/src/lib/config/server-config.ts`). A member on a provider's domain that is not the mail domain has none, so their mail lives with the organization's own mail provider. CalDAV, CardDAV, WebDAV and the other apps work as for any member, because none of them needs a mailbox.

Both sides ask the same question. On the server, `requireMailbox` in `apps/api/src/lib/auth/access.ts` answers 403 when they open their own mailbox, on every mail route, and on `/internal/auth/verify` once the password is right, so Dovecot refuses the IMAP and SMTP login ([IMAP.md](IMAP.md#dovecot-asks-the-api-whether-a-password-is-right)). Mail to a role address such as postmaster goes to every admin, but only to those with a mailbox on the server (`apps/api/src/lib/mail/mail.ts`). In the browser, `useHasMailbox` in `packages/lib/src/core/public/hooks/use-public.ts` hides what would use that mailbox, such as Import to mail. The Mail app and Space's mail pages ask `useHasMailAccount` beside it, which a team with a mailbox also satisfies: such a person opens Mail for their teams' mailboxes alone ([MAIL.md](MAIL.md#a-mailbox-opens-for-its-owner-and-for-its-teams-members)). Without any, Mail's root route shows only `MailOffState`, "This server keeps no mailbox for your address", for a bookmarked `/mail`.

## A scratch install with authentik tests the whole sign-in

`docker/test-sso.sh` builds a scratch install of the working tree behind Caddy under `/eigen`, with authentik as the login system in the same Compose project. The owner adds the provider, a DNS check is refused until the TXT record goes into the stack's Unbound and passes after it, a person signs in through authentik as a new member on the provider's own redirect address, the shared callback answers 404, and a person off the domain comes back to Space's login page with the reason. The API tests in `apps/api/src/test/auth/` stub the DNS lookups, so this run is the one that proves the record, the proxy's path and the redirect addresses against a real login system.

## What we could add next

SSO's open work lives here, not in the roadmap (owner, 8 Dec 2026). Each row is a slice that ships on its own.

| Item | Status | Effort | Why defer |
|---|---|---|---|
| **SSO: sign in with a Microsoft or Google account** (`socialProviders`) | 0%. Single sign-on goes through better-auth's `sso` plugin, with login systems the owner adds in Admin ([SSO.md](SSO.md)). | S | A server whose people all live on one Google Workspace or Microsoft 365 domain needs no provider the owner adds: better-auth's `socialProviders` with a check on the `hd` or tenant claim signs them in with no table and no Admin page. It is also the only way to ask for the mail scopes, so the IMAP-backend row needs it first ([proposal](proposals/PROPOSAL_EXTERNAL_MAIL_PROVIDER.md), its phase 0). |
| **SSO: SAML** | 0%. The owner's add registers OpenID Connect providers only (`addSsoProvider` in `apps/api/src/lib/auth/sso-providers.ts`), though the plugin also speaks SAML. | M | Every login system asked for so far speaks OpenID Connect. Needs a SAML form in Admin's Single sign-on page and a SAML login system in the tests. |
| **SSO: a server without password sign-in** | 0%. The login page always shows the password form, beside **Sign in with SSO**. | S | A server setting the login page reads. The owner and admins always sign in with a password ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#the-owner-and-admins-sign-in-with-a-password)). Trigger: a server that asks for it. |
| **SSO: the login system's groups become teams** | 0%. Every SSO member is a plain member of the default team, as every new member is ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#every-new-user-joins-the-default-team)), and SCIM answers every group write with 501 ([§ A login system deactivates the people it removes, over SCIM](#a-login-system-deactivates-the-people-it-removes-over-scim)). | M | Admins add people to teams by hand until a server asks for it. Owner (21 Dec 2026): in its own issue. |
| **SSO: Eigen's two-factor sign-in on top of the provider's** | 0%. An SSO sign-in asks for no second factor of Eigen's, since the provider asks its own ([SSO.md](#a-member-signs-in-with-sso-from-any-login-page-but-admins)). | S | A rule per provider, for a login system without a second factor. |
| **SSO: admins may sign in by SSO, only the owner keeps a password** | 0%. The guards refuse every SSO sign-in by the owner or an admin ([SSO.md](#the-guards-check-every-sso-login-before-anything-is-written)). | S | A suggestion in issue #16. The owner keeps a password, as the account that still works when the login system is down. |
| **SSO: a step in the setup wizard** | 0%. The owner adds a sign-in provider in Admin once setup is done. | S | If new installs ask for it. |

## See also

- [IDENTITY.md](IDENTITY.md): member ids, references and member domains.
- [ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md): why the owner and admins sign in with a password, and promotion.
- [SERVER-SETTINGS.md](SERVER-SETTINGS.md): the owner's Single sign-on page, the SSO mark in Admin and the password reset.
- [GUEST-ACCESS.md](GUEST-ACCESS.md): guests, whom a proven domain removes.
- [SELF-HOSTING.md](SELF-HOSTING.md): `EIGEN_SSO_PRIVATE_ORIGINS` and the redirect address after a domain change.
- The help center's [Set up single sign-on](../apps/index/src/data/support/admin/single-sign-on.md) and [Sign in with SSO](../apps/index/src/data/support/account/sign-in-with-sso.md).
