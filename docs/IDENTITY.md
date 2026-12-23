# Identity

> **TLDR:** Eigen names a person by a permanent id, never by their email address. A member is their account id. The address is only a property of the account, because addresses get reused and ids never do. A guest, an outside person, is their address. Members and guests never share a domain, so a stored address always means a guest. The code is `packages/lib/src/types/owner.ts` and `apps/api/src/lib/user/`.

Picture Anna, who leaves Acme. Her account is deleted, and a year later a new colleague gets anna@acme.com. With people named by address, the new Anna inherits everything shared with the old one: her files, her whispers in team chats, her open assignments, even her face on old messages. So Eigen names a member by their account id, 32 random letters and digits that are never given to anyone else. The new Anna gets a new id and inherits nothing. This is how Bluesky works, where a DID is the person and a handle the name that can change.

The same id names the member's Home, the folder that holds their data. It is also the owner in every route, and the key of their sessions and teams. So a member has one id for everything, with no prefix.

Eigen stores a person as one short string, a reference. It is a member's id, `team_` and an id for a team, or an address for a guest. Shares, chat authors, comments, assignments, mentions, history rows and notifications all hold references. None of them holds a name, a photo or a member's address. The screen looks those up by reference every time it shows a person. The accounts themselves live in `users3.db`, the server's auth database ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md)).

A guest is different. A guest signs in with a code sent to their address, and the server deletes a guest's account after a long absence ([GUEST-ACCESS.md](GUEST-ACCESS.md)). What stays is the address, so for Eigen the address is the guest.

A member signs in with a password, or by single sign-on (SSO) through their company's own login system, which the owner adds as a sign-in provider for one email domain. How an SSO login finds its member id, and what it may not do, is in [SSO.md](SSO.md).

Two more words come back in every section. A member domain is a domain whose addresses can only belong to members: the server's mail domain, and each domain a sign-in provider proved, kept in `memberDomains` in the server config. The border is a place where an address comes in from outside: typed by hand, or written by a phone or a mail. Only there does an address turn into an id.

Four things surprise people:

