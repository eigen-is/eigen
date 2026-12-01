# Proposal: sign in with your organization's account (SSO)

**Status:** designed, not built. `@better-auth/sso` is not installed. Discussed with Tobias in [issue #16](https://github.com/eigen-is/eigen/issues/16), and [section 11](#11-the-owners-rulings) lists what the owner ruled. It builds on the identity model ([IDENTITY.md](../IDENTITY.md)), and where the two differ, IDENTITY.md wins. The identity change is on `develop` since 30 November 2026, so the work can start. SSO ships in 0.5.0 if it is ready and reviewed before 0.5.0 is cut, and otherwise in a 0.5.x. 0.5.0 never waits for it. [ROADMAP-POST-1.md](../ROADMAP-POST-1.md) keeps its row, and [PROPOSAL_EXTERNAL_MAIL_PROVIDER.md](PROPOSAL_EXTERNAL_MAIL_PROVIDER.md) builds on it.

## In short

- An organization that runs its own login system (authentik, Keycloak, Entra, Okta, Zitadel) lets its people sign in to Eigen with it. The owner adds the login system in the Admin app, with no restart and no environment change.
- Eigen uses better-auth's `sso` plugin, at the installed better-auth version. v1 speaks OIDC only.
- **A login is bound to the provider and its `sub`**, never to the address. The `sub` is the fixed id the provider gives each person. So provider + `sub` names one Eigen member id.
- **A provider's domain becomes a member domain** once the owner proved it with a DNS record, and it stays one. One provider per domain. The address a provider sends must be on that domain. A guest never has an address there, so an SSO login never touches a guest.
- **The first SSO sign-in creates the account** when none exists. It joins the default team, and its Home appears at the first request, as for every member.
- **An existing account is linked only when an admin marked it** and the owner proved the domain with a DNS record. Removing a provider clears the marks on its domain. A mistake gives "cannot sign in", never "the wrong person signed in".
- **The owner and the admins never sign in with SSO.** They keep a password, so a broken or hostile provider cannot take over the server.
- Mail, calendar and file apps use app passwords, as they already do.

## 1. Goals and non-goals

Goals:

1. The owner adds the organization's OIDC provider in the Admin app, and its people sign in with it.
2. A person is sent to the right provider by the domain of their address, and gets an account at the first sign-in.
3. SSO sits beside password sign-in. A server can have both.
4. Nothing is built twice: the team join at account creation, the lazy Home and the app passwords exist already.

Not in v1:

- **SAML.** The plugin speaks it, so it is a later form and a test login system, not a redesign. Every provider in the target list speaks OIDC.
- **Eigen as a login system for other apps** (better-auth's `oidcProvider`). Another proposal, if wanted.
- **SCIM.** v1 makes accounts at sign-in. Deleting a person who left stays an admin's job.
- **Mapping provider groups to teams.** Every SSO member is a plain member of the default team. `organizationProvisioning.getRole` is the place for it later.
- **Personal Google, GitHub or Apple sign-in** (`socialProviders`). A different audience. A server whose people all live on one Google Workspace or Microsoft 365 domain needs no runtime providers: `socialProviders` with a check on the `hd` or tenant claim gives the same sign-in with no table and no Admin page. That is phase 0 of [PROPOSAL_EXTERNAL_MAIL_PROVIDER.md](PROPOSAL_EXTERNAL_MAIL_PROVIDER.md), which also needs the mail scopes only `socialProviders` can ask for.
- **An SSO-only server**, with password sign-in turned off. A later server setting.

## 2. What it builds on

### 2.1 The identity change

After the identity change a member is a permanent id (better-auth's `user.id`), and the address is a property of the member. Everything Eigen stores names a member by id: shares, chats, comments, assignments, calendar stamps. An address is translated to an id only at the border, where it comes in from outside. So SSO answers one question: which id is this login? The rest of Eigen does not care how a member signs in.

What the identity change built, and what SSO uses:

- `isMemberDomainAddress` (`apps/api/src/lib/config/server-config.ts`) is the one function that answers "can this address only be a member's?". Today it answers for the mail domain. SSO makes it also answer for each verified provider domain ([3.2](#32-a-providers-domain-is-a-member-domain)). It is synchronous and runs in every check of who someone is: the guest code request (`requestOtp`), the reference checks (`apps/api/src/lib/user/references.ts`), calendar shares, `restoreAuthRows` and the update pass. So it answers for a provider's domain from memory, never with a database read per call.
- Two other questions stay on the mail domain alone: `isInternalAddress` (mail delivery) and `isHostedAddress` (this server keeps the mailbox). A provider's domain can have no mailboxes here.
- `user.create.before` (`apps/api/src/lib/auth/auth.ts`) refuses an account whose address is not on a member domain, and a role address such as postmaster. An SSO account passes once its provider's domain is a member domain.
- `user.update.before` refuses an address change, and the admin role has no `set-email` right. This ships with the identity change and has its test.
- `user.create.after` puts every new member in the default team (`ensureDefaultOrgMembership`). No share waits for a member's account, because a share names a member by id. Only a guest's sign-in and a team join read the share registry (`reconcileShares`).
- `user.delete.after` writes a deleted member into `former_member` in `users3.db`, so old content keeps their name.

### 2.2 The plugin

`@better-auth/sso` stores providers in the auth database and lets them be added while the server runs. It routes a sign-in by the domain of the address and makes an account at the first sign-in. It is versioned with better-auth, so it is installed at 1.7.14, the installed better-auth version.

The package is about 280 kB unpacked. It brings `samlify`, `@xmldom/xmldom`, `fast-xml-parser`, `tldts`, `jose` and `zod`. Its SAML code loads at start even when only OIDC is used. That is the cost, and the owner accepted it in issue #16. The alternative, better-auth's `genericOAuth`, knows only fixed providers and cannot route by domain, so Eigen then writes that routing itself. The owner's yes is asked again right before the package is installed.

### 2.3 What is already there

- **The Home is made lazily.** At a member's first request, `getHome` (`apps/api/src/lib/home/get-home.ts`) makes the Home, the mailbox, the default mount and the quota. It is safe to call twice. A waitlist member gets theirs the same way. So an SSO member needs no new setup code.
- **App passwords for mail, calendar and file apps.** `verifyProtocolAuth` (`apps/api/src/lib/auth/protocol-auth.ts`) tries an app password first, and only then the account password. An SSO member has no password, so IMAP, CalDAV and WebDAV work with an app password, as with Google and Microsoft accounts.

## 3. How an SSO sign-in works

### 3.1 The login is the provider and its `sub`

better-auth stores the `sub` as `accountId` on the `account` row, and looks a login up by provider and `sub` first (`handleOAuthUserInfo`). A known `sub` is a plain sign-in to its account. The address the provider sends then plays no part.

**The provider must give each person a `sub` that is never reused.** Keycloak gives the person's internal id. authentik gives a hash of the user id by default, but it can also be set to the username, the address or the UPN. With such a setting a new Anna can get old Anna's `sub`. If old Anna's account still exists, the new Anna then signs in to it. Eigen cannot see this from outside, and no guard catches it. So the provider screen says it, and so does the self-hosting doc.

`overrideUserInfo` stays off, so a sign-in never copies the provider's address over `user.email`. If the provider later sends a new address for the same `sub`, the member keeps the old one in Eigen. Several addresses per person is [PROPOSAL_IDENTITY_NEXT.md](PROPOSAL_IDENTITY_NEXT.md#several-addresses-per-person).

### 3.2 A provider's domain is a member domain

The owner adds a provider for `acme.com` and sets its DNS record ([4.2](#42-the-dns-record)). When the record checks out, `acme.com` goes on the list of member domains, and `isMemberDomainAddress` answers yes for every address on it. So a guest can never have such an address, and every check of who someone is treats it as a member's.

- **The list is `memberDomains` in the server config** (`ServerConfig` in `apps/api/src/lib/config/server-config.ts`), next to `mailDomain`. Its `JsonStore` reads `config.json` once and answers from memory, so the synchronous `isMemberDomainAddress` needs no query. A server backup already holds `config.json`. No table and no migration.
- **The list only grows.** A domain stays on it after its provider is removed and after its last member is deleted. So a domain never turns back into a guest domain, and an old stored address on it never matches a returning guest.
- **The DNS check puts a domain on the list**, not the add of the provider. A typo, or a domain the organization does not own, never becomes a member domain. Until the check, the plugin signs nobody in through the provider (to check), so nothing waits on it.
- **One domain per provider, and one provider per domain.** Domains match exactly, as `isMemberDomainAddress` does. The plugin also matches subdomains and a comma-separated list, but Eigen does not. An address on `sub.acme.com` is refused by a provider for `acme.com`.
- **The address a provider sends must be on the provider's own domain.** A provider for `acme.com` that sends `jan@other.org` is refused.
- **A domain that has guests.** The DNS step lists the guests on the domain before the owner checks the record. The owner says yes, and at the check they are deleted, with the share registry rows for their addresses. Their old shares and messages stay under the plain address and belong to nobody. The people sign in with SSO as new members, and what they need is shared again.

### 3.3 Linking an account that already exists

When the `sub` is unknown, better-auth looks for an account with the same address and links the login to it. This is how a team that started with passwords moves to SSO. Two things must hold:

- **The domain is proven.** The plugin trusts a provider's address only when the provider's domain is verified (`domainVerification`). It ignores the provider's `email_verified` claim, unless the deprecated `trustEmailVerified` is on, which Eigen leaves off. So authentik's default `email_verified: false` does not matter. The owner proves the domain with a DNS TXT record once ([4.2](#42-the-dns-record)). Until then the plugin links no existing account.
- **The account is marked "may use SSO".** better-auth links only an account with `emailVerified` set. That is `requireLocalEmailVerified`, on by default, and always on from the next minor. Eigen makes every member with `emailVerified: false`, and members use the field for nothing else, so the field is the mark. An admin sets it in the Admin app, per account or with one button for all current members. The Admin app uses the admin plugin's `/admin/update-user`, which the admin role can already call.

An account nobody marked cannot be linked. When an admin forgets the mark, the person cannot sign in, which is the safe way to fail.

A guest is created with `emailVerified: true` (`createGuestUser`), so the mark does not keep SSO away from a guest. The domain rule does: a guest is never on a member domain, and a provider's address must be on its own domain, which is one.

**An account that SSO creates is not marked.** Its person signs in with a known `sub`, which needs no mark. After the owner removes the provider and adds it again, an admin marks the accounts again ([4.3](#43-removing-a-provider)).

**Sharing with a colleague before their first sign-in.** A share names a member by id, so the account must exist first. An admin creates it and marks it, and the colleague's first SSO sign-in links to it. Or the share goes to a team, which a new member joins at the first sign-in.

### 3.4 The guards

All SSO checks live in better-auth's `user.validateUserInfo`. It runs before the user or the login is written, with the action (`create-user`, `link-account` or `sign-in`) and the method. A refusal there leaves nothing behind. `account.create.before` is too late. better-auth writes the user first and the login second, and Eigen's adapter has no transactions. By then `user.create.after` already put the new user in the default team.

The hook also runs for `/admin/create-user`, for sign-up and for every password sign-in. The guards act only when the method is an SSO method (`sso-oidc`, with `source.sso.providerId`). Everything else passes unchanged.

For an SSO login the hook refuses:

- an address that is not on the provider's own domain.
- a second `sub` from the same provider for one account. An unknown `sub` with the address of an account that already has a login from that provider is a new person, not this account.
- an account whose org role is `owner` or `admin`, read with `getOrgRole`, which the server's own checks use, and not `user.role`.

The hook runs at every sign-in, not only at the first. So a member who signed in with SSO and is later made an admin is refused at the next SSO sign-in. The Admin app says so at the promotion: "This person signs in with SSO. As an admin they need a password. Set one now."

That better-auth 1.7.14 calls `validateUserInfo` for every SSO login, with these values, is Tobias's reading of the plugin and of `@better-auth/core`. It is checked when the plugin is installed.

### 3.5 Sessions, sign-out and 2FA

- An SSO sign-in gives a normal better-auth session cookie. Signing out ends the Eigen session only. There is no single sign-out at the provider in v1.
- Eigen's `twoFactor` plugin applies to password sign-ins. An SSO member relies on the provider's own second step.
- 2FA required for the owner and admins, who always sign in with a password, is a separate row in the Security pack of [ROADMAP.md](../ROADMAP.md). It comes after the row that lets an admin remove 2FA for a person who lost their device.

### 3.6 When a person leaves the organization

The provider stops their sign-in, so they cannot reach Eigen in the browser. Their app passwords still work until an admin deletes the account. v1 has no SCIM, so deleting is an admin's job.

**The honest limit.** Suppose the old account is never deleted, and the provider gives the address to a new person with a new `sub`. Then the guards refuse the new person ([3.4](#34-the-guards)). The new person cannot sign in at all, because the address is taken. An admin first deletes the old account. The ROADMAP row "Deactivate a user" gives an admin a gentler step for this.

## 4. The owner's provider screen

One new owner-only page: **Admin app → SSO**. The Admin sidebar is flat, so SSO is one item in the owner's block (`admin-sidebar.tsx`). It comes right after Guest access, the other page about who gets in. The owner always sees it, because providers are added while the server runs. Its icon is not the key, which Guest access has. The page lists the providers and adds and removes them. Each provider has an id, an issuer, one domain, a client id and a client secret. The client secret is never sent back to the browser. The demo-mode block on auth calls stays.

### 4.1 Adding a provider

The page calls Eigen's own owner-only route. That route reads the provider's settings page (its OIDC discovery document) itself and saves the addresses it lists with the provider. The plugin does not fetch it. If it did, the discovery address must be in `trustedOrigins`, the list better-auth also uses for redirects and request origins.

This is the first place where the server fetches an address a person typed, so the check is complete:

- Every address the name resolves to is checked, and only public addresses pass.
- The connection goes to the checked address.
- No redirect is followed.
- There is a timeout and a size limit.

A provider on a private network needs `EIGEN_SSO_PRIVATE_ORIGINS`, a list of origins in the server's environment. It is empty by default. The tests need it, and so does a self-hoster with a login system on a home network. The plugin is the reason. It checks every provider address at registration (`assertOIDCEndpointAllowed`). At sign-in it checks the token, userinfo and key addresses again before each call. It refuses an address that is not public unless its origin is in better-auth's `trustedOrigins`. It has no option for this. So:

- The list is read once at start, and each entry is parsed with `new URL(x).origin`. better-auth matches exact origins, scheme and port included, and treats `*` and `?` as wildcards. A bad entry never matches and gives no error. So an entry with a path, a trailing slash or a wildcard stops the start.
- `auth.ts` adds the list to better-auth's `trustedOrigins` only. `getTrustedOrigins()` stays as it is, because it also feeds CORS in `app.ts`, with credentials. Suppose a login server is on the same site as Eigen, such as a sibling subdomain. With its origin in the CORS list, a page on it can make signed-in requests to the whole API and read the answers.
- The cost is what better-auth's list governs: the plugin's address check, redirects after sign-in, and the origin check on its own routes. Only a self-hoster who sets the variable pays it.
- The owner route lets a private address pass only when its origin is listed, never for "any private address". Every private address in the discovery document (token, userinfo, keys) must be on a listed origin, or sign-in fails later. When the route reads the document, it says so.

The screen also states the rule of [3.1](#31-the-login-is-the-provider-and-its-sub): the provider must give each person a `sub` that is never reused.

### 4.2 The DNS record

`domainVerification` adds a `domain_verified` column to the provider table and mounts two plugin routes, `/sso/request-domain-verification` and `/sso/verify-domain`. Only the user who registered the provider can call them, which is the owner. The page shows the TXT record to set, the guests on the domain ([3.2](#32-a-providers-domain-is-a-member-domain)) and a button to check the record. Until it is checked, the provider signs nobody in, so it also links no existing account (Tobias's reading, to check). A check that passes adds the domain to `memberDomains` and deletes the guests the owner confirmed.

### 4.3 Removing a provider

A provider's issuer and domain cannot be edited, because a login is bound to the provider. To change either, the owner removes the provider and adds it again. The plugin refuses an issuer change while logins exist, and removing a provider removes its logins too (Tobias's reading, to check).

After a remove and a re-add every `sub` is unknown, so each person's next sign-in goes through the address link. Suppose the provider gave old Anna's address to a new person in the meantime, and old Anna's account still exists. Without a rule, the new person is linked to old Anna's whole account, because her login is gone and the second-`sub` guard cannot see it. So:

- **Removing a provider clears the mark of every account on its domain**, also of an account that never signed in with SSO. An admin marked that account for the old provider, and it has no login to show it.
- **After the provider is back, an admin marks the accounts again**, with the list in front of them. A forgotten mark means "cannot sign in", never "the wrong person signed in".
- **Eigen clears the marks itself, before the delete.** The plugin's `guardProviderMutation` runs on delete only with an adapter that has native transactions. Eigen's has none, and turning them on does not help: Drizzle's transactions on `bun:sqlite` are synchronous, and better-auth's callbacks are async. If the delete then fails, only the marks are gone, and the result is again "cannot sign in".
- **A second provider for the same domain is refused**, and so is a domain change through `/sso/update-provider`. The plugin refuses only a second provider with the same `providerId`. A domain change would keep the logins and the marks, so one provider would hold the accounts of two domains.

All three provider rules live in one `hooks.before` in `auth.ts`, on the plugin's `/sso/register`, `/sso/update-provider` and `/sso/delete-provider`. It refuses a domain that already has a provider, refuses a domain change, and clears the marks on delete. The hook runs before the plugin checks who calls, so it checks for the owner itself. So every way to change a provider passes the same rules, Eigen's own owner routes included, because they reach the plugin through `auth.api`. A call through `auth.api` runs the same `hooks.before` as an HTTP call, with the same `ctx.path` (`dispatchAuthEndpoint`, Tobias's reading on 1 December, pinned by a test in phase 1). Only an endpoint called as a plain function skips the hooks.

Tobias expects a remove and a re-add to be rare: when the login system moves to a new address, or the organization switches, say from Keycloak to authentik. Two providers for one domain happen mostly during such a switch. That is his estimate, not a measurement.

### 4.4 Closing the plugin's own route

better-auth mounts `POST /auth/sso/register` itself. The plugin's `providersLimit` is a function that gives the owner 10 and everyone else 0. So the route refuses every other caller, Eigen's own routes included. That closes it in one place, with no path guard in `apps/api/src/routes/auth.ts`. The plugin's update and delete routes allow only whoever registered a provider without an organization, which is the owner (to check). better-auth refuses a provider id that collides with a social provider or a reserved id, and the page shows that error.

## 5. A member's day with SSO

- **The login page** offers SSO beside the password form. When the typed address is on a provider's domain, the page sends the person to that provider. Password sign-in stays.
- **The address.** A member keeps the address the provider sent at the first sign-in. Mail is delivered by address, so the member gets outside mail only when this server hosts mail for that domain. The provider screen recommends a provider domain equal to the server's mail domain for a full mailbox.
- **Apps.** Account settings make app passwords easy to find for a member without a password. The help article on connecting a mail or calendar app links to it. `verifyProtocolAuth` can skip the password fallback when the account has no `credential` row, if that stays a two-line check.

## 6. The auth database

The plugin adds a provider table to `users3.db`, with the `domain_verified` column. That database has no versioned migrations. A new table goes in three places together:

1. `apps/api/auth-schema.ts`, written by better-auth's CLI (`bunx @better-auth/cli generate`) and diffed: new tables only, no changed column. It is registered in both schema maps in `auth.ts`, the `drizzleAdapter` one and `getAuthDrizzleDb`.
2. Setup's `CREATE TABLE` statements (`apps/api/src/lib/setup/setup.ts`), for a new server.
3. `ensureAuthSchemaColumns` (`apps/api/src/lib/auth/auth-schema-columns.ts`), for a running server. It already creates Eigen's own `former_member` table, so the provider table goes beside it.

Once the table ships, server backups keep it, and its layout is Eigen's to keep stable, also when better-auth changes it. The owner's yes for the table is asked right before it is built. No Yjs or drive format changes.

## 7. What changes, per file

| Layer | File | Change |
|---|---|---|
| Package | `apps/api/package.json` | `@better-auth/sso` at the installed better-auth version, 1.7.14. |
| Auth | `apps/api/src/lib/auth/auth.ts` | `sso({ organizationProvisioning: { disabled: true }, providersLimit, domainVerification: { enabled: true } })`. The guards in `user.validateUserInfo`. The provider rules in one `hooks.before` on the plugin's register, update and delete routes ([4.3](#43-removing-a-provider)). The new table in both schema maps. |
| Member domains | `apps/api/src/lib/config/server-config.ts` | `memberDomains` in `ServerConfig`, a list that only grows. The DNS check adds a domain. `isMemberDomainAddress` also answers for it, from memory. |
| Auth tables | `apps/api/auth-schema.ts`, `apps/api/src/lib/setup/setup.ts`, `apps/api/src/lib/auth/auth-schema-columns.ts` | The provider table, in all three. |
| Owner routes | beside `apps/api/src/routes/settings.ts`, gated by `requireOwner`, server-wide with no `:ownerId` | List, add and remove a provider. Add reads the settings page with the full address check. The secret is never returned. |
| Server setting | the server environment, `auth.ts` | `EIGEN_SSO_PRIVATE_ORIGINS`, the origins of a provider on a private network. Empty by default. Added to better-auth's `trustedOrigins`, not to CORS ([4.1](#41-adding-a-provider)). |
| Admin app | `apps/admin` | The SSO page, one sidebar item after Guest access: the list, the add form, the DNS step, the guests to confirm. In the members list, "may use SSO" per account and one button for all current members. The password prompt when an SSO member is made an admin. |
| Login | `apps/space/src/routes/login.tsx` | The SSO sign-in beside the password form. |
| Account settings | the app-passwords section | App passwords easy to find for a member without a password. |
| Docs | `docs/SELF-HOSTING.md`, the help center | The `sub` rule, the DNS step, the marks, app passwords. |

`organizationProvisioning: { disabled: true }` keeps the plugin from adding a team member itself: `user.create.after` already does, and two paths must not both add one user.

## 8. Phases

Each phase is a small pull request, rebased on `develop`.

1. **Plugin, table and guards.** The package, `sso()` in `auth.ts` with `providersLimit`, the table in its three places, `memberDomains`, the guards in `user.validateUserInfo` and the provider rules in `hooks.before`. Done when a provider registered in a test signs a person in from the OIDC stub, end to end.
2. **The owner's screen.** The owner routes, the settings-page read, the DNS step, the guests to confirm, the "may use SSO" marks and the promotion prompt.
3. **Login and apps.** The login page, the app passwords, the docs and the help article. The SSO rules move into [IDENTITY.md](../IDENTITY.md) and the self-hosting doc, and `PROPOSAL_ACCOUNT_IDENTITY.md` is deleted. Issue #16 links to it until then.

## 9. Tests

The tests run an OIDC stub in the test process (`Bun.serve` with a discovery document, the keys and the token and userinfo endpoints). The stub is on a private address, so `test-env.ts` sets `EIGEN_SSO_PRIVATE_ORIGINS` to its origin, with a fixed port. A test file is too late: `preload.ts` loads `auth.ts` through `../lib/home` before any test runs. The stub stays off `localhost:3000` to `3014`, because outside production `DEV_ORIGINS` trusts those already. A stub there passes without the setting and proves nothing. The tests use `getTestContext()` and `authedRequest()` from `apps/api/src/test/setup.ts`.

- A sign-in through the stub creates a member in the default team, and their first request gets a working Home.
- A second sign-in as the same person reuses the account: no second user, no second team membership.
- An existing account is linked only when it is marked and the domain is verified. An unmarked account or an unverified domain is refused.
- The guards refuse an address off the provider's domain, a second `sub` from the same provider for one account, and the owner or an admin. A member who used SSO and is then made an admin is refused at the next SSO sign-in.
- A password sign-in, `/admin/create-user` and a guest sign-in pass the hook unchanged.
- Adding a provider does not make its domain a member domain. The DNS check does, and the domain stays one after the provider is removed. The guests on it are listed, and deleted at the check when the owner says yes.
- A second provider for a domain that has one is refused, and so is a domain change through `/sso/update-provider`. A provider for `acme.com` refuses an address on `sub.acme.com`.
- The settings-page read refuses a private address whose origin is not listed, and a name that resolves to one. A bad entry in `EIGEN_SSO_PRIVATE_ORIGINS` stops the start. It also refuses a redirect, a slow answer and a too-large answer.
- `verifyProtocolAuth` lets an SSO member in with an app password and refuses cleanly without one.
- A member and an admin get 403 from the owner routes and from better-auth's own `/auth/sso/register`.
- Removing a provider clears the mark of every account on its domain, also of an account that never signed in with SSO. After a re-add, an unmarked account is refused, and a marked one links.

## 10. Open questions

1. **Plugin facts to check when it is installed.** Every SSO login passes `user.validateUserInfo` with the method and the provider id. Removing a provider removes its logins. An unverified provider signs nobody in. The `domainVerification` column has the name `domain_verified`. Only the owner can call the plugin's update and delete routes.

## 11. The owner's rulings

From issue #16, 25 November 2026:

- [x] Use `@better-auth/sso`, not `genericOAuth`. The SAML code that loads at start is the cost.
- [x] The provider table in `users3.db`, created by `ensureAuthSchemaColumns` on a running server.
- [x] Three owner-only routes. The plugin's own `/sso/register` is closed by `providersLimit` as a function, not by a path guard. The demo-mode block stays.
- [x] No SSO sign-in to the owner or an admin account in v1.

From the identity work, 27 and 28 November 2026:

- [x] A login is bound to the provider and its `sub`. A provider's domain is a member domain, and the provider's address must be on it.
- [x] Adding a provider for a domain with guests: the owner sees them, says yes, and they are deleted.
- [x] Old password accounts: an admin marks them "may use SSO". The domain is proven with a DNS record. ("An account that SSO creates is marked at that moment" was dropped on 1 December.)
- [x] A member who signs in with SSO and is later made an admin is refused at the next SSO sign-in. The Admin app asks for a password at the promotion.
- [x] Eigen's owner route reads the provider's settings page, public addresses only. A setting in the server's environment allows a private network, from the first version. (The on/off setting became a list of origins on 1 December.)
- [x] An address change is refused, and the admin role has no `set-email` right, until an address-change feature exists.
- [x] The provider must give each person a `sub` that is never reused. The screen and the docs say so.
- [x] 2FA required for the owner and admins: yes, as its own row in the Security pack, not part of SSO.

From 30 November 2026:

- [x] SSO work starts when the identity change is on `develop`. It ships in 0.5.0 if it is ready and reviewed in time, and otherwise in a 0.5.x. 0.5.0 does not wait for it.

From 1 December 2026, on Tobias's answers in issue #16:

- [x] Removing a provider clears the mark of every account on its domain, before the delete. After a re-add, an admin marks the accounts again. An account that SSO creates is not marked.
- [x] One provider per domain, one domain per provider, matched exactly with no subdomains. A domain change on a provider is refused: remove it and add it again.
- [x] The provider rules live in one `hooks.before` on the plugin's register, update and delete routes, which checks for the owner itself.
- [x] Member domains are a stored list that only grows, `memberDomains` in `config.json` next to `mailDomain`. The DNS check adds a domain, not the add of the provider. The guests to confirm move to that step.
- [x] The SSO page is one item in the Admin sidebar, right after Guest access.
- [x] A provider on a private network: `EIGEN_SSO_PRIVATE_ORIGINS` lists its origins, and `auth.ts` adds them to better-auth's `trustedOrigins`, not to CORS. The plugin's own address check leaves no other way. Entries are exact origins, checked at start. The owner route uses the same list.

## 12. Later

- SAML, with an Admin form and a SAML test login system.
- An SSO-only server: a server setting that the login page reads.
- SCIM, to delete a person when the provider removes them.
- Mapping provider groups to teams.
- A per-provider rule to require Eigen's 2FA on top of the provider's.
- Only the owner off SSO, with admins allowed on it (Tobias's note). The owner keeps a password, as the account that still works when the provider is down.
- A setup-wizard step for SSO, if new installs ask for it.

## Words explained

- **SSO, OIDC:** signing in with your organization's account instead of an Eigen password. OIDC is the standard most login systems speak.
- **Provider:** the organization's login system, such as authentik or Keycloak.
- **Issuer:** the address that names a provider.
- **`sub`:** the fixed id a provider gives each person.
- **Member domain:** a domain whose addresses can only be members', never guests'.
- **Link:** attaching an SSO login to an account that already exists.
- **The mark, "may use SSO":** the account's `emailVerified` field, set by an admin. Only a marked account can be linked.
- **App password:** a password made for one mail, calendar or file app, beside the account's sign-in.
