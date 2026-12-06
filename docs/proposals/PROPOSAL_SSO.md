# Proposal: sign in with your organization's account (SSO)

**Status:** phases 1 to 3 are built. Phase 1: `@better-auth/sso` 1.7.14 is installed, with the provider table, the guards, the closed routes and the member-domain lookup. Phase 2: the owner routes to list, add and remove a provider, show its TXT record and check it, and the `tokenPrefix`. Phase 3: the add that reads the settings page, the client-secret route, the mark route, and the Admin app's Single sign-on page with the marks in Users and the password prompt at a promotion. The org role is the one admin role, written by one route, and better-auth's admin plugin is gone ([3.4](#34-the-guards)). Phase 4 is open ([8](#8-phases)). Discussed with Tobias in [issue #16](https://github.com/eigen-is/eigen/issues/16), and [section 11](#11-the-owners-rulings) lists what the owner ruled. It builds on the identity model ([IDENTITY.md](../IDENTITY.md)), and where the two differ, IDENTITY.md wins. SSO ships in 0.5.0 if it is ready and reviewed before 0.5.0 is cut, and otherwise in a 0.5.x. 0.5.0 never waits for it. [ROADMAP-POST-1.md](../ROADMAP-POST-1.md) keeps its row, and [PROPOSAL_EXTERNAL_MAIL_PROVIDER.md](PROPOSAL_EXTERNAL_MAIL_PROVIDER.md) builds on it.

## In short

- An organization that runs its own login system (authentik, Keycloak, Entra, Okta, Zitadel) lets its people sign in to Eigen with it. The owner adds the login system in the Admin app, with no restart and no environment change.
- Eigen uses better-auth's `sso` plugin, at the installed better-auth version. v1 speaks OIDC only.
- **A login is bound to the provider and its `sub`**, never to the address. The `sub` is the fixed id the provider gives each person. So provider + `sub` names one Eigen member id.
- **A provider's domain becomes a member domain** once the owner proved it with a DNS record, and it stays one. One provider per domain. The address a provider sends must be on that domain. A guest never has an address there, and an SSO login is never linked to a guest account.
- **Only Eigen's owner routes change a provider.** They call the plugin through `auth.api`. The plugin's own provider routes are closed over HTTP, so no hook has to clean up what a caller sends them.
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

The package is about 280 kB unpacked. It brings `samlify`, `@xmldom/xmldom`, `fast-xml-parser`, `tldts`, `jose` and `zod`. Its SAML code loads at start even when only OIDC is used. That is the cost, and the owner accepted it in issue #16. The alternative, better-auth's `genericOAuth`, knows only fixed providers and cannot route by domain, so Eigen then writes that routing itself.

### 2.3 What is already there

- **The Home is made lazily.** At a member's first request, `getHome` (`apps/api/src/lib/home/get-home.ts`) makes the Home, the mailbox, the default mount and the quota. It is safe to call twice. A waitlist member gets theirs the same way. So an SSO member needs no new setup code.
- **App passwords for mail, calendar and file apps.** `verifyProtocolAuth` (`apps/api/src/lib/auth/protocol-auth.ts`) tries an app password first, and only then the account password. An SSO member has no password, so IMAP, CalDAV and WebDAV work with an app password, as with Google and Microsoft accounts.

## 3. How an SSO sign-in works

### 3.1 The login is the provider and its `sub`

better-auth stores the `sub` as `accountId` on the `account` row, and looks a login up by provider and `sub` first (`handleOAuthUserInfo`). A known `sub` is a plain sign-in to its account, and the address the provider sends does not pick the account. The guards still check on every SSO login, a known `sub` included, that the address is on the provider's domain ([3.4](#34-the-guards)).

**The provider must give each person a `sub` that is never reused.** Keycloak gives the person's internal id. authentik gives a hash of the user id by default, but it can also be set to the username, the address or the UPN. With such a setting a new Anna can get old Anna's `sub`. If old Anna's account still exists, the new Anna then signs in to it. Eigen cannot see this from outside, and no guard catches it. So the provider screen says it, and so does the self-hosting doc.

**The provider must not let people pick or change their own address, and only the people who should use Eigen may use its client.** Until a marked account's first SSO sign-in links a `sub`, the address picks the account, and a new address on the domain becomes a new member ([3.3](#33-linking-an-account-that-already-exists)). The help article says so.

`overrideUserInfo` stays off, so a sign-in never copies the provider's address over `user.email`. If the provider later sends a new address for the same `sub`, the member keeps the old one in Eigen. Several addresses per person is [PROPOSAL_IDENTITY_NEXT.md](PROPOSAL_IDENTITY_NEXT.md#several-addresses-per-person).

### 3.2 A provider's domain is a member domain

The owner adds a provider for `acme.com` and sets its DNS record ([4.2](#42-the-dns-record)). When the record checks out, `acme.com` goes on the list of member domains, and `isMemberDomainAddress` answers yes for every address on it. So a guest can never have such an address, and every check of who someone is treats it as a member's.

- **The list is `memberDomains` in the server config** (`ServerConfig` in `apps/api/src/lib/config/server-config.ts`), next to `mailDomain`. Its `JsonStore` reads `config.json` once and answers from memory, so the synchronous `isMemberDomainAddress` needs no query. A server backup already holds `config.json`. No table and no migration. It is stored as an object keyed by domain, `{ "acme.com": true }`, not as a list: `JsonStore` merges a change into a stored object key by key but replaces an array whole, so with a list two domains added at once could lose one.
- **The list only grows.** A domain stays on it after its provider is removed and after its last member is deleted. So a domain never turns back into a guest domain, and an old stored address on it never matches a returning guest.
- **The DNS check puts a domain on the list**, not the add of the provider. A typo, or a domain the organization does not own, never becomes a member domain. Until the check, the plugin signs nobody in through the provider, so nothing waits on it.
- **One domain per provider, and one provider per domain.** Domains match exactly, as `isMemberDomainAddress` does. The plugin also matches subdomains and a comma-separated list, but Eigen does not. An address on `sub.acme.com` is refused by a provider for `acme.com`.
- **The address a provider sends must be on the provider's own domain.** A provider for `acme.com` that sends `jan@other.org` is refused.
- **A domain that has guests.** The DNS step lists the guests on the domain before the owner checks the record. The owner says yes, and after the check passes they are deleted. The check also removes the share registry rows addressed to them, which deleting a guest alone keeps ([4.2](#42-the-dns-record) has the order). Their old shares and messages stay under the plain address and belong to nobody. The people sign in with SSO as new members, and what they need is shared again.

### 3.3 Linking an account that already exists

When the `sub` is unknown, better-auth looks for an account with the same address and links the login to it. This is how a team that started with passwords moves to SSO. Two things must hold:

- **The domain is proven.** The plugin trusts a provider's address only when the provider's domain is verified (`domainVerification`). It ignores the provider's `email_verified` claim, unless the deprecated `trustEmailVerified` is on, which Eigen leaves off. So authentik's default `email_verified: false` does not matter. The owner proves the domain with a DNS TXT record once ([4.2](#42-the-dns-record)). Until then the plugin links no existing account.
- **The account is marked "may use SSO".** better-auth links only an account with `emailVerified` set. That is `requireLocalEmailVerified`, on by default, and always on from the next minor. Eigen makes every member with `emailVerified: false`, and members use the field for nothing else, so the field is the mark. An admin sets it in the Admin app, per account or with one button for all current members. No admin route changes a user's account ([2.1](#21-the-identity-change)), so Eigen has a small route of its own, `PUT /settings/users/sso-mark` with `{ userIds }`, for admins only (`requireAdmin`). It only sets the mark, and only on a row that has an SSO state: an org member on a proven provider's domain whose org role is exactly `member`. So a mark is always given for the provider that is there now ([4.3](#43-removing-a-provider)). One id with no SSO state, such as the owner, an admin, a guest or an account outside the org, refuses the whole list, so the page's "mark all" sends only the rows that have a state. It takes no list cap: the list is the members the Admin app loaded.

The mark cannot be turned off from the Admin app. An account that already signed in with SSO signs in by its known `sub`, which needs no mark, so "off" would stop working after the first sign-in without a word. To take SSO away, or to undo a mark set by mistake, an admin resets the password, which clears the mark and deletes the SSO logins, as below. Deleting the account does not keep the person out: their next SSO sign-in makes a new account, so remove them at the provider too. An admin cannot read the providers, so each member row of the Admin app carries its SSO state, worked out on the server: signs in with SSO, may use SSO, or on a proven domain and not yet marked. Only that last state shows the button, and an admin's row never does.

An account nobody marked cannot be linked. When an admin forgets the mark, the person cannot sign in, which is the safe way to fail.

A guest is created with `emailVerified: true` (`createGuestUser`), so the mark does not keep SSO away from a guest. Two rules do. A guest is never on a member domain, and a provider's address must be on its own domain, which is one. And the guards refuse a link to a guest account ([3.4](#34-the-guards)). The second rule is needed for the moment a domain becomes a member domain: once the DNS check passes, the plugin trusts the provider, and the guests on the domain still exist until they are deleted.

**A password an admin set.** An admin can set a password on any member but the owner (`PUT /settings/user/:userId/password`), also on a member who signs in with SSO. So an admin can sign in as a member, with or without SSO, and SSO adds no new way to do it. Accepted: Eigen trusts its admins with members' accounts. Removing a never-used password at the first SSO sign-in, or marking only accounts without one, would close nothing while that route exists. Reopen it if admins lose the right to reset a member's password. `POST /settings/users` accepts an address on a provider's domain once it is a member domain, but asks for a password; phase 4 makes the password optional for a member, when the login page needs the same domains. Until then the Admin app sets a password and makes the account on the mail domain.

The reset is a full clean-up (`revokeSignIns` in `apps/api/src/lib/auth/sso.ts`, which making a member an admin runs too whenever it asks for a password ([3.4](#34-the-guards))): it ends the sessions, deletes the app passwords, clears the mark and deletes the SSO logins last. The provider then links the account no more, because it is unmarked and its address is taken, so the member signs in with the new password until an admin marks the account again. An account that had only an SSO login now has a password.

**An account that SSO creates is not marked.** Its person signs in with a known `sub`, which needs no mark. After the owner removes the provider and adds it again, an admin marks the accounts again ([4.3](#43-removing-a-provider)).

**Sharing with a colleague before their first sign-in.** A share names a member by id, so the account must exist first. An admin creates it and marks it, and the colleague's first SSO sign-in links to it. Or the share goes to a team, which a new member joins at the first sign-in.

### 3.4 The guards

All SSO checks live in better-auth's `user.validateUserInfo`. It runs before the user or the login is written, with the action (`create-user`, `link-account` or `sign-in`) and the method. A refusal there leaves nothing behind. `account.create.before` is too late. better-auth writes the user first and the login second, and Eigen's adapter has no transactions. By then `user.create.after` already put the new user in the default team.

The hook also runs for `createMember`, which makes every account Eigen creates (setup, the waitlist and Admin), for sign-up and for every password sign-in. The guards act only when the method is an SSO method (`sso-oidc`, with `source.sso.providerId`). Everything else passes unchanged.

For an SSO login the hook refuses:

- an address that is not on the provider's own domain.
- a second `sub` from the same provider for one account. An unknown `sub` with the address of an account that already has a login from that provider is a new person, not this account.
- a link to a guest account.
- an account whose org role is set and is not exactly `member`.

**Eigen keeps the admin role once.** The org membership's role (`getOrgRole`) is the one admin role, and every reader compares it exactly (`isAdminRole` in `packages/lib/src/types/admin.ts`). `user.role` only marks a guest, and no request may set it. The guard allows exactly `member`, so a comma list such as `admin,member`, which the organization plugin would split, fails closed.

**Eigen has exactly one owner.** `requireOwner`, `getOrgOwner()` and `providersLimit` compare the org role with `owner` exactly, and a provider belongs to the user who registered it ([4.1](#41-adding-a-provider)). better-auth's `/auth/organization/update-member-role` would let an owner give the `owner` role to another member, or set their own role to a list such as `owner,admin`, after which no account matches `owner` at all. So it is closed in `disabledPaths`, and Eigen's one role route, `PUT /settings/user/:userId/role`, writes only `admin` or `member` and refuses the owner's row with 403. Handing the owner role to someone else is a feature of its own ([12](#12-later)).

**A promotion that needs a password ends every other way in.** The hook runs at every SSO sign-in, but better-auth renews a session that is in use, so a member made an admin could stay signed in through SSO without ever signing in again. So the role route (`setMemberRole` in `apps/api/src/lib/user/member.ts`) asks for a password whenever the account has no password or has an SSO login (`promotionNeedsPassword`), and sets it first through the admin's password reset, which ends every session and app password, clears the mark and deletes the SSO logins last. Every promotion clears the mark. A step that fails leaves the logins, and a retry with the same password finishes. "No owner or admin holds an SSO login" then holds but for an SSO sign-in already in flight at the promotion, which can leave one login and one session until a password reset ([ORGANISATIONS-AND-TEAMS.md](../ORGANISATIONS-AND-TEAMS.md#the-owner-and-admins-sign-in-with-a-password)). Their next SSO sign-in comes with an unknown `sub`, and the guard refuses the link. The organization's invitation routes are closed ([4.4](#44-closing-the-plugins-own-routes)), so an invitation never makes an admin, and `addMember` has no HTTP route. The Admin app's **Make admin** dialog says so: the person is signed out everywhere, their app passwords stop working, and from then on they sign in with the password it sets.

better-auth 1.7.14 calls `validateUserInfo` with the target account's id for a link and a returning sign-in, and without one for a new account (`handleOAuthUserInfo`). Every SSO login passes it with the method `sso-oidc` and the provider id.

### 3.5 Sessions, sign-out and 2FA

- An SSO sign-in gives a normal better-auth session cookie. Signing out ends the Eigen session only. There is no single sign-out at the provider in v1.
- Eigen's `twoFactor` plugin applies to password sign-ins. An SSO member relies on the provider's own second step.
- 2FA required for the owner and admins, who always sign in with a password, is a separate row in the Security pack of [ROADMAP.md](../ROADMAP.md). It comes after the row that lets an admin remove 2FA for a person who lost their device.

### 3.6 When a person leaves the organization

The provider stops their new sign-ins. A browser session they already have keeps working, since better-auth renews it while it is used, and so do their app passwords, until an admin resets the password or deletes the account. v1 has no SCIM, so deleting is an admin's job.

**The honest limit.** Suppose the old account is never deleted, and the provider gives the address to a new person with a new `sub`. Then the guards refuse the new person ([3.4](#34-the-guards)). The new person cannot sign in at all, because the address is taken. An admin first deletes the old account. The ROADMAP row "Deactivate a user" gives an admin a gentler step for this.

## 4. The owner's provider screen

One new owner-only page: **Admin app → SSO**. The Admin sidebar is flat, so SSO is one item in the owner's block (`admin-sidebar.tsx`). It comes right after Guest access, the other page about who gets in. The owner always sees it, because providers are added while the server runs. Its icon is not the key, which Guest access has. The page lists the providers and adds and removes them. Each provider has an id, an issuer, one domain, a client id and a client secret. The client secret is never sent back to the browser. The demo-mode block on auth calls stays.

The page calls Eigen's own owner-only routes beside `apps/api/src/routes/settings.ts`, behind `requireOwner`, server-wide with no `:ownerId`: list, add and remove a provider, show its TXT record, check the record, and change its client secret. Each has a typed body and builds the plugin's body itself, then calls the plugin through `auth.api` with the owner's session. All provider rules live in these routes. A call through `auth.api` skips the HTTP router, so the closed paths of [4.4](#44-closing-the-plugins-own-routes) do not stop it.

### 4.1 Adding a provider

The add route sends the plugin OIDC only, one plain lower-case domain, `skipDiscovery` with the addresses, and no mapping, `samlConfig`, `overrideUserInfo` or `organizationId`. Without `organizationId` the plugin's own access check on a provider (`checkProviderAccess`, `listSSOProviders`) admits only the user who registered it, the owner. With it, any org admin passes. That check is a second lock behind the closed paths and `requireOwner`. Setting `organizationId` would not make a provider the server's either: the plugin writes `userId` in both cases, and `sso_provider.user_id` cascades on delete. It refuses a domain that already has a provider. The table holds that rule too, with `UNIQUE` on `domain` ([6](#6-the-auth-database)), because two adds at once can both pass the route's check. The second then fails with the plugin's or the database's error, and one provider is stored. It makes the provider id itself, from `[a-z0-9-]` and at most 56 characters, because the id is part of the TXT record's name, `_eigen-<providerId>`, and the plugin refuses a name over 63 characters ([4.2](#42-the-dns-record)). The id is `sso-` and the first 16 hex characters of the domain's SHA-256, not the domain with its dots replaced: two domains such as `a-b.com` and `a.b.com` would then share an id. A hash also keeps the id off the plugin's reserved ones, and a re-add of the domain gets the same id, so the redirect address the login system holds stays.

It asks for the scopes `openid email profile`, as the default the provider sees. The plugin's default adds `offline_access`. The scopes do not bind a sign-in, though: `/auth/sign-in/sso` prefers the scopes in its body, and the person can change `scope=` in the address the browser opens. So Eigen keeps no token at all. better-auth writes the provider's access, refresh and ID token to the login's `account` row at a link, at a new account and at every sign-in, and all three pass `databaseHooks.account` `create.before` and `update.before`. Those two hooks clear the three tokens. Nothing in Eigen reads them, so no token reaches a server backup, whatever scopes were asked for. `account.encryptOAuthTokens` stays off: it has nothing left to protect, and it never covered the ID token.

The owner types the issuer, or pastes the settings page's own address, such as authentik's OpenID Configuration URL. The route reads the provider's settings page (its OIDC discovery document) with the plugin's fetch and stores the page's issuer and addresses with the provider, and the token auth method the page offers (`selectTokenEndpointAuthMethod`). It takes the issuer from the document: the plugin compares the issuer with the token's `iss` exactly, and authentik's ends in a slash an owner easily leaves off. So the route checks only that the document has the required fields (`validateDiscoveryDocument(doc, doc.issuer)`), never that its issuer equals the typed one. It refuses an address that is not https, the settings page's own included, unless its origin is trusted: over plain http anyone between the server and the provider could hand over their own keys and sign in as anyone on the domain. It refuses an issuer that is a template, such as the one Microsoft's common page lists: those addresses sign in people of every tenant, and the plugin checks the issuer only on an ID token. Every other refusal is registration's own, which checks every address also with `skipDiscovery` and fetches nothing then: an address that is no full URL, a private host whose origin is not trusted, and `private_key_jwt`, for which Eigen has no key. The plugin's own discovery is not used: it demands the discovery address in `trustedOrigins`, the list better-auth also uses for redirects and request origins.

The route reads the document with the plugin's exported `computeDiscoveryUrl` and `fetchDiscoveryDocument`, passing `isTrustedOrigin` from `auth.$context` as the predicate, which the plugin calls with a full URL. That is the fetch the plugin makes for every provider address, by the same rule as registration and every sign-in:

- The name and every address it resolves to must be public, unless the origin is trusted.
- No redirect is followed.
- It gives up when no answer starts within 10 s.

There is no pinned connection and no size limit. Only the owner chooses the URL, and the owner can already type any token, keys or userinfo address, which the plugin fetches at every sign-in with no pin and no size limit. A pinned read in this one route would close nothing. For the same reason the provider's DNS is trusted as the provider is, and SELF-HOSTING.md says so in a sentence.

A provider on a private network needs `EIGEN_SSO_PRIVATE_ORIGINS`, a list of origins in the server's environment. It is empty by default. The tests need it, and so does a self-hoster with a login system on a home network. The plugin is the reason. It checks every provider address at registration (`assertOIDCEndpointAllowed`). At sign-in it checks the token, userinfo and key addresses again before each call. It refuses an address that is not public unless its origin is in better-auth's `trustedOrigins`. It has no option for this. So:

- The list is read once at start, and each entry is parsed with `new URL(x).origin`. better-auth matches exact origins, scheme and port included, and treats `*` and `?` as wildcards. A bad entry never matches and gives no error. So an entry with a path, a trailing slash or a wildcard stops the start.
- `auth.ts` adds the list to better-auth's `trustedOrigins` only. `getTrustedOrigins()` stays as it is, because it also feeds CORS in `app.ts`, with credentials. Suppose a login server is on the same site as Eigen, such as a sibling subdomain. With its origin in the CORS list, a page on it can make signed-in requests to the whole API and read the answers.
- The cost is what better-auth's list governs: the plugin's address check, redirects after sign-in, and the origin check on its own routes. Only a self-hoster who sets the variable pays it.
- The owner route lets a private address pass only when its origin is in better-auth's `trustedOrigins`, never for "any private address". Registration checks each address's host in the discovery document again, and the plugin checks what it resolves to before every sign-in fetch.

The screen also states the rule of [3.1](#31-the-login-is-the-provider-and-its-sub): the provider must give each person a `sub` that is never reused.

### 4.2 The DNS record

`domainVerification` adds a `domain_verified` column to the provider table and mounts two plugin routes, `/sso/request-domain-verification` and `/sso/verify-domain`. Only the user who registered the provider can call them, which is the owner. Eigen's two DNS routes call them through `auth.api`. `domainVerification.tokenPrefix: 'eigen'` names the record `_eigen-<providerId>`, so the owner never sees the library's name. The prefix is also the key of the plugin's verification row, so it never changes once a record exists. The page shows the TXT record to set, the guests on the domain ([3.2](#32-a-providers-domain-is-a-member-domain)) and a button to check the record. Until it is checked, the provider signs nobody in, so it also links no existing account.

The record has its own route, a GET that shows the record and the guests on the domain. The plugin's token lasts seven days, but it only says who put it in DNS, and a DNS change can take longer. So the route lifts the expiry, and the token stays valid until the provider is removed, which deletes it. Once the domain is proven, the route shows no record, only the guests left.

The check runs in this order:

1. It calls `verifyDomain`, unless the provider row already says `domainVerified`. A record that is not in DNS yet answers 409.
2. It adds the domain to `memberDomains`.
3. It deletes every guest on the domain at that moment, and the share registry rows addressed to them. No guest can be made on the domain any more by then. That is the list the page showed, plus any guest who signed in while the owner read it.

The guests go last, because a record that has not reached the DNS yet fails the check, and the guests must still have their accounts then. Until step 3 is done, a guest on the domain still exists while the plugin already trusts the provider, so the guards refuse a link to a guest ([3.4](#34-the-guards)).

Accepted: a check that fails after `verifyDomain` leaves the provider verified, so the page offers no second check, and any guests left on the domain stay. The guards refuse each of them at an SSO sign-in, and an admin deletes them in Admin → Guests; with the member domain not yet written, the user hook refuses every new account on the domain, so the failure locks people out and lets nobody in. Removing the provider and adding it again repairs it. Reopen if such a failure shows up outside a forced test.

### 4.3 Removing a provider

A provider's issuer and domain cannot be edited, because a login is bound to the provider. To change either, the owner removes the provider and adds it again. The plugin refuses an issuer change while logins exist, and removing a provider removes its logins too (`deleteSSOProvider`).

The client secret is different. Secrets get rotated, and Entra lets one live two years at most. Removing and adding the provider for that would remove every login and clear every mark. So the secret has its own owner route, which sends `auth.api.updateSSOProvider` only the new secret. The plugin does not count the secret as an identity field, so the logins, the marks and `domainVerified` stay.

After a remove and a re-add every `sub` is unknown, so each person's next sign-in goes through the address link. Suppose the provider gave old Anna's address to a new person in the meantime, and old Anna's account still exists. Without a rule, the new person is linked to old Anna's whole account, because her login is gone and the second-`sub` guard cannot see it. So:

- **Removing a provider clears the mark of every account on its domain**, also of an account that never signed in with SSO. An admin marked that account for the old provider, and it has no login to show it.
- **After the provider is back, an admin marks the accounts again**, with the list in front of them. A forgotten mark means "cannot sign in", never "the wrong person signed in".
- **Eigen clears the marks itself, before the delete.** The plugin's `guardProviderMutation` runs on delete only with an adapter that has native transactions. Eigen's has none, and turning them on does not help: Drizzle's transactions on `bun:sqlite` are synchronous, and better-auth's callbacks are async. If the delete then fails, only the marks are gone, and the result is again "cannot sign in".
- **A second provider for the same domain is refused**, by the add route. The plugin refuses only a second provider with the same `providerId`. No route changes a provider's domain: a domain change would keep the logins and the marks, so one provider would hold the accounts of two domains.

The remove route runs in this order: mark the provider unproven, clear the marks, collect the accounts that have a login from this provider, end those accounts' sessions, delete the TXT token, then delete the provider. Deleting a provider ends no session by itself. An unproven provider refuses every sign-in that reaches the plugin's check after the first step, and the provider goes last, so a remove that failed halfway finds it on a retry and finishes. Only those accounts' sessions end, not every account's on the domain: the owner is usually on it, and has no SSO login.

Tobias expects a remove and a re-add to be rare: when the login system moves to a new address, or the organization switches, say from Keycloak to authentik. Two providers for one domain happen mostly during such a switch. That is his estimate, not a measurement.

### 4.4 Closing the plugin's own routes

better-auth mounts the plugin's routes under `/auth/sso/`: register, update, delete, list and read a provider, the two DNS routes, and the SAML routes. They take any body, and guarding them with `hooks.before` meant cleaning up each body and finding a new way around the guard at every review. So they are closed over HTTP, and Eigen's owner routes are the only way to change a provider.

- **An allowlist in front of the mount**, in `apps/api/src/routes/auth.ts`, where `/auth/sign-up/email` is already refused. Under `/auth/sso/` only `GET /auth/sso/callback/<providerId>` stays open, so each provider has its own redirect address. The shared `/sso/callback` finds the provider in the sign-in's state alone, so a rogue provider could send a person on to an honest one and receive the honest one's code (an OAuth mix-up). It serves only the plugin's `redirectURI` option, which Eigen does not set, so it stays closed. `/auth/sign-in/sso` is outside `/sso/` and stays open. An allowlist also closes a route that a later plugin version adds. `disabledPaths` cannot: it refuses only the exact paths it lists.
- **better-auth's `baseURL` carries the proxy's path.** It builds the redirect address from `baseURL`, so `baseURL` is the API's public address, such as `https://eigen.example.org/eigen/auth` (`AUTH_BASE_URL`). Its router then expects that path too, while the proxy strips `/eigen`, so the mount puts the path back on each request before better-auth reads it. The guard reads the path as the proxy hands it on.
- **A test tries the variants**: a trailing slash, a double slash, upper case, a dot segment and a percent-encoded path. The guard and better-auth's router read the same path, and the router neither decodes nor folds case, so each variant is refused today. The test keeps it so.
- **`providersLimit` stays**, a function that gives the owner 10 and everyone else 0. With the path closed it guards nothing, but register is the one plugin route with no owner check of its own, and the line is a second lock.
- **The organization's invitation routes are closed** in `disabledPaths`, beside `/organization/leave`. People arrive through the waitlist or an admin, never through an invitation, and an accepted invitation could make an admin past the role route of [3.4](#34-the-guards).

better-auth refuses a provider id that collides with a social provider or a reserved id, and the page shows that error.

## 5. A member's day with SSO

- **The login page** offers SSO beside the password form. When the typed address is on a provider's domain, the page sends the person to that provider. Password sign-in stays.
- **The address.** A member keeps the address the provider sent at the first sign-in. Mail is delivered by address, so the member gets outside mail only when this server hosts mail for that domain. The provider screen recommends a provider domain equal to the server's mail domain for a full mailbox.
- **Apps.** Account settings make app passwords easy to find for a member without a password. The help article on connecting a mail or calendar app links to it. `verifyProtocolAuth` can skip the password fallback when the account has no `credential` row, if that stays a two-line check.

## 6. The auth database

The plugin adds a provider table to `users3.db`, with the `domain_verified` column. That database has no versioned migrations. The table lives in two places, with `UNIQUE` on `domain`, which the plugin's own schema does not have ([4.1](#41-adding-a-provider)):

1. `apps/api/auth-schema.ts`, written by better-auth's CLI (`bunx @better-auth/cli generate`) and diffed: new tables only, no changed column. Both Drizzle handles in `auth.ts` take the whole schema module, so no schema map needs an edit.
2. `ensureAuthSchemaColumns` (`apps/api/src/lib/auth/auth-schema-columns.ts`), beside Eigen's own `former_member` table. It runs at every start and in setup, so a running server and a new one both get the table.

Server backups keep the table, and its layout is Eigen's to keep stable, also when better-auth changes it. No Yjs or drive format changes.

## 7. What changes, per file

| Layer | File | Change |
|---|---|---|
| Package | `apps/api/package.json` | `@better-auth/sso` at the installed better-auth version, 1.7.14. |
| Auth | `apps/api/src/lib/auth/auth.ts` | `sso({ organizationProvisioning: { disabled: true }, providersLimit, domainVerification: { enabled: true, tokenPrefix: 'eigen' } })`. The `account` hooks that clear the provider's tokens ([4.1](#41-adding-a-provider)). The guards in `user.validateUserInfo`. The invitation routes and `update-member-role` in `disabledPaths` ([3.4](#34-the-guards)). `baseURL` is the API's public address with the proxy's path ([4.4](#44-closing-the-plugins-own-routes)). |
| Auth routes | `apps/api/src/routes/auth.ts` | The allowlist under `/auth/sso/`, beside the sign-up guard, and the proxy's path put back on each request for better-auth ([4.4](#44-closing-the-plugins-own-routes)). |
| Member domains | `apps/api/src/lib/config/server-config.ts` | `memberDomains` in `ServerConfig`, an object keyed by domain that only grows. The DNS check adds a domain. `isMemberDomainAddress` also answers for it, from memory. |
| Auth tables | `apps/api/auth-schema.ts`, `apps/api/src/lib/auth/auth-schema-columns.ts` | The provider table, in both, with `UNIQUE` on `domain`. |
| Owner routes | beside `apps/api/src/routes/settings.ts`, gated by `requireOwner`, server-wide with no `:ownerId` | List, add and remove a provider, show its TXT record, check the record, change the client secret. They hold every provider rule and call the plugin through `auth.api` ([4](#4-the-owners-provider-screen)). From phase 3 add takes the issuer and reads the settings page with the plugin's fetch. The secret is never returned. |
| Server setting | the server environment, `auth.ts` | `EIGEN_SSO_PRIVATE_ORIGINS`, the origins of a provider on a private network. Empty by default. Added to better-auth's `trustedOrigins`, not to CORS ([4.1](#41-adding-a-provider)). |
| Admin app | `apps/admin` | The SSO page, one sidebar item after Guest access: the list, the add form, the DNS step, the guests to confirm. In the members list, each member's SSO state, a button that marks one account and one that marks every member not yet marked, through `PUT /settings/users/sso-mark`. The password prompt when an SSO member is made an admin. |
| Login | `apps/space/src/routes/login.tsx` | The SSO sign-in beside the password form. |
| Account settings | the app-passwords section | App passwords easy to find for a member without a password. |
| Docs | `docs/SELF-HOSTING.md`, the help center | The `sub` rule, the DNS step, the marks, app passwords. |

`organizationProvisioning: { disabled: true }` keeps the plugin from adding a team member itself: `user.create.after` already does, and two paths must not both add one user.

## 8. Phases

Each phase is a small pull request, rebased on `develop`.

1. **Plugin, table and guards.** The package, `sso()` in `auth.ts` with `providersLimit`, the table in its two places, `memberDomains`, the guards in `user.validateUserInfo`, the hooks that clear the provider's tokens, and the closed paths. Done when a provider registered in a test signs a person in from the OIDC stub, end to end.
2. **The owner routes.** List, add, remove, the TXT record and its check, with the provider rules, the DNS step's order and the guests to confirm. The add route takes the addresses as typed. The `tokenPrefix`, and the one-owner rule, with the role tests fixed and the rule in [ORGANISATIONS-AND-TEAMS.md](../ORGANISATIONS-AND-TEAMS.md). A pull request of its own, because phase 1 grew.
3. **The owner's screen.** Two pull requests: first the routes (the add route reading the settings page with the plugin's fetch, the client-secret route and the mark route), then the Admin page, the "may use SSO" marks and the promotion prompt.
4. **Login and apps.** The login page, the Admin app making an account on a provider's domain without a password through `POST /settings/users`, whose password becomes optional for a member, the app passwords and the docs. The SSO rules move into [IDENTITY.md](../IDENTITY.md) and the self-hosting doc, and `PROPOSAL_ACCOUNT_IDENTITY.md` is deleted. Issue #16 links to it until then.
5. **Two closing audits, before the last merge.** Over every file the program touched: one cold seat briefed with CODE-STANDARDS.md and the file list only, and one that looks only for over-engineering and code kept for a very rare edge case. Their findings get one fix round.

## 9. Tests

The tests run an OIDC stub in the test process (`Bun.serve` with a discovery document, the keys and the token and userinfo endpoints). The stub is on a private address, so `test-env.ts` sets `EIGEN_SSO_PRIVATE_ORIGINS` to its origin, with a fixed port. A test file is too late: `preload.ts` loads `auth.ts` through `../lib/home` before any test runs. The stub stays off `localhost:3000` to `3014`, because outside production `DEV_ORIGINS` trusts those already. A stub there passes without the setting and proves nothing. The tests use `getTestContext()` and `authedRequest()` from `apps/api/src/test/setup.ts`.

- A sign-in through the stub creates a member in the default team, and their first request gets a working Home.
- A second sign-in as the same person reuses the account: no second user, no second team membership.
- An existing account is linked only when it is marked and the domain is verified. An unmarked account or an unverified domain is refused.
- The guards refuse an address off the provider's domain, a second `sub` from the same provider for one account, a link to a guest, and anyone whose org role is not exactly `member`, a list such as `admin,member` included.
- Making an SSO member an admin without a password is refused. With one, it deletes their SSO logins and ends their sessions and app passwords. Their next SSO sign-in is refused.
- A password sign-in, `createMember` and a guest sign-in pass the hook unchanged.
- After a first sign-in, a link and a second sign-in, the `account` row holds no access, refresh or ID token.
- Adding a provider does not make its domain a member domain. The DNS check does, and the domain stays one after the provider is removed. The guests on it are listed, and every guest on the domain is deleted after a check that passes. A check that fails deletes no guest.
- A second provider for a domain that has one is refused with a 409. A provider for `acme.com` refuses an address on `sub.acme.com`. A provider id longer than 56 characters is never made, and the TXT record is named `_eigen-<providerId>`.
- Nobody sets the `owner` role: the role route takes only `admin` or `member` and refuses the owner's row, and `/organization/update-member-role` answers 404. An admin can change member and admin roles.
- Changing the client secret keeps the logins, the marks and `domainVerified`.
- The settings-page read refuses a private address whose origin is not listed, and a redirect. It takes the issuer from the document, trailing slash included. A bad entry in `EIGEN_SSO_PRIVATE_ORIGINS` stops the start. A slow answer, a large one and a name that resolves to a private address get no test: that is the plugin's fetch, and a test of it would need a timeout only the test sets.
- The mark route marks members on a proven provider's domain and refuses the whole list when one id is off such a domain.
- `verifyProtocolAuth` lets an SSO member in with an app password and refuses cleanly without one.
- A member and an admin get 403 from the owner routes. Every plugin route under `/auth/sso/` but a provider's callback is refused over HTTP, also with a trailing slash, a double slash, upper case, a dot segment or a percent-encoded path. The owner routes still reach the plugin through `auth.api`. The invitation routes are refused.
- Removing a provider clears the mark of every account on its domain, also of an account that never signed in with SSO, and ends the sessions of the accounts that had a login from it, not the owner's. After a re-add, an unmarked account is refused, and a marked one links.

## 10. Open questions

None.

## 11. The owner's rulings

From issue #16, 25 November 2026:

- [x] Use `@better-auth/sso`, not `genericOAuth`. The SAML code that loads at start is the cost.
- [x] The provider table in `users3.db`, created by `ensureAuthSchemaColumns` on a running server.
- [x] Three owner-only routes. The plugin's own `/sso/register` is closed by `providersLimit` as a function, not by a path guard. The demo-mode block stays. (On 2 December the plugin's routes were closed by a path allowlist after all, and `providersLimit` stays as a second lock.)
- [x] No SSO sign-in to the owner or an admin account in v1.

From the identity work, 27 and 28 November 2026:

- [x] A login is bound to the provider and its `sub`. A provider's domain is a member domain, and the provider's address must be on it.
- [x] Adding a provider for a domain with guests: the owner sees them, says yes, and they are deleted.
- [x] Old password accounts: an admin marks them "may use SSO". The domain is proven with a DNS record. ("An account that SSO creates is marked at that moment" was dropped on 1 December.)
- [x] A member who signs in with SSO and is later made an admin is refused at the next SSO sign-in. The Admin app asks for a password at the promotion. (On 2 December the promotion itself deletes the SSO logins and ends the sessions. On 6 December it asks for a password whenever the account has none or has an SSO login.)
- [x] Eigen's owner route reads the provider's settings page, public addresses only. A setting in the server's environment allows a private network, from the first version. (The on/off setting became a list of origins on 1 December.)
- [x] An address change is refused, and the admin role has no `set-email` right, until an address-change feature exists.
- [x] The provider must give each person a `sub` that is never reused. The screen and the docs say so.
- [x] 2FA required for the owner and admins: yes, as its own row in the Security pack, not part of SSO.

From 30 November 2026:

- [x] SSO work starts when the identity change is on `develop`. It ships in 0.5.0 if it is ready and reviewed in time, and otherwise in a 0.5.x. 0.5.0 does not wait for it.

From 1 December 2026, on Tobias's answers in issue #16:

- [x] Removing a provider clears the mark of every account on its domain, before the delete. After a re-add, an admin marks the accounts again. An account that SSO creates is not marked.
- [x] One provider per domain, one domain per provider, matched exactly with no subdomains. A domain change on a provider is refused: remove it and add it again.
- [x] The provider rules live in one `hooks.before` on the plugin's register, update and delete routes, which checks for the owner itself. (Replaced on 2 December: the rules live in Eigen's owner routes.)
- [x] Member domains are a stored list that only grows, `memberDomains` in `config.json` next to `mailDomain`. The DNS check adds a domain, not the add of the provider. The guests to confirm move to that step. (On 2 December it became an object keyed by domain.)
- [x] The SSO page is one item in the Admin sidebar, right after Guest access.
- [x] A provider on a private network: `EIGEN_SSO_PRIVATE_ORIGINS` lists its origins, and `auth.ts` adds them to better-auth's `trustedOrigins`, not to CORS. The plugin's own address check leaves no other way. Entries are exact origins, checked at start. The owner route uses the same list.

From 2 December 2026, on Tobias's change of design in issue #16:

- [x] The plugin's routes under `/auth/sso/` are closed over HTTP by an allowlist in `routes/auth.ts`, all but the callback. Eigen's owner routes call the plugin through `auth.api` and hold every provider rule. `providersLimit` stays as a second lock.
- [x] The owner routes' server side moves into the phases before the Admin page, as its own pull request.
- [x] Two more owner routes for the DNS step: show the TXT record and check it. One more for changing the client secret, with the Admin page.
- [x] The DNS check: read the guests again, verify, add the member domain, then delete the guests. The guards refuse a link to a guest. (On 6 December the check stopped reading the guests first: it deletes every guest on the domain at that moment.)
- [x] The guard reads both role fields, each as a comma list. (On 6 December the org role became the one role field, and the guard allows exactly `member`.) A promotion deletes the SSO logins and ends the sessions. The invitation routes are closed in `disabledPaths`.
- [x] Removing a provider: mark it unproven, clear the marks, end the sessions of the accounts that had a login from it, then delete it.
- [x] A password an admin set on an account that later signs in with SSO is accepted, because an admin can already reset any member's password.
- [x] Scopes `openid email profile` only, and `account.encryptOAuthTokens` on. (Replaced later that day: Eigen stores no provider token.)

From 2 December 2026, on Tobias's three questions in issue #16:

- [x] Eigen stores none of the provider's tokens. The `account` hooks clear them, because the scopes cannot bind a sign-in. The scopes at register stay as the default. `encryptOAuthTokens` stays off.
- [x] The provider table has `UNIQUE` on `domain`. A clash answers 409. (On 6 December only the route's own check answers 409; two adds at once leave one provider, and the second gets the plugin's or the database's error.)
- [x] `memberDomains` is an object keyed by domain, `{ "acme.com": true }`, so two adds at once cannot lose one.

From 3 December 2026, in pull request #22:

- [x] An admin's password reset is a full clean-up, through one helper that a promotion shares: it ends the sessions, deletes the app passwords and the SSO logins, and clears the mark. A member who signs in with SSO is locked out of it until an admin marks the account again.

From 3 December 2026, on Tobias's three points in issue #16:

- [x] Eigen has exactly one owner. A `beforeUpdateMemberRole` refuses every new role whose list holds `owner`, also on the owner's own row. An admin may change member and admin roles. The role tests in `org.test.ts` are fixed in the same commit. (On 6 December the one role route took this over, and the plugin's role route closed.)
- [x] A provider gets no `organizationId`. The plugin's own access check then admits only the owner, a second lock. A hand-over of the owner role moves `sso_provider.userId` instead.
- [x] `domainVerification.tokenPrefix: 'eigen'`: the TXT record is `_eigen-<providerId>`, and a provider id has at most 56 characters.

From 4 December 2026, on Tobias's three questions in issue #16:

- [x] `PUT /settings/sso/providers/:providerId/client-secret`, owner only, sends the plugin the secret alone.
- [x] `PUT /settings/users/sso-mark` with `{ userIds }` only sets the mark, only on members on a proven provider's domain, with no list cap, for admins only. Taking SSO away is the password reset or deleting the account. Each member row carries its SSO state.
- [x] The add route takes the issuer and reads the discovery document with the plugin's `fetchDiscoveryDocument` and better-auth's `isTrustedOrigin`. No pinned connection, proxy rule or size limit, and no ROADMAP row for the plugin's unpinned sign-in fetches: the owner already chooses every address the plugin fetches. (This replaces the pin and the size limit §4.1 asked for.)
- [x] Making an account on a provider's domain without a password moves to phase 4. Phase 3 is two pull requests: the routes, then the page.

From 6 December 2026, reviewing pull request #30:

- [x] Each provider keeps its own callback, `/auth/sso/callback/<providerId>`: a shared one finds the provider in the state alone, which lets a rogue provider receive an honest provider's code. better-auth's `baseURL` is the public auth address, and the mount puts back the path the proxy strips.
- [x] The DNS proof stays. Only the owner adds a provider, but a stolen owner session could otherwise add a login system of its own for the organization's real domain and link every member at their next SSO sign-in; with the proof it also needs the organization's DNS.
- [x] Removing a provider stays a sequence of retryable steps through the plugin's own delete, not one transaction of Eigen's own deletes, so a later plugin version's clean-up still runs.
- [x] One Eigen route writes a member's role, both role fields and the password a promotion needs, before phase 4: phase 4 makes members without a password, whom a promotion must not leave with no way in.

From 6 December 2026, on the role design:

- [x] The org role is the one admin role, and every reader compares it exactly. better-auth's admin plugin is removed, so `/auth/admin/*` is not mounted, and `user.role` only marks a guest. One `createMember` makes every account, and `POST /settings/users` creates a member with a password and their role in one request. One route, `PUT /settings/user/:userId/role`, changes a role, asking for a password when the account has none or has an SSO login. The organization routes Eigen does not call are closed. Phase 4 builds on `POST /settings/users` and makes its password optional.

From 6 December 2026, by the owner:

- [x] The DNS check deletes every guest on the domain at that moment. The page shows the guests it will delete and the owner confirms them, but the check takes no list of ids and stops for no guest who arrived since.

## 12. Later

- SAML, with an Admin form and a SAML test login system.
- An SSO-only server: a server setting that the login page reads.
- SCIM, to delete a person when the provider removes them.
- Mapping provider groups to teams.
- A per-provider rule to require Eigen's 2FA on top of the provider's.
- Only the owner off SSO, with admins allowed on it (Tobias's note). The owner keeps a password, as the account that still works when the provider is down.
- A setup-wizard step for SSO, if new installs ask for it.
- Handing the owner role to someone else. It moves `sso_provider.userId` to the new owner before the old owner's account can be deleted, because that column cascades on delete.

## Words explained

- **SSO, OIDC:** signing in with your organization's account instead of an Eigen password. OIDC is the standard most login systems speak.
- **Provider:** the organization's login system, such as authentik or Keycloak.
- **Issuer:** the address that names a provider.
- **`sub`:** the fixed id a provider gives each person.
- **Member domain:** a domain whose addresses can only be members', never guests'.
- **Link:** attaching an SSO login to an account that already exists.
- **The mark, "may use SSO":** the account's `emailVerified` field, set by an admin. Only a marked account can be linked.
- **App password:** a password made for one mail, calendar or file app, beside the account's sign-in.
