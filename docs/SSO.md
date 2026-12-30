# Single sign-on

> **TLDR:** Single sign-on (SSO) lets a member sign in through their organization's own login system, such as authentik or Keycloak, instead of with an Eigen password. The owner adds the login system in Admin for one email domain, and proves with a DNS record that the domain is theirs. After someone's first sign-in Eigen finds their account by the fixed id the login system gives them, not by their address, because an address can pass to someone else. The same login system can also create members and lock out the people who leave, over a protocol called SCIM. The code is `apps/api/src/lib/auth/` (`sso.ts`, `sso-providers.ts` and the hooks in `auth.ts`), `apps/api/src/lib/user/scim.ts` for SCIM, and the login page in `packages/ui`.

Anna works at Acme. She clicks **Sign in with SSO** in Eigen, signs in on Acme's own login page and comes back to Eigen, signed in. In between, Acme's login system sent her browser back with a code, and Eigen's server traded that code for who she is: her name, her address and her `sub`, the fixed id the login system gives each person. This exchange is OpenID Connect, and better-auth's SSO plugin runs it. Eigen adds the rules around it: who may connect a login system, which member a `sub` belongs to, and who may never come in this way.

A login system Eigen knows is a **sign-in provider**, or provider for short: a row with its URLs, a client ID and secret, and exactly one email domain. The owner adds it, puts a record in the domain's DNS and lets Eigen check that record. After the check the provider is **proven**. Only a proven provider signs anyone in. Its domain is then a member domain, one whose addresses can only belong to members ([IDENTITY.md § Members and guests never share a domain](IDENTITY.md#members-and-guests-never-share-a-domain)).