- You cannot share with a colleague before their account exists ([§ Nothing waits for an account](#nothing-waits-for-an-account)).
- A hired guest is a new member, never the old guest ([§ Members and guests never share a domain](#members-and-guests-never-share-a-domain)).
- Chat and comment data from before 0.5.0 still holds addresses, and reads like a guest's ([§ Data from before 0.5.0 keeps its addresses](#data-from-before-050-keeps-its-addresses)).
- Proving a domain for SSO deletes every guest on it ([SSO.md § The DNS check deletes every guest on the domain, last](SSO.md#the-dns-check-deletes-every-guest-on-the-domain-last)).

## A reference says who is meant, and nothing else

A reference has four forms:

| Kind | Form | Example |
|---|---|---|
| person | 32 letters and digits | `7OEwianTfhULu6iG8wQz4G2dO5G2w0B4` |
| team | `team_` and 32 letters and digits | `team_Qk3…` |
| org | `org_` and 32 letters and digits, only as the owner of a Home | `org_9fB…` |
| email | a valid address, in [the one spelling](#every-spelling-of-an-address-is-one-person) Eigen keeps | `jan@other.org` |

One parser, `parseReference`, reads all four, on the server and in the browser alike. The server and the browser must never disagree about who a string names.

A reference holds no name. So a new name or photo changes nothing stored. Each place decides which forms it accepts:

| Place | person | team | email |
|---|---|---|---|
| Drive share | yes | yes | yes |
| Calendar share | yes | yes | no, a guest has no calendar |
| Chat author, whisper target, comment author, card creator, assignee | yes | no | yes |
| The actor of a history row or a notification | yes | no | yes |
| Mention | yes | no | yes |
| Calendar attendee | yes, as a stamp on the line | no | the line's address itself |
| Calendar organizer | yes, as a stamp on the line | yes, for a team with a mailbox | the line's address itself |
| Owner of a Home | yes | yes | never |

The domain docs explain each rule ([ACL.md](ACL.md), [CALENDAR.md](CALENDAR.md), [CHAT.md](CHAT.md), [COMMENTS.md](COMMENTS.md)).

**A guest's account id is never stored.** While a guest's account exists, it has an id that looks like a member's. But the account goes away, and the address stays. So everything a guest writes is stored under their address. The format cannot tell a guest's id from a member's, so the server refuses a guest's id wherever a reference comes in.

## Members and guests never share a domain

`isMemberDomainAddress` answers one question: can this address only belong to a member? Every identity check asks it. The server holds two rules with it:

- A member's address is always on a member domain. Setup, the Admin app and the waitlist build `name@maildomain`, and in the Admin app an admin may also create an account on a proven provider's domain, with a password for any role, or without one for a plain member ([SSO.md § An existing account is linked only once an admin marked it](SSO.md#an-existing-account-is-linked-only-once-an-admin-marked-it)). An SSO sign-in brings an address on the provider's own domain, and the server refuses any other address for a new account.
- A guest's address is never on a member domain. The server sends no guest sign-in code to one.

Together they mean a stored address is always a guest. A stored address never has to turn into an id later. So people who join or leave cause no rewrite.

It also means a guest never becomes a member. Say Jan, a freelancer at jan@other.org, gets hired. Jan becomes jan@acme.com, a new member with a new id. A role check alone does not promise this. The guest's account is temporary, and the address in old shares outlives it.

Accepted: a guest can't be upgraded to a member, and nothing moves a guest's shares to the member they became, so people share with the new member again by hand. A tool that rewrites a guest's address into a member's id in every share would break the rule that a stored address is always a guest, for a rare event. Reopen if hiring guests turns out to be common.

Mail asks its own questions, because it is about delivery, not about who someone is. Which addresses this server delivers to, and whether it keeps the mailbox, are separate functions in the same file as `isMemberDomainAddress`. An SSO domain is a member domain, but the server has no mailboxes there. An account the server keeps no mailbox for gets no Mail ([SSO.md](SSO.md#an-account-the-server-does-not-host-gets-no-mail)). Mail asks `isMemberDomainAddress` where a member's links differ, because they are bare: which copy of a sent mail each recipient gets, and whether a link in a sent mail or a system email carries `?email=` for a guest ([MAIL.md](MAIL.md)).

## Every spelling of an address is one person

One mailbox can be written in more than one way: with capitals, with the DNS root's dot as in `acme.com.`, with fullwidth letters or an invisible character in the domain, or with an international domain either in the letters people read, `münchen.de`, or in the `xn--` form DNS uses. So Eigen keeps an outside address in one spelling, and compares addresses in it: lower case, with the domain in the letters people read. `cleanAddress` (`packages/lib/src/validation/email.ts`) gives it, on the server and in the browser. A share with `Zoe@xn--mnchen-3ya.de` and a sign-in as `zoe@münchen.de` are one guest. Before the `@` only capitals fold, because whether `jan+x` is Jan is for the other mail server to say.

The `xn--` form stays where a machine needs it (`wireAddress`):

- **A member's account and a team's address** (`memberAddress`), because better-auth's password sign-in takes nothing else. A lookup turns any spelling into the stored one, so `bob@acme.com.` is Bob.
- **Every check of a domain** (`addressDomain`). It folds nothing the mailer would not: `acme.com/x` and `acme.com:25` are not `acme.com`.
- **The guest and organizer lines Eigen writes** into a calendar file ([CALENDAR.md](CALENDAR.md#a-line-keeps-its-spelling-and-people-compare-by-mailbox)).
- **Sending**, where nodemailer converts the domain itself.

A calendar file, a contact card and a received mail keep what their writer wrote, so a comparison with one cleans both sides.

Text is checked as it was written and again once it is clean (`parseEmailAddress`), because folding a domain can drop the character that makes the text no address, such as a tab, or add one: `bob@⑴acme.com` becomes `bob@(1)acme.com`, which some mail servers deliver to Bob. A domain with a bracket, a quote or another character an address is punctuated with is no address at all (`validateEmailAddress`), since a mail server skips some of them. A domain longer than an address can be is only lower-cased, because folding takes seconds on a hostile sender's 100 KB.

Accepted: letters that only look alike make another person, such as a Cyrillic `а` in `acme.com`. They never make a member, and Eigen shows them with no warning, as it does in received mail. Reopen if someone is fooled by one.

Accepted: an address stored in another spelling, such as a share with `zoe@xn--mnchen-3ya.de`, is a person of its own whom nobody can sign in as, so people share again. Rewriting every stored reference costs more than the few such shares. Reopen if servers with many of them turn up.

On a server whose own mail domain is international, members see their own address in the `xn--` form ([KNOWN-ISSUES.md](KNOWN-ISSUES.md#sharing-teams-and-accounts)).

## An address cannot change

Once an account exists, its address is fixed. The server refuses any update that gives an account an address no account holds, and admins have no right to set one.

With ids, most of Eigen follows a changed address without trouble. Four things still break. Phones sign in to mail and calendar with the address. Stored calendar lines show the old address. A copied calendar line keeps its person only for the current holder of its address. And mail picks a member as the sender by the date of the account, not the date of the address. Changing an address is designed with personal aliases ([ROADMAP.md § Mail pack](ROADMAP.md#mail-pack)).

## An address turns into an id only at the border

People think in addresses, so addresses still come in. A person types one in the share dialog. A phone writes one into a calendar event. A mail gives its recipients access to a file. At each of these places the server translates the address once:

1. An address on a member domain becomes the id of the member who holds it now. If no member holds it, the request is refused: "nobody@acme.com has no account yet. Ask an admin to create one, or share with a team." The refusal names the address, since a save can add several people, and leaves out the team for a calendar guest.
2. A role address such as postmaster is refused with its own message, because no admin can create that account. A name reserved for people, such as admin@, can't be made into an account either, so no member holds it and it meets the refusal of item 1. A team's address is refused as taken, with a message that points to the team or its members, since an address is never both a team's and a person's ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#a-teams-mail-address-is-a-row-in-users3db)).
3. Any other address is a guest, kept in its one spelling.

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

The security log names a member by id in its lines and keeps them `security.logDays` days (90 by default), so a deleted member's id stays there that long, and in every server backup for as long as the backup is kept ([SECURITY-LOG.md](SECURITY-LOG.md)).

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

Only a name waits for the answer. The address of a member's or a team's photo follows from the reference, whatever the answer is, so the photo loads at once.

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

An access request from a member deleted before 0.5.0 still holds their address, which the owner's share dialog shows as it is ([NOTIFICATION-CENTER.md § Chat and comment tags name the thread](NOTIFICATION-CENTER.md#chat-and-comment-tags-name-the-thread)).

## What we could add next

- A member could have more addresses than one, as aliases that point at their id, kept beside the team addresses ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#a-teams-mail-address-is-a-row-in-users3db)).
- A recovery address outside every member domain, and a Forgot password that mails only it.
- An extra member domain the owner adds by hand, such as acme.nl beside acme.com.
- A list of all open comments assigned to me, kept in my own Home.
- The server could write a verified sender's id into a header of its own at delivery, and strip any such header that comes in. Then a forged From on our own domain shows no colleague, mail a member sends from a phone is covered too, and no id leaves the server.

The detail is in [ROADMAP.md § Security pack](ROADMAP.md#security-pack), [ROADMAP.md § Mail pack](ROADMAP.md#mail-pack) and [ROADMAP.md § P2](ROADMAP.md#p2-finish-whats-already-started).

## See also

- [ACL.md](ACL.md): Drive shares and the access check.
- [CALENDAR.md](CALENDAR.md): how a person is stamped on attendee and organizer lines.
- [CHAT.md](CHAT.md) and [COMMENTS.md](COMMENTS.md): authors, mentions, whispers and assignments.
- [GUEST-ACCESS.md](GUEST-ACCESS.md): how a guest signs in and what they can do.
- [SSO.md](SSO.md): single sign-on, and how an SSO login finds its member.
- [ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md): why the owner and admins sign in with a password.
- [DATABASE.md](DATABASE.md): the update pass that converted addresses to ids.
