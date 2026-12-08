# Identity

> **TLDR:** Eigen names a person by a permanent id, never by their email address. A member is their account id. The address is only a property of the account, because addresses get reused and ids never do. A guest, an outside person, is their address. Members and guests never share a domain, so a stored address always means a guest. The code is `packages/lib/src/types/owner.ts` and `apps/api/src/lib/user/`.

Picture Anna, who leaves Acme. Her account is deleted, and a year later a new colleague gets anna@acme.com. With people named by address, the new Anna inherits everything shared with the old one: her files, her whispers in team chats, her open assignments, even her face on old messages. So Eigen names a member by their account id, 32 random letters and digits that are never given to anyone else. The new Anna gets a new id and inherits nothing. This is how Bluesky works, where a DID is the person and a handle the name that can change.

The same id names the member's Home, the folder that holds their data. It is also the owner in every route, and the key of their sessions and teams. So a member has one id for everything, with no prefix.

Eigen stores a person as one short string, a reference. It is a member's id, `team_` and an id for a team, or an address for a guest. Shares, chat authors, comments, assignments, mentions, history rows and notifications all hold references. None of them holds a name, a photo or a member's address. The screen looks those up by reference every time it shows a person. The accounts themselves live in `users3.db`, the server's auth database ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md)).

A guest is different. A guest signs in with a code sent to their address, and the server deletes a guest's account after a long absence ([GUEST-ACCESS.md](GUEST-ACCESS.md)). What stays is the address, so for Eigen the address is the guest.

A member signs in with a password, or through their company's own login system, such as authentik or Keycloak. That is single sign-on (SSO), over OpenID Connect. The owner adds each login system as a sign-in provider for one email domain. Most SSO rules answer one question, which member id a login belongs to; beyond it, only the login page, the app-password check and Space's security pages ask how someone signs in. Eigen's SSO rules sit in `apps/api/src/lib/auth/sso.ts`, `sso-providers.ts` and the hooks in `auth.ts`, around better-auth's SSO plugin.

Two more words come back in every section. A member domain is a domain whose addresses can only belong to members: the server's mail domain, and each domain a sign-in provider proved, kept in `memberDomains` in the server config. The border is a place where an address comes in from outside: typed by hand, or written by a phone or a mail. Only there does an address turn into an id.

Four things surprise people:

