# Proposal: what builds on identity

**Status:** not built. These ideas came up while the identity change was ruled (27 to 30 November 2026, [issue #16](https://github.com/eigen-is/eigen/issues/16)). The identity model they build on is [IDENTITY.md](../IDENTITY.md). Each needs the owner's yes before it is built.

The owner asked two questions. Does the design fit several addresses per person? And how do I get all open comments assigned to me? Both fit. Both can be added after 0.5.0 without changing a stored format of the identity model ([IDENTITY.md](../IDENTITY.md)), because they only add tables.

## Several addresses per person

Once a member is an id, an address is just a row that points to it. So a member can have several.

| Kind | Example | Proven by | Sign-in | Means "this person" at the border? |
|---|---|---|---|---|
| primary | anna@acme.com | the server (an admin, setup, or SSO made the account) | yes | **yes** |
| alias | a.jansen@acme.com, or an address the SSO provider sends | the server or the provider | no | **yes** |
| recovery | anna@gmail.com | the person, with a mailed code | no | **never** |

- **The primary stays where it is**: better-auth's `user.email`, which is unique and required. better-auth finds a sign-in by it. It is not copied into a second place, so there is one truth.
- **An alias is a row in `mail_address`**, the address table of [PROPOSAL_TEAM_ADDRESSES.md](PROPOSAL_TEAM_ADDRESSES.md#an-address-is-a-row-in-one-address-table), with `user_id` set where a team address sets `team_id`. One table means one place that says who owns an address, and Postfix already reads it. Aliases add a column for who proved the address (`admin` or `sso:<providerId>`).
- **An alias is on a member domain**, like the primary. It is unique on the server and can never equal any `user.email` or team address, because every check goes through one function.
- **That function is the border.** It answers who owns an address on a member domain: a `mail_address` row, a user's `user.email`, a role or a reserved name ([PROPOSAL_TEAM_ADDRESSES.md § One function says who owns an address](PROPOSAL_TEAM_ADDRESSES.md#one-function-says-who-owns-an-address)). Aliases are one more source for it, not a second function.
- **A recovery address is outside every member domain, in its own table**, `recovery_address`: `userId`, `address`, `createdAt`. It never goes in `mail_address`, so the border never reads it. So a recovery address never gives access, and nobody can find out that anna@gmail.com belongs to an Eigen account.

**How SSO fits.** The provider's `sub` binds the login to the id. The address the provider sends is one more address of that person. If the provider later sends a new address for the same `sub`, the new one becomes `user.email` and the old one becomes an alias row proved by `sso:<providerId>`.

**What it makes simple.** An address change is that same step, done by an admin. A domain move is that step for every account at once, after the new domain became a member domain. Nothing else is touched, because nothing else stores a member's address. (The four things that break on an address change are still to fix, [IDENTITY.md § An address cannot change](../IDENTITY.md#an-address-cannot-change), and mail delivery to an alias.)

### The recovery address: the first use

Today Eigen has no "forgot password". Only an admin or `./eigen reset-password` can reset (`resetUserPassword`).

1. Anna opens her account settings and types anna@gmail.com. She must type her password again (and her 2FA code if she uses 2FA).
2. Eigen mails a 6-digit code to anna@gmail.com. She types it. The address is stored as her recovery address.
3. Later she forgets her password. On the sign-in page she clicks "Forgot password?" and types her Eigen address.
4. Eigen mails a reset link to anna@gmail.com. The page always answers the same: "If this account has a recovery address, we sent a mail."
5. She sets a new password. As with every reset, she is signed out everywhere and her app passwords are revoked.

Security rules:

- **Never an identity.** It is never looked up by address: Eigen only goes from the account to its recovery address. If someone shares with anna@gmail.com, that is a guest. It has nothing to do with Anna's account.
- **Codes and links** work like the guest code (`guest-auth.ts`): stored hashed, single use, short-lived, wrong guesses counted.
- **Rate limits:** a few reset mails per account per hour, and a limit per IP address, like `checkOtpRateLimit`.
- **Tell the primary address** when a recovery address is added, changed or removed, and when a reset is asked for.
- **A waiting time:** a new recovery address works only after a day. A thief with an open session cannot add one and use it at once.
- **2FA stays.** A reset does not switch off 2FA. So a stolen recovery mailbox alone cannot enter an account with 2FA.
- **If the recovery mailbox is stolen and the account has no 2FA, the thief gets the account.** This is the price of the feature.
- **Owner and admins:** a recovery address only when 2FA is on. The owner also always has `./eigen reset-password`.
- **Not for** guests (no password) and SSO-only accounts (the provider resets). A server setting turns it off for everyone.

It would need the owner's yes for: the `recovery_address` table, and new routes (add, confirm, remove, ask for a reset, do the reset).

## "All open comments assigned to me"

Today there is no such list. The assignee sits inside each document, and only an open document counts its own (`useAssignedCommentCount`).

With ids there is one clear place to put the answer: my own Home.

- A small table in the Home, `assigned_to_me`: `owner`, `item`, `thread`, `open`, `at`, and a snapshot of the document title. (Not named "pointers": `shared.db` once had a table `shared_pointers`.)
- The truth stays in the document (`comments.assignee`). The server already goes to the assignee's Home to send the notification (`propagateAssignment`). It writes the row in the same step.
- The list is then one query in my own Home, newest first.

Honest costs:

- The row must also be updated on resolve, reopen, reassign, delete, trash and when my access is taken away. Each is a relay message.
- The list can show the title and a link without opening the document. To show the comment text it must open it.
- The table can drift. A copy or a restore of a document does not write rows. A rebuild means a scan of everything I can reach.
- A guest's rows are gone with the cleaned-up Home.

It would need the owner's yes for: a new schema version of a Home database, and a list route. Mentions ("where was I mentioned") can use the same table later.

## Noted during the rulings

Four things came up while the owner ruled on the identity change.

- **Extra member domains.** The owner adds a domain by hand, such as acme.nl beside acme.com. The rule of [IDENTITY.md § Members and guests never share a domain](../IDENTITY.md#members-and-guests-never-share-a-domain) stays as it is: the one function then answers yes for that domain too. Mail to such a domain only arrives when the server hosts it.
- **"This guest is now this member."** A tool for an admin that moves a guest's shares to a member once, by hand, with a person confirming it. It is the same kind of tool as "merge two people".
- **The names in an exported document.** [PROPOSAL_PORTABLE_DOCUMENTS.md](PROPOSAL_PORTABLE_DOCUMENTS.md) builds an export from its parts and does not copy the bytes on disk. So the export writes one more part, a list of every id the package names with the name and address at that moment, from the user list and the list of former members. On upload the importer reads it. Two things are designed then: an id in an uploaded file proves nothing and gives nobody rights, and the names of people from another server need a place, which is the moment a small list of people inside an imported file earns its place. That proposal follows the identity rulings already.
- **A board's history inside the document.** A plan to keep "Anna moved card X" and "Bob created column Y" in the document. The actors are references, and their names come from the same lookup as everything else. The column `creator` is kept for this.