When Anna comes back with her `sub`, Eigen looks for her **login**, a row that ties one `sub` at one provider to one member. If it is there, she is that member. If not, this is her first SSO sign-in, and only then does her address decide. When no account has the address, she gets a new one. When an account has it, Eigen links her to it only if an admin allowed that, with a flag on the account called **the mark**. Every later sign-in goes by the `sub`. So the address turns into an account once, at the border, as everywhere in Eigen ([IDENTITY.md](IDENTITY.md#an-address-turns-into-an-id-only-at-the-border)). The login system only says who is signing in: the name, the address and the role stay what the account in Eigen says.

A plain member, one who is neither the owner nor an admin, signs in one way or the other. The first SSO sign-in removes the Eigen password, so someone removed at the login system can't get in with an old one. The owner and admins always use a password and never SSO, so somebody can still sign in when the login system is down.

All of this lives in `users3.db`, the server's auth database: providers in `sso_provider`, with whether each is proven, logins in `account`, and the mark as `emailVerified` on `user`. Only the member domains are kept apart, in `memberDomains` in `config.json`.

The sections run in this order: whose account a login opens, how the owner connects a login system, what changes for a member, how SSO ends, the login page, and SCIM. Six things in them surprise people:

- Proving a domain deletes every guest on it ([§ The DNS check](#the-dns-check-deletes-every-guest-on-the-domain-last)).
- A member who already has an account can't use SSO until an admin allows it ([§ The mark](#an-existing-account-is-linked-only-once-an-admin-marked-it)).
- The first SSO sign-in deletes the member's Eigen password and 2FA ([§ No password](#a-member-who-signs-in-by-sso-has-no-password)).
- A member whose domain is not the mail domain has no mailbox ([§ No mailbox](#a-member-off-the-mail-domain-has-no-mailbox)).
- Signing out of Eigen leaves the person signed in at the login system ([§ Signing out](#signing-out-of-eigen-leaves-the-login-system-signed-in)).
- Without SCIM, removing someone at the login system does not end the session or the app passwords they already have ([§ SCIM](#a-login-system-deactivates-the-people-it-removes-over-scim)).

## An SSO login belongs to the provider and its `sub`, never to the address

Say Anna leaves, and a year later a new Anna gets anna@acme.com. She comes with a new `sub`, so the old Anna's login doesn't open for her. This is what a sign-in through a proven provider does:

| The `sub` | The address | What happens |
|---|---|---|
| known | any plain one on the provider's domain | signs in to the member the login belongs to |
| new | no account has it | makes a new member |
| new | a marked member has it | links the login to that member and signs in |
| new | an unmarked member has it | refused |
| new | a member has it who already has a login from this provider | refused, since it is another person |

So while the old Anna's account exists, the new Anna can't sign in, and an admin first deletes the old account. Where Eigen can't tell who someone is, it refuses. A sign-in never copies the login system's address or name over an existing account's.

Eigen can't check two things, so the login system must promise them. The help article tells the owner both:

- A `sub` is never given to a second person. A login system that uses the username or the address as `sub` lets the new Anna into the old Anna's account, and nothing in Eigen can tell.
- People can't change their own address there. At a first sign-in the address picks the account, so whoever can take a colleague's address can take their account.

## The guards check every SSO login before anything is written

better-auth asks `validateSsoLogin` (`apps/api/src/lib/auth/sso.ts`) about each SSO login before it writes the account, the link or the session. It refuses:

- a provider that is not proven
- an address off the provider's own domain; `sub.acme.com` is not `acme.com`
- an address that is not a plain one ([§ An SSO address is a plain one](#an-sso-address-is-a-plain-one))
- a deactivated account
- a guest's account
- the owner and admins, which is anyone whose org role is set and is not exactly `member` ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#the-owner-and-admins-sign-in-with-a-password))
- a second login from the same provider for one account

A database hook on the login would be too late. better-auth writes a new user before their login, and Eigen's adapter can't roll back, so a refusal there would leave a member without a login, who still joins the default team.

## An SSO address is a plain one

Many mail servers read `jan+x@acme.com`, `"jan"@acme.com` or `jan%evil.com@acme.com` as some other mailbox, so such an address could pass for a colleague's. The part before the `@` may therefore hold only letters, digits, hyphens, underscores and single dots between them. `isSsoAddress` (`packages/lib/src/validation/email.ts`) holds the rule for every address SSO takes, the ones an admin types included.

The guards read the address as the login system sent it, not as better-auth passes it on. better-auth lower-cases it first, and that can turn a foreign letter into a plain one: a Kelvin sign becomes a `k`.

Someone with an address such as `jan+x@acme.com` can't use SSO. An admin can give them an account with a password, unless the domain is also the mail domain, where every address must be a plain one. better-auth's password sign-in has a rule of its own (`isPasswordAddress`, beside `isSsoAddress`), and an address that passes neither, such as `jürgen@acme.com`, could never sign in. So Create user and `createMember` refuse it.

## A first sign-in makes a plain member

Someone with a new `sub` and a free address becomes a member at once, with no admin step. So everyone the login system lets into Eigen can become a member, and the owner limits that there. The new account passes the same hook as every other member's (`user.create.before` in `auth.ts`) and joins the default team ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#every-new-user-joins-the-default-team)). When the login system sends no name, the member is named after the part before the `@`.

When the provider's domain is also the mail domain, a team's address and a reserved name such as `info` or `postmaster` are refused. Accepted: a person whose real address is `info@` or `test@` can't sign in there. A login system rarely holds one. Reopen if a server's users meet it.

## An existing account is linked only once an admin marked it

A team that started with passwords moves to SSO by linking: at the first SSO sign-in, the login is tied to the account that has the address. That hands an existing account, with its mail and files, to whoever the login system says has its address, so an admin says yes first. better-auth links only an account with `emailVerified` set, and Eigen uses that flag as the mark. An account that a sign-in makes starts without it, whatever the login system says about the address. The plugin's `trustEmailVerified` stays off for the same reason: with it on, the login system would set the mark. A forgotten mark means "cannot sign in".

An admin sets it with **Allow SSO** on a member or **Allow SSO for everyone** on the Users page. `allowSso` (`apps/api/src/lib/user/member.ts`) marks only a member `canUseSso` accepts: a plain member with a plain address on a proven domain. So a mark is never older than the provider's proof, which removing a provider relies on. Admins can't read the providers, so the server works out each member's SSO state and sends it with the user list ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#settings-are-the-owners-the-pages-admins-need-are-theirs-too)). An account that SSO made has no mark and needs none, because its `sub` is known.

An admin can also make an account before someone's first sign-in, for instance to share files with them. With **Signs in with SSO only** on, the account has no password and starts marked. Whoever first signs in with that address gets it. An account made with a password starts unmarked, also on a provider's domain.

A guest's account has `emailVerified` set too, since a guest signs in with a code sent to the address. SSO stays away from guests because the guards refuse them, and because no guest is left on a proven domain.

Accepted: a provider that stops being proven while an admin makes such an account leaves an account with no password and no mark. Nobody gets in, and an admin deletes it. Reopen if admins meet it.

## The owner adds a provider from its settings page

The owner's Single sign-on page asks for a domain, the issuer (the login system's own URL), a client ID and a client secret. `addSsoProvider` (`apps/api/src/lib/auth/sso-providers.ts`) reads the login system's OpenID settings page once and stores the URLs on it, so no sign-in reads that page again. It refuses:

- a URL without https. Anyone on the way could answer for the login system and sign in as anyone on its domain.
- a login system on a private network, so a provider can't make the server read addresses inside its own network.
- an issuer that is a template, such as Microsoft's `common` page, which signs in people of every tenant.

The first two are allowed for an origin listed in `EIGEN_SSO_PRIVATE_ORIGINS`, for a login system on a home or office network ([SELF-HOSTING.md](SELF-HOSTING.md)). The private-network rule holds for every URL the server fetches, at each sign-in too.

Accepted: the add looks only at the names in the URLs on the settings page. A sign-in looks up the IP address behind each name first, so a public name that leads to a private network passes the add and fails at the first sign-in. That lookup isn't tied to the connection that follows, because the provider's DNS is trusted as the provider is. Reopen if a login system's DNS can't be trusted.

The provider's id is a hash of the domain. It fits in one DNS label, and a provider removed and added again keeps its redirect address, the URL at Eigen where the login system sends people back. Each provider has a redirect address of its own, and the owner registers it at the login system ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#the-sso-page-shows-what-the-server-returns)).

Only the client secret can change in place. Logins and marks belong to the provider, so for another issuer or domain the owner removes the provider and adds it again.

## Only Eigen's owner routes change a provider

The plugin brings its own routes to add and change providers, and they take almost anything. So a guard in `apps/api/src/routes/auth.ts` closes everything under `/auth/sso/` but `GET /auth/sso/callback/<providerId>`. It lists what is open, not what is closed, so a route in a later plugin version starts closed. The plugin's shared callback is closed too: it knows the provider only from the sign-in's state, and a bad provider could use that to receive another one's code.

The owner's routes (`apps/api/src/routes/sso-providers.ts`) hold the rules and call the plugin from inside the server. Behind them sit two more locks in the plugin: only the owner may register a provider (`providersLimit`), and only the person who registered one may change it. The second holds because a provider gets no `organizationId`: with one, the plugin would let every admin change it.

Nothing in Eigen reads the tokens a login system hands out, so they are blanked on every save (`NO_PROVIDER_TOKENS`) and no backup holds one.

## A provider's domain becomes a member domain at its DNS check

The owner proves the domain with a TXT record, `_eigen-<providerId>` on that domain. A member domain has large effects: its guests go, and everyone the login system names on it can become a member. So the check, not the add, writes the domain into `memberDomains`, and a typo or a domain the organization doesn't own never gets there. The proof also stops a stolen owner session from connecting a login system of its own for Acme's domain and coming in as every marked member.

The domain stays there after the provider is removed and after its last member is gone. If it became a guest domain again, an old address stored in a share could match a new guest.

A domain has one provider and a provider one domain, held by a `UNIQUE` column when two adds race.

## The DNS check deletes every guest on the domain, last

A guest never has an address on a member domain, so the check removes them. Someone who was a guest signs in by SSO as a new member, and what they need is shared with them again. The page names the guests and the owner confirms first. The check reads the list again itself, because someone may have signed in as a guest while the owner was reading.

`checkSsoDnsRecord` works in a fixed order: check the record, mark the provider proven, add the member domain, delete the guests, each with the share registry's rows for their address ([GUEST-ACCESS.md](GUEST-ACCESS.md)). The shares themselves and the guests' old messages keep the plain address and belong to nobody. A record that isn't visible yet stops it at the first step, and no guest loses anything.

Eigen reads the record itself, with a fresh resolver. The plugin's own check goes through a lookup in Bun that remembers a miss, so an owner who checked too early would keep hearing "not there yet" after the record appeared.

Accepted: a check that fails after the first steps leaves a proven provider with guests, or without its member domain. Nobody gets in that shouldn't: the guards refuse the guests, and a domain that is not a member domain gets no new accounts. The owner removes the provider and adds it again. Reopen if it shows up outside a forced test.

## A member who signs in by SSO has no password

An old password would be a second way in that the login system knows nothing about. It skips the login system's rules, and it still works for someone removed there. So when an account that still has a password signs in by SSO, `removePassword` (`apps/api/src/lib/auth/sso.ts`) deletes the password, the Eigen 2FA that belongs to it and the member's other sessions, in one transaction. The removal runs before the new session exists. If it fails, nobody is signed in, the password still works, and the next SSO sign-in tries again. An SSO sign-in to an account without a password ends no other session.

App passwords stay, because a mail app has no other way to sign in. The owner and admins are skipped, because a password is their only way in. The security log gets a `password-removed` line ([SECURITY-LOG.md](SECURITY-LOG.md)).

The server does the same at every start, before it listens, for every member with a login from a proven provider. A restored backup, or an update from a version that kept both, can bring such a password in ([BACKUP.md](BACKUP.md#sessions-come-back-as-the-archive-had-them)). Deactivated members are included, or Reactivate would bring the password back. A failure stops the start, so no password stays behind unnoticed.

Accepted: the start can't see that a login stopped working, for instance because the organization left the login system but the owner kept the provider. Such a member loses the password they still used, and an admin's password reset lets them in again. Reopen if members are locked out this way.

Accepted: a password sign-in that is already past its password check when the removal runs keeps its session. The window is a fraction of a second, and Admin's **Sign out everywhere** ends it. Reopen if it shows up outside a forced test.

Accepted: restoring one deleted member from an old backup brings their password back, because the restore leaves the SSO login out. It works only once an admin reactivates them, and their next SSO sign-in, once an admin allows it, removes it. Reopen if a restore keeps the SSO login.

## Without a password, an app password needs a recent sign-in

A mail, calendar or file app signs in with an app password, which never expires. A member with a password can make one at any time. A member without one can do so only within a day of signing in (`APP_PASSWORD_FRESH_MS` in `auth.ts`), so an old session left open somewhere can't be turned into lasting access. After that day Space asks them to click **Confirm with SSO**, which sends `prompt=login` so the login system asks them to sign in again.

better-auth has a setting for this, `session.freshAge`, but it is 0 because the Signed-in browsers page must work from a session of any age ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#space-lists-the-signed-in-browsers-on-better-auths-routes)).

Accepted: `prompt=login` is sent by the page, so the server can't prove it was asked. Someone at an unlocked browser that is signed in to both systems can get around it. Reopen if the plugin can check the ID token's `auth_time`.

Accepted: a confirm whose sign-in state got lost ends on Space's home page without a reason. Reopen if members report a confirm that seems to go nowhere.

## A member off the mail domain has no mailbox

The server keeps a mailbox only for an address on its own mail domain. A member on a provider's domain that is not the mail domain has their mail with the organization's own mail service, so they get everything in Eigen but a mailbox. The server refuses their mail routes and their IMAP and SMTP sign-in (`requireMailbox` in `apps/api/src/lib/auth/access.ts`, [IMAP.md](IMAP.md#dovecot-asks-the-api-whether-a-password-is-right)), and an admin among them gets no copy of mail to `postmaster`. The browser hides what needs a mailbox (`useHasMailbox`).

A team can have a mailbox while a member of it has none. That member does see Mail, with the team's mailbox alone (`useHasMailAccount`, [MAIL.md](MAIL.md#a-mailbox-opens-for-its-owner-and-for-its-teams-members)).

## A password reset or a promotion ends SSO

Admin has no "disallow SSO". An admin resets the password instead: `revokeSignIns` (`apps/api/src/lib/auth/sso.ts`) ends the sessions, app passwords and trusted browsers, clears the mark and deletes the logins. The next SSO sign-in then finds no login and no mark, and is refused ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#an-admin-password-reset-revokes-every-way-in)).

Making someone an admin runs the same reset when they have an SSO login or no password, because an admin signs in with a password alone (`setMemberRole` in `apps/api/src/lib/user/member.ts`). Every promotion clears the mark, so a later demotion doesn't bring it back.

Accepted: an SSO sign-in that is halfway when the reset, the promotion or the removal of its provider runs can keep its session or its login, or take the new password away again. Someone promoted at that moment can end up an admin with one SSO session. A second reset ends what is left. Closing the gap needs a second check at every write. Reopen if it shows up outside a forced test.

## Removing a provider clears every mark on its domain

After a removal every `sub` is unknown, so once the provider is added again, the address decides once more. If the old Anna's address went to someone new in the meantime, a mark left on the old account would hand it over. So the removal clears the mark of every account on the domain, and an admin allows people again.

`removeSsoProvider` marks the provider unproven, clears the marks, signs out the people with a login from it, deletes the DNS token, and lets the plugin delete the provider with its logins. An unproven provider signs nobody in, so no sign-in lands between the steps. The provider goes last, so after a failure halfway the owner can simply remove it again. This is no transaction of Eigen's own deletes, so any clean-up a later plugin version adds to its delete runs too. Members keep their accounts and app passwords, and those without a password need a reset before they can sign in to the web again.

## A member signs in with SSO from any login page but Admin's

Once a provider is proven, every login page shows **Sign in with SSO** below the password form. Admin's page doesn't, because only admins use it. With one provider the button goes straight there. With several it asks for the **Work email**, whose domain picks the provider (`useSsoSignIn` in `packages/lib/src/core/auth/hooks/use-sign-in.ts`).

An SSO sign-in never asks for Eigen's 2FA. That belongs to the Eigen password, and a second factor is the login system's job. For an account without a password Space hides **Change password** and **Two-factor authentication**, because both start by asking for the current one.

## An SSO sign-in returns only to a page of this server

Anyone can start a sign-in and name the page to return to. Without a check, Eigen could send someone who just signed in to a stranger's site. So a check in `auth.ts` (`ssoReturn`) accepts only a URL on this server's own origins, in exactly the form a browser writes it. The URL is stored with the sign-in's state before anyone is signed in, so its length is limited too, with room for a login page that itself carries a long link to go back to.

## A refused sign-in comes back as a fixed sentence

A refused sign-in returns to the page it started from with a code in the URL, and the page shows a fixed sentence for it (`ssoErrorMessage`). It never shows the text beside the code, since anyone can write a link with any text in it. A sign-in whose state got lost has no page to return to and lands on Space's login page. What the security log keeps of a callback is in [SECURITY-LOG.md](SECURITY-LOG.md#an-sso-callback-is-written-once-its-state-was-accepted).

Accepted: an unexpected error, such as a network failure while the server asks the login system who someone is, shows better-auth's plain error page. Two first sign-ins for one address at the same moment can do the same, and so can a password removal that fails. Nobody is signed in, and a second try works. Reopen if people report the page.

## Signing out of Eigen leaves the login system signed in

On a shared computer, the next click on **Sign in with SSO** comes in as the last person, without a prompt. Accepted: signing out of Eigen ends only Eigen's session, and the help article tells people to sign out at the login system too. Reopen when someone wants Eigen to sign them out there (RP-initiated logout).

## A login system deactivates the people it removes, over SCIM

SSO tells Eigen who is signing in, and nothing about who left. Someone removed at the login system keeps their Eigen session, which renews while it is used, and their app passwords, which never expire, until an admin deactivates them ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#deactivate-closes-every-way-in-and-keeps-everything)).

SCIM closes that gap. It is the protocol a login system uses to tell an app that someone joined, changed or left. When Acme disables Anna in authentik, authentik tells Eigen within seconds, and Eigen deactivates her as Admin's **Deactivate** would. Someone who is only taken out of the Eigen application waits for authentik's next full sync, up to four hours. Entra ID syncs about every 40 minutes.

Eigen answers SCIM at `/scim/v2`, `/eigen/scim/v2` through Caddy (`apps/api/src/routes/scim.ts`, with the rules in `apps/api/src/lib/user/scim.ts`). The login system sends the key the operator set in `EIGEN_SCIM_TOKEN`, as a bearer token. Without a key set, the routes answer 404 like any unknown path.

SCIM can do two things in Eigen: make a member, and deactivate one. It never reactivates, renames or deletes anyone, and never changes an address.

| Request | What Eigen does |
|---|---|
| `POST /Users`, a member signed in by SSO with this id, or has the address | answers with that member's Eigen id, which the login system remembers. The mark stays as an admin left it |
| `POST /Users`, no member has either | makes a member without a password, marked for SSO |
| `PUT /Users/:id`, `PATCH /Users/:id` | deactivates on `active: false` and writes nothing else. A PUT can be a 404 when the person has, or will get, another account ([§ By id](#scim-finds-a-person-by-their-sub-and-else-by-address)) |
| `DELETE /Users/:id` | deactivates |
| `GET /Users`, `GET /Groups` | an empty list |
| any other request on `/Groups` | 501 |

A POST with `active: false` deactivates the member it finds. If it finds nobody, Eigen makes nothing and answers 400.

A DELETE keeps the account, because one wrong click at the login system would otherwise lose someone's mail and files. Bringing someone back is an admin's click, also after such a mistake.

The lists are empty, so the key can't be used to read who is on the server. authentik asks for them only to find people it has no id for yet, and a POST gives it that too. The group list must answer all the same, or authentik retries its whole sync.

Pocket ID asks for the list of people at every sync, and sends a DELETE only for someone in it whom it doesn't know. So someone deleted there, or taken out of the client's groups, stays active here. Someone disabled there while still in the groups is deactivated, because Pocket ID POSTs people Eigen doesn't list, a disabled one with `active: false`. It leaves out those who must still verify their address. The help article therefore says to disable first, check in Admin and then delete. This is read in Pocket ID's code (3.5.0), not run.

Accepted: a leaver who is only deleted at Pocket ID keeps their account until an admin deactivates it. A list of ids would end that for people who signed in by SSO, but each id leads to a name and an address through `GET /Users/:id`. It would also let a routine change deactivate everyone who signs in by SSO at once, such as a move to a new login system or a changed setting there, and only an admin could bring them back, one by one. Reopen if Pocket ID remembers whom it sent and sends the DELETE itself, or if leavers stay active this way.

Accepted: one key covers every proven domain. With two login systems, the one that holds the key can deactivate the other's members. Reopen with a key per provider when a server has two.

Accepted: the API's limit of 1000 requests a minute per IP address holds for SCIM too, so in a first sync of more than about a thousand people the rest wait for the next one. Reopen if a team that size asks.

## SCIM reaches only the members SSO takes

SCIM may touch a plain member with a plain address on a proven domain (`canUseSso`), and nobody else. The status it answers for the others matters, because authentik acts on it:

| Who | Answer | Why |
|---|---|---|
| a request by id for the owner, an admin, a guest or nobody | 404 | authentik takes them as gone and forgets them |
| a request by id for a member SSO doesn't take, for instance because the domain is no longer proven | 403 | authentik keeps them and tries again, so it still knows them once the domain is proven again |
| a POST for an address off the proven domains, or, when no login has the `externalId`, for the owner's, an admin's, a guest's, a team's or a reserved one | 403 | Eigen makes nothing |

A 403 refuses a disable too, so while a domain is not proven an admin deactivates its leavers by hand. A better answer is planned ([ROADMAP.md](ROADMAP.md#p1-high-value-per-effort-start-next), "A domain that is no longer proven").

Accepted: a DELETE that fails during a full sync, refused or because Eigen was down, is not sent again, since authentik has forgotten the person by then. They stay active until an admin deactivates them. Reopen if a leaver stays active this way.

## `active: false` wins over everything else in a request

The one thing SCIM must not miss is a disable. authentik sends the whole person in each PUT, and someone who leaves often loses their address first. Refusing that PUT for its address would refuse the disable with it. Eigen deactivates first and looks at the rest after.

A value it can't read is an error, never a guess: `active` must be a JSON boolean, and anything else is a 400 that shows up in the login system's log. A POST or PUT without `active` counts as active. In a PATCH the words "True" and "False" count too, because Entra ID sends them. One operation Eigen can't read refuses the whole PATCH.

The answer to a POST or PUT repeats the body as it came, with Eigen's `id` added. authentik compares each person with the last answer it got and sends only a difference. If the answer dropped a field Eigen doesn't use, authentik would send that person again at every full sync. And if it said `active: false` for someone who is deactivated here but active there, a later disable would look like no change, and authentik would never send it. RFC 7644 wants the server's own state in that answer. In Eigen only a GET or a PATCH gives that.

Accepted: PATCH is built from Microsoft's and Okta's documentation, and has not run against either. Both also look a person up first and may expect a 409 for one who already has an account, so SCIM may never get hold of that person. The help article tells the operator to try both cases before relying on it. Reopen once somebody can test with a real Entra ID or Okta.

## SCIM finds a person by their `sub`, and else by address

SCIM knows someone by the `id` Eigen answered to its POST, so that POST must pick the account their SSO sign-in opens. Many login systems send the same fixed id twice: as `sub` at a sign-in and as `externalId` over SCIM. Pocket ID does so, and authentik unless it is set up otherwise. So Eigen first looks for a login with that id (`ssoAccountsOf` in `apps/api/src/lib/auth/sso.ts`), and finds the person after a change of address too, as long as SSO takes the new one. The address decides only when no login has that id.

SCIM reads the logins and never writes one. A login written ahead of the first sign-in would let the holder of the SCIM key choose who opens an account. It would also shut people out: where the two ids differ, as with Entra ID, the first sign-in would come with another `sub` than the account has, which Eigen refuses as another person.

One login system can serve two domains, and is then two providers here. Someone who moves from one domain to the other gets a second account at their next sign-in, because the first provider refuses their new address. Where both providers get one `sub` for them, a POST links the account on the domain they are on now, and when SCIM deactivates one of the accounts, it deactivates the other too (`otherSsoAccountsOf`). Admin's **Deactivate** ends only the account the admin picked.

Two login systems can give one `sub` to two people, so a login counts only when both providers' issuers have the same origin. The whole issuer can't be compared, because authentik gives each application its own.

Accepted: two directories on one origin that give two people the same `sub`, such as two Keycloak realms that use the username, count as one, so removing one person deactivates both. Reopen if a server has that.

Accepted: someone moved between two SCIM connections that share the key, such as one for each domain, is removed by the first, which deactivates the account on the second too. Eigen can't tell a move from a departure, and a leaver who stays active is worse than an admin's click on Reactivate. The help article says to make one connection. Reopen if a team needs two.

A person nobody saw sign in has only an address, and it can change before that first sign-in. SSO would then make a second account at the new address, while SCIM still points at the first. So a PUT with a new address for an account nobody ever signed in to is a 404. authentik takes the person as gone and POSTs them again at the new address, and gets the id of the account they will use. Eigen answers that 404 only when the POST would lead to another account, or authentik would forget the person for nothing. After the first SSO sign-in a new address on the same domain changes nothing, because the `sub` still opens the same account.

A link made by address can be a colleague's account, when two people shared an address for a while at the login system. Once the person signs in to an account of their own, their `externalId` says so. An inactive PUT to the colleague's account, which has a login with another id, then deactivates the person's own account and not the colleague's, and a PUT whose POST would succeed is a 404, so the link moves. When the linked account has no such login, it can as well be the person's own older account with a password. An inactive PUT then deactivates both, because a leaver who stays active is worse than a click on Reactivate.

Accepted: the account at the old address stays behind, active and marked, until an admin deletes it. Someone the login system later gives that address gets it, with whatever was shared to it. Eigen doesn't deactivate it, because that would lock that person out. Reopen if someone gets an account that way with things in it that weren't theirs.

One case is open: a domain that is no longer proven, whose logins went with its provider ([roadmap](ROADMAP.md#p1-high-value-per-effort-start-next)). A 404 there would make the login system forget the old account, whose app passwords still work.

Accepted: a few rarer cases also reach the wrong account. Reopen if a team reports one, or once somebody can test with a real Entra ID or Okta.

- Two people at the login system with one address share one Eigen account, also when an address passes from one to the other. Removing either deactivates it. That lasts until the second one has signed in to an account of their own and a PUT with an address SSO takes moves the link. A DELETE or a PATCH names nobody, so before that it deactivates the colleague.
- Someone whose id at the login system changed looks the same as a colleague, so an inactive PUT ends only the account with the new id.
- Where `externalId` is not the `sub`, as with Entra ID, everyone is found by address. An address that changed between their first sign-in and SCIM's first POST makes a second account, and only that one is deactivated.
- Someone who has a second account at their new address, such as one with a password, is known by the one their SSO sign-in opens, and the other stays active.
- An account someone may already use keeps its id at the login system when the address changes: one with a password, or one whose login went with its provider or a password reset. It holds their files and may still have a way in. Their next SSO sign-in makes a second account. A PUT deactivates both, a DELETE only the first.
- A new address in a PATCH, which is how Entra ID sends it, is ignored, because the 404 is proven for authentik alone.
- A sign-in, or a removal at the login system, that crosses the address change by a moment can leave one of the two accounts active.

Accepted: an account an admin deletes in Eigen comes back empty the next time the login system sends that person. The help article says to take the person out of the application first. Reopen if a team deletes accounts it still provisions.

## A scratch install with authentik tests the whole sign-in and SCIM

The API tests in `apps/api/src/test/auth/` stub DNS and the login system. `docker/test-sso.sh` runs the real thing: an install behind Caddy, authentik beside it, and a DNS server that gets the TXT record halfway. It proves the redirect addresses, the DNS check and a refused sign-in. For SCIM it proves what only authentik can: that a second full sync writes nothing, that a disable soon after a Reactivate still comes through, and that authentik answers the 404 on a new address with a POST. What it runs, step by step, is in [TESTING-DOCKER.md](TESTING-DOCKER.md).

## What we could add next

What SSO could gain is in these rows and not in the roadmap (owner, 8 Dec 2026). Each ships on its own. The roadmap keeps two: a leaver on a domain that is no longer proven, and a login system without a domain with Connect, which is planned right after 0.6.0 (owner, 29 Dec 2026).

| Item | Size | What it is |
|---|---|---|
| **Sign in with a Microsoft or Google account** | S | For an organization that lives on one Google Workspace or Microsoft 365 domain, better-auth's `socialProviders` with a check on the `hd` or tenant claim needs no provider and no Admin page. It is also the only way to ask for mail access, so [mail at an existing provider](proposals/PROPOSAL_EXTERNAL_MAIL_PROVIDER.md) needs it first. |
| **A login system without a domain, and Connect** | S and M | Everyone the login system lets in becomes a member, whatever their address ([#81](https://github.com/eigen-is/eigen/issues/81)), and someone with an account connects it with their password once, which ends the DNS record and "Allow SSO". The design and its questions are in [the proposal](proposals/PROPOSAL_SIGN_IN.md). |
| **An account made from the username** | M | For people whose address at the login system is, say, at Gmail ([#81](https://github.com/eigen-is/eigen/issues/81)). A setting per provider makes `anna` into `anna@` the proven domain. Members stay on a member domain, so the guest rule, the DNS check and the `sub` hold. The plugin can read the address from another claim but can't add a domain to it, so linking and SCIM need a design. People must then not change their own username there. |
| **SAML** | M | The plugin speaks it, Eigen adds only OpenID Connect providers. Needs a form in Admin and a SAML login system in the tests. Every login system asked for so far speaks OpenID Connect. |
| **A server without password sign-in** | S | A setting that hides the password form ([#81](https://github.com/eigen-is/eigen/issues/81)). The owner and admins still need theirs. |
| **The login system's groups become teams** | M | Until a server asks, admins add people to teams by hand and SCIM refuses groups. Owner (21 Dec 2026): in its own issue. |
| **Admins may use SSO, only the owner keeps a password** | S | Suggested in issue #16. The owner's account stays the one that works when the login system is down. |

## See also

- [IDENTITY.md](IDENTITY.md): member ids, references and member domains.
- [ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md): why the owner and admins sign in with a password, and promotion.
- [SERVER-SETTINGS.md](SERVER-SETTINGS.md): the owner's Single sign-on page, the mark in Admin, the password reset and Deactivate.
- [GUEST-ACCESS.md](GUEST-ACCESS.md): guests, whom a proven domain removes.
- [SELF-HOSTING.md](SELF-HOSTING.md): `EIGEN_SSO_PRIVATE_ORIGINS`, `EIGEN_SCIM_TOKEN` and the redirect address after a domain change.
- The help center's [Set up single sign-on](../apps/index/src/data/support/admin/single-sign-on.md), [Sign in with SSO](../apps/index/src/data/support/account/sign-in-with-sso.md) and [Add and remove people from your login system](../apps/index/src/data/support/self-hosting/add-and-remove-people-with-scim.md).