- You cannot share with a colleague before their account exists ([§ Nothing waits for an account](#nothing-waits-for-an-account)).
- A hired guest is a new member, never the old guest ([§ Members and guests never share a domain](#members-and-guests-never-share-a-domain)).
- Chat and comment data from before 0.5.0 still holds addresses, and reads like a guest's ([§ Data from before 0.5.0 keeps its addresses](#data-from-before-050-keeps-its-addresses)).
- Proving a domain for SSO deletes every guest on it ([§ The DNS check deletes every guest on the domain, last](#the-dns-check-deletes-every-guest-on-the-domain-last)).

## A reference says who is meant, and nothing else

A reference has four forms:

| Kind | Form | Example |
|---|---|---|
| person | 32 letters and digits | `7OEwianTfhULu6iG8wQz4G2dO5G2w0B4` |
| team | `team_` and 32 letters and digits | `team_Qk3…` |
| org | `org_` and 32 letters and digits, only as the owner of a Home | `org_9fB…` |
| email | a valid address, in lower case | `jan@other.org` |

One parser, `parseReference`, reads all four, on the server and in the browser alike. The server and the browser must never disagree about who a string names.

A reference holds no name. So a new name or photo changes nothing stored. Each place decides which forms it accepts:

| Place | person | team | email |
|---|---|---|---|
| Drive share | yes | yes | yes |
| Calendar share | yes | yes | no, a guest has no calendar |
| Chat author, whisper target, comment author, card creator, assignee | yes | no | yes |
| The actor of a history row or a notification | yes | no | yes |
| Mention | yes | no | yes |
| Calendar attendee and organizer | yes, as a stamp on the line | no | the line's address itself |
| Owner of a Home | yes | yes | never |

The domain docs explain each rule ([ACL.md](ACL.md), [CALENDAR.md](CALENDAR.md), [CHAT.md](CHAT.md), [COMMENTS.md](COMMENTS.md)).

**A guest's account id is never stored.** While a guest's account exists, it has an id that looks like a member's. But the account goes away, and the address stays. So everything a guest writes is stored under their address. The format cannot tell a guest's id from a member's, so the server refuses a guest's id wherever a reference comes in.

## Members and guests never share a domain

`isMemberDomainAddress` answers one question: can this address only belong to a member? Every identity check asks it. The server holds two rules with it:

- A member's address is always on a member domain. Setup, the Admin app and the waitlist build `name@maildomain`, and in the Admin app an admin may also create an account on a proven provider's domain, with a password for any role, or without one for a plain member ([§ An existing account is linked only once an admin marked it](#an-existing-account-is-linked-only-once-an-admin-marked-it)). An SSO sign-in brings an address on the provider's own domain, and the server refuses any other address for a new account.
- A guest's address is never on a member domain. The server sends no guest sign-in code to one.

Together they mean a stored address is always a guest. A stored address never has to turn into an id later. So people who join or leave cause no rewrite.

It also means a guest never becomes a member. Say Jan, a freelancer at jan@other.org, gets hired. He becomes jan@acme.com, a new member with a new id, and people share with him again. A role check alone does not promise this. The guest's account is temporary, and the address in old shares outlives it.

Mail asks its own questions, because it is about delivery, not about who someone is. Which addresses this server delivers to, and whether it keeps the mailbox, are separate functions in the same file as `isMemberDomainAddress`. An SSO domain is a member domain, but the server has no mailboxes there. Mail asks `isMemberDomainAddress` where a member's links differ, because they are bare: which copy of a sent mail each recipient gets, and whether a link in a sent mail or a system email carries `?email=` for a guest ([MAIL.md](MAIL.md)).

**An account whose address the server does not host has no Mail.** Such as a member on a proven provider's domain that is not the mail domain: they get no Mail app and no IMAP or SMTP login, since the server keeps no mailbox for the address. CalDAV, CardDAV, WebDAV and the other apps work as for any member, because none of them needs a mailbox.

## An address cannot change

Once an account exists, its address is fixed. The server refuses any update that gives an account an address no account holds, and admins have no right to set one.

With ids, most of Eigen follows a changed address without trouble. Four things still break. Phones sign in to mail and calendar with the address. Stored calendar lines show the old address. A copied calendar line keeps its person only for the current holder of its address. And mail picks a member as the sender by the date of the account, not the date of the address. Changing an address is designed in [PROPOSAL_IDENTITY_NEXT.md](proposals/PROPOSAL_IDENTITY_NEXT.md#several-addresses-per-person).

## An address turns into an id only at the border

People think in addresses, so addresses still come in. A person types one in the share dialog. A phone writes one into a calendar event. A mail gives its recipients access to a file. At each of these places the server translates the address once:

1. An address on a member domain becomes the id of the member who holds it now. If no member holds it, the request is refused: "No account with this address yet. Ask an admin to create it, or share with a team."
2. A role address such as postmaster is refused with its own message, because no admin can create that account.
3. Any other address stays as it is. It is a guest.

Everywhere else the browser sends references. A person picker hands the browser a reference, and the browser sends that back. So the server never has to guess who an address meant.

Where Eigen cannot refuse, an own-domain address with no member gets nothing. A phone's attendee line with one gets no invitation copy and no access ([CALENDAR.md](CALENDAR.md#a-person-stamp-belongs-to-its-address-in-the-whole-event)). A mail to one gives no access. The composer shows it as "no account". So a member can learn whether an address has an account here, as the share dialog's refusal also tells.

## The server checks what is added and keeps what is stored

A person a request adds must be a member who exists now. An id from the browser is always checked, but it grants nothing by itself, because a sharer can share with any member anyway.

A person who is already stored stays as stored. That holds for a deleted account too. Removing a share takes the stored reference, so removing "Anna Jansen (deleted)" never touches the new Anna's entry. A calendar's share list, the people on an event and the mentions in a message work the same way. Without this rule a calendar still shared with a deleted member cannot be renamed, and a message that mentions one cannot be edited.

## Nothing waits for an account

A share names a member by id, and the id exists only once the account does. So no share and no invitation waits for an address. A new account receives nothing that was meant for an earlier holder of its address.

The cost is real. To give a new colleague access before their first day, an admin creates their account first. The other way is a share with a team, which reaches every new member the moment they join ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md)).

Guests and teams do wait. The share registry, a server-wide list in `eigen.db`, records each share with a guest's address or a team. It fills "Shared with me", and it lets a guest back in when open sign-up is off. A guest who is cleaned up and returns months later finds every share made while she was away. A share with a member never writes a row, because a member finds their shares by id.

## A deleted member keeps a name

When a member is deleted, the server keeps one small row in `users3.db` (the `former_member` table): the id, the name, the last address and the date. It is not an account. It cannot sign in and it does not reserve the address. It is the reason old messages, shares and history show "Anna Jansen (deleted)" instead of the new Anna, or an empty name.

A guest gets no row, because a guest is an address. A restore that brings a member back under the same id removes the row. A member deleted before 0.5.0 has no row and shows as "Deleted account".

The last address is never sent to a browser. The server uses it for one thing: a calendar event that names an address a deleted member held stays pointed at that deleted member, never at the next holder ([CALENDAR.md](CALENDAR.md#a-person-stamp-belongs-to-its-address-in-the-whole-event)). Eigen has no way yet to forget a former member ([ROADMAP.md](ROADMAP.md)).

## A person is shown by looking up their reference

Every time Eigen shows a person, the browser looks up the reference (`usePerson`). The answer depends on what the reference is:

| The reference is | Shown as |
|---|---|
| a member's id | today's name and photo |
| a former member's id | "Anna Jansen (deleted)" |
| an id nobody knows | "Deleted account" |
| a guest's address | the name on your own contact card for it, else the name the message or event gave, else the address |
| an own-domain address in old data | the name the message or event gave, else the plain address |
| a team | the team's name |

There is a public lookup for a visitor on a public link, which gives a current member's name and photo by id and nothing more. A signed-in user also gets a member's address and a former member's name. No lookup answers "who has this address?". That question is exactly what put the new Anna's photo on the old Anna's messages.

Mail is the one place where the sender is an address by nature. The mail reader shows a member as the sender only when the server says so: the From address belongs to a member, and the mail arrived after that member's account was made. So old mail from a deleted member never shows the next holder of the address ([MAIL.md](MAIL.md)). Accepted: a forged From on the own domain shows the member, as the From line itself does. Reopen when the server records which senders it verified at delivery.

A contact card is never an identity. A card gives a name to a guest's address and nothing else, and your own card is never matched. So a colleague's address on your own card never shows them under your name ([CONTACTS.md](CONTACTS.md)).

## Data from before 0.5.0 keeps its addresses

The update to 0.5.0 converted each Home's shares, file history and notifications from addresses to ids once, with the accounts as they were at that moment ([DATABASE.md](DATABASE.md#the-update-pass-converts-every-home-once-before-the-server-listens)). It also emptied every calendar and deleted every sheet. A later conversion uses a later day's accounts, and can give an address to the wrong person. So a database from before 0.5.0 that turns up later is refused.

Chat, comment and Stickies data were not converted. An address is a valid reference of the guest kind, so that data reads as if guests wrote it. Old data loses functions, but it gives nothing to the wrong person:

- A member cannot edit or delete their own old messages.
- An old whisper between members is read by nobody.
- An old assignment is missing from "assigned to me".
- An own-domain address shows as the plain address, never as today's holder.

Accepted: an access request from a member deleted before 0.5.0 still holds their address. If a new account gets that address and the owner shares from that old request, the new account gets the share. Only the owner's own Save shares, and the dialog shows the plain address first ([NOTIFICATION-CENTER.md](NOTIFICATION-CENTER.md)).

## An SSO login belongs to the provider and its `sub`, never to the address

A login through a sign-in provider is bound to the provider and the `sub`, the fixed id the provider gives each person. better-auth stores the `sub` on the login's `account` row and looks a sign-in up by provider and `sub` first, so a known `sub` signs in to its account whatever address the provider sends. A sign-in never copies the provider's address over the account's either, since Eigen adds every provider without `overrideUserInfo`. That is what keeps the new Anna out of the old Anna's account: she comes with a new `sub`.

Two things Eigen cannot see from outside, so the login system must hold them, and the owner's help article on single sign-on says both. The provider must never give a `sub` to a second person: one set to use the username or the address as `sub` lets a new Anna sign in to the old Anna's account, and no guard can tell. And people must not pick or change their own address there, because until a first SSO sign-in links a `sub`, the address picks the account ([§ An existing account is linked only once an admin marked it](#an-existing-account-is-linked-only-once-an-admin-marked-it)). The owner's add dialog repeats the first rule.

## A provider's domain becomes a member domain at its DNS check

The owner proves a provider's domain with a TXT record, `_eigen-<providerId>` on that domain, through the plugin's domain verification. Until then the plugin signs nobody in through the provider, so it creates and links no account. The check, not the add, puts the domain into `memberDomains`, so a typo or a domain the organization does not own never becomes a member domain. The proof stays although only the owner adds a provider: a stolen owner session could otherwise add a login system of its own for the organization's real domain and take over every marked member at their next SSO sign-in. With the proof it also needs the organization's DNS.

`memberDomains` is an object keyed by domain, `{ "acme.com": true }`, not a list: `JsonStore` merges a change into an object key by key but replaces an array whole, so two checks at once could lose a domain from a list. `isMemberDomainAddress` reads it from memory, since it runs in every identity check. The object only grows. A domain stays after its provider is removed and after its last member is deleted, so it never turns back into a guest domain, and an old stored address on it never matches a returning guest.

A domain has one provider and a provider one domain, matched exactly: a provider for `acme.com` refuses an address on `sub.acme.com`. The add refuses a second provider for a domain, and `UNIQUE` on the provider table's `domain` holds the rule when two adds race.

## The DNS check deletes every guest on the domain, last

A guest never has an address on a member domain, so the check deletes every guest on the domain, together with the share registry rows addressed to them, which deleting a guest alone keeps ([GUEST-ACCESS.md](GUEST-ACCESS.md)). The Single sign-on page shows the guests and the owner confirms them, but the check takes no list. It reads the guests once the domain is a member domain, when no new guest can be made on it, so a guest who signed in while the owner read the page goes too. Their old shares and messages stay under the plain address and belong to nobody. The people sign in by SSO as new members, and what they need is shared again.

`checkSsoDnsRecord` in `apps/api/src/lib/auth/sso-providers.ts` runs three steps in order: verify the record, add the member domain, delete the guests. The guests go last, so a record that DNS does not show yet fails the check with 409 and every guest keeps their account. A fresh resolver first compares the record's value with the token, as the plugin does, and the plugin looks only once the right value is there. Bun's module-level `node:dns` lookup, which the plugin uses, keeps a miss for the zone's negative TTL and a found value for the record's TTL, so a record that appears or is corrected after a too-early check would stay unseen. Between the proof and the deletion the plugin already trusts the provider, so the guards refuse a link to a guest ([§ The guards check every SSO login before anything is written](#the-guards-check-every-sso-login-before-anything-is-written)).

Accepted: the fresh resolver repeats the plugin's test of a record, the TXT strings joined and trimmed equal to `<name>=<token>` or to the token alone, since the plugin's own lookup can't be given a fresh resolver. If a plugin update changes the formats it accepts, the two disagree: the pre-check refuses a record the plugin would take, or passes one the plugin refuses, which still ends in 409. Reopen at a plugin update that touches domain verification.

Accepted: a provider removed and added again keeps its record name, since its id is a hash of the domain. A check soon after can still read the old token from Bun's cache and answer "not there yet" until the record's TTL runs out. Reopen if owners hit it.

Accepted: a check that fails after the record is verified leaves the provider verified while the member domain or the guests' deletion is unfinished. The guards refuse each guest left at an SSO sign-in, and an admin can delete them in Admin's Guests page; without the member domain, `user.create.before` refuses every new account on the domain. So the failure locks people out and lets nobody in, and removing the provider and adding it again repairs it. Reopen if such a failure shows up outside a forced test.

## The guards check every SSO login before anything is written

better-auth calls `user.validateUserInfo` (`validateSsoLogin` in `apps/api/src/lib/auth/sso.ts`) before it writes the user or the login, with the action: a new account, a link to an existing one, or a sign-in. A refusal there leaves nothing behind. `account.create.before` would be too late: better-auth writes the user first and the login second, Eigen's adapter has no transactions, and by then `user.create.after` has put the new user in the default team. The hook acts only on a login through a provider; a password sign-in and every account Eigen makes itself pass unchanged. For an SSO login it refuses:

- an address that is not on the provider's own domain, or that has a second `@`, since the plugin reads the domain after the first `@` and Eigen after the last.
- an address that is not plain, space around it included. better-auth lower-cases the address before the hook sees it, so the hook checks the login system's own `email` claim, read as the plugin reads it, and refuses a claim that lower-cases to anything but the address better-auth uses. Otherwise a Kelvin sign that lower-cases to `k` would link the marked account with the plain address or make that account, and a leading space would make a look-alike member.
- a link to a guest's account.
- anyone whose org role is set and is not exactly `member`, so the owner and admins sign in with a password ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#the-owner-and-admins-sign-in-with-a-password)).
- a second login from the same provider for one account. An unknown `sub` with the address of an account that already has this provider's login is another person.

So when a login system gives a departed person's address to someone new while the old account still exists, the newcomer cannot sign in until an admin deletes the old account. A mistake ends in "cannot sign in", never in "the wrong person signed in".

Plain means a local part of letters, digits, dots, hyphens and underscores, with no dot at either end or two in a row, one `@`, and a domain of labels of letters, digits and hyphens, none starting or ending with a hyphen. Capitals pass, since better-auth lower-cases the address. Many mail servers read a quoted, tagged or routed local part, such as `"postmaster"`, `jan+x` or `jan%evil.com`, as another mailbox, so such an address would make a look-alike member and get past the reserved addresses. One predicate holds the rule, `isSsoAddress` in `packages/lib/src/validation/member-address.ts`, for every SSO address: the login system's address at a sign-in, the address of a member an admin creates without a password, checked as typed before it is lower-cased so a Kelvin sign is refused, and a member an admin may mark, so a member whose address fails it gets no SSO state in Admin. A login system's address with any other character, such as `jürgen@acme.com` or `jan+x@acme.com`, can't sign in by SSO, so such a person signs in with a password, which an admin can still give them.

## An existing account is linked only once an admin marked it

When the `sub` is unknown, better-auth looks for an account with the provider's address and links the login to it. That is how a team that started with passwords moves to SSO. It links only when two things hold. The provider's domain is proven, since only then does the plugin trust the provider's address; the provider's `email_verified` claim counts for nothing, as Eigen leaves `trustEmailVerified` off. And the account has `emailVerified` set, which better-auth requires before it links (`requireLocalEmailVerified`, on by default).

Members use `emailVerified` for nothing else, so it is the SSO mark. `user.create.before` starts every member unmarked, whatever a provider says of the address, and an admin sets the mark in Admin ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#settings-are-the-owners-the-pages-admins-need-are-theirs-too)). An account nobody marked cannot be linked, so a forgotten mark means "cannot sign in". An account that SSO creates is not marked: its person signs in by a known `sub`, which needs no mark. A password reset clears the mark and deletes the SSO logins, which is how SSO is taken away ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#an-admin-password-reset-revokes-every-way-in)).

A guest is created marked (`createGuestUser` in `apps/api/src/lib/auth/guest-auth.ts`), so the mark alone does not keep SSO from a guest. The provider's address must be on its own domain, a member domain where no guest lives once the check is done, and the guards refuse a link to a guest for the moment in between.

One account starts marked: a member an admin creates without a password, with a plain address on a proven provider's domain, so the first SSO sign-in with that address opens it (`createMember` in `apps/api/src/lib/user/member.ts`). Whoever first signs in through the provider with that address gets the account, which is why people must not change their own address at the login system. An admin is always created with a password, since an admin never signs in by SSO.

Accepted: if the provider stops being proven between `createMember`'s check and its mark, the create answers 400 and leaves an account with no password and no mark, which an admin deletes. It is rare, and nobody gets in. Reopen if admins meet it.

Accepted: an admin can set a password on any member but the owner, also on one who signs in by SSO, so an admin can sign in as a member with or without SSO. Eigen trusts its admins with members' accounts, and dropping such a password at the first SSO sign-in, or marking only accounts without one, would close nothing while the reset route exists. Reopen if admins lose the right to reset a member's password.

## Removing a provider runs ordered steps through the plugin's own delete

A provider's issuer and domain can't be edited, because a login is bound to its provider: to change either, the owner removes the provider and adds it again. Only the client secret changes in place, and the plugin counts it no part of who the provider is, so the logins, the marks and the proof stay.

Removing a provider deletes its logins, so after a re-add every `sub` is unknown and each person's next sign-in goes through the address link. If the login system gave the old Anna's address to someone new in the meantime, and her account still exists, that person would be linked to her whole account. So the remove clears the mark of every account on the domain, also of one that never signed in by SSO, and after the re-add an admin marks the accounts again.

`removeSsoProvider`, beside it, marks the provider unproven, clears the marks, ends the sessions of the accounts that have a login from it, deletes the TXT token and then deletes the provider through the plugin's own delete. An unproven provider refuses every sign-in, so none lands between the later steps, and the provider goes last, so a remove that failed halfway finds it on a retry and finishes. It stays a sequence of steps that can be retried rather than one transaction of Eigen's own deletes, so a later plugin version's own clean-up still runs. Eigen clears the marks itself because the plugin's guard on a delete needs an adapter with native transactions, which Eigen's is not. Only the accounts with a login from the provider are signed out, not everyone on the domain: the owner is usually on it and has no SSO login. App passwords stay.

## Only Eigen's owner routes change a provider

The plugin's own routes under `/auth/sso/` take any body, so a guard in front of the mount in `apps/api/src/routes/auth.ts` closes them over HTTP with an allowlist, which also closes a route a later plugin version adds. Only `GET /auth/sso/callback/<providerId>` stays open. Each provider has its own redirect address, because the plugin's shared callback finds the provider in the sign-in's state alone, which would let a rogue provider receive an honest one's code. The start of a sign-in, `/auth/sign-in/sso`, is open.

The owner's routes (`apps/api/src/routes/sso-providers.ts`, behind `requireOwner`) hold every provider rule and call the plugin through `auth.api`, which skips the HTTP guard. Two more locks sit behind them: `providersLimit` lets only the owner register a provider, and a provider gets no `organizationId`, so the plugin's own access check admits only the owner who registered it. Which pages and routes are the owner's is in [SERVER-SETTINGS.md](SERVER-SETTINGS.md#settings-are-the-owners-the-pages-admins-need-are-theirs-too).

The scopes a sign-in asks for can't bind it, and nothing in Eigen reads a provider's tokens, so better-auth's `account` hooks write the access, refresh and ID token away on every save (`NO_PROVIDER_TOKENS` in `sso.ts`). No token reaches a backup.

## A member signs in with SSO from any login page but Admin's

`/p/config` lists `ssoDomains`, the proven providers' domains. When it lists any, every app's login page but Admin's shows **Sign in with SSO** below the password form, since only admins use Admin and an admin always signs in with a password. With one domain the button goes straight to its provider, with several it asks for the **Work email**, with **Use your password instead** as the way back, and the plugin finds the provider by its domain (`useSsoSignIn` in `packages/lib/src/core/auth/hooks/use-sign-in.ts`). The password form sends a full address whole, for a member on a provider's domain who was given a password. Space leaves **Change password** and **Two-factor authentication** out for an account without a password, since both ask for the current one (`useHasPassword`).

An SSO sign-in returns only to a page on this server's own addresses. better-auth's `hooks.before` in `auth.ts` checks the start's body as better-call parsed it: each way back is an absolute address of at most 8192 characters (`SSO_RETURN_MAX_LENGTH`) on one of the origins `getTrustedOrigins` lists, which leave out the login systems' private origins, and equals its own canonical form, `URL.parse(value).href`, with no backslash. The cap lets a login page whose own `redirect` carries a deep link, with each non-ASCII character ten to fifteen after double encoding, still start a sign-in. The sign-in's state stores the ways back as JSON for a caller who has not signed in, so each is bounded, and canonical because JSON writes a quote or a control character as an escape, and UTF-8 stores a character past ASCII in up to three bytes. Canonical form refuses those, a space and a host in capitals, but keeps a backslash in a query or a fragment, so the hook refuses a backslash on its own. A browser's address is canonical, and the client sends `withoutSsoError(…).href`, which writes the query again with a backslash percent-encoded, so a real page always passes.

A refused SSO sign-in comes back with a code to the page it started from, the login page or the Integrations page, and to Space's login page when better-auth lost the sign-in's state (`onAPIError` in `auth.ts`). A sign-in in progress when its provider is removed comes back to its page with a code, `invalid_state` while the remove runs and `invalid_provider` once the provider is gone, and the page shows the general sentence: the plugin compares the provider, its proof included, with the one the sign-in started on before anything else. The page shows a fixed sentence for each code and drops the description beside it, since anyone can write a login link with any code and text in it. An SSO sign-in asks for no second factor of Eigen's, since better-auth's two-factor step runs on password sign-ins only, and the provider asks its own.

Accepted: any error inside the callback that is not an `APIError` answers with better-auth's raw error page instead of coming back to the page, such as a network failure while the plugin fetches the person's details from the login system, or two first sign-ins for one address that hit the unique email at once. The plugin sends only its own refusals back with a code. Nothing is created, and a second try works. Reopen if people report the raw page.

Accepted: signing out ends only Eigen's session, not the login system's, so on a shared computer the next click on **Sign in with SSO** enters as the last person without a prompt. The member's help article tells them to sign out at the login system too. Reopen when RP-initiated logout is wanted.

## An app password needs a recent SSO sign-in

A member without a password reaches mail, calendar and file apps with an app password, which opens IMAP, CalDAV and WebDAV and never expires. So an account without a password makes one only from a session that signed in within better-auth's `session.freshAge`, one day by default, which Eigen does not change (`hooks.before` in `auth.ts`). An older session gets `SESSION_NOT_FRESH`, and the App passwords card asks the member to click **Confirm with SSO**, a new SSO sign-in that comes back to the Integrations page. The confirm sends `prompt=login`, which asks the login system to sign the person in again instead of passing on a session it still holds. It comes from the page, so the server can't prove it was sent. Accepted: a person at an unlocked browser that holds both sessions can start the sign-in without it. Reopen if the plugin can check the ID token's `auth_time`. A member with a password is never asked.

Accepted: a confirm whose sign-in state is lost or expired lands on Space's login page, which sends a signed-in person on to Space home, so no reason shows. Reopen if members report a confirm that seems to go nowhere.

Accepted: removing a person at the login system ends no Eigen session and no app password they made before. better-auth renews a session that is in use and an app password never expires, so both keep working until an admin resets the password or deletes the account ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#eigens-routes-are-the-only-admin-routes)). Eigen hears nothing from the login system after a sign-in. Reopen with the row "Deactivate a user" in [ROADMAP.md](ROADMAP.md).

## See also

- [ACL.md](ACL.md): Drive shares and the access check.
- [CALENDAR.md](CALENDAR.md): how a person is stamped on attendee and organizer lines.
- [CHAT.md](CHAT.md) and [COMMENTS.md](COMMENTS.md): authors, mentions, whispers and assignments.
- [GUEST-ACCESS.md](GUEST-ACCESS.md): how a guest signs in and what they can do.
- [SERVER-SETTINGS.md](SERVER-SETTINGS.md): the owner's Single sign-on page and the SSO mark in Admin.
- [ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md): why the owner and admins sign in with a password.
- [DATABASE.md](DATABASE.md): the update pass that converted addresses to ids.
- [PROPOSAL_IDENTITY_NEXT.md](proposals/PROPOSAL_IDENTITY_NEXT.md): several addresses per person, a recovery address, and other work on top.
