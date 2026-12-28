# Proposal: who gets into Eigen, and how SSO, guests and passwords fit together

**Status:** not built, and no step has the owner's yes. Step 2 is on [the polish list for 0.6.0](../POLISH-0.6.0.md#round-5-accounts-and-access); steps 1 and 3 are features and wait. How it works today: [SSO.md](../SSO.md), [IDENTITY.md](../IDENTITY.md), [GUEST-ACCESS.md](../GUEST-ACCESS.md). It answers most of [#81](https://github.com/eigen-is/eigen/issues/81).

Three designs were made apart from each other, merged, attacked and doubted. This is what survived.

## The one rule that makes it complicated

**The domain of an address says what a person is.** Someone on a member domain is always a member, anyone else always a guest. It dates from before people had ids, when it kept a stored address from meaning two people. Shares, chats, comments and assignments now store a member's id, an address only stands for a guest, and the access check asks the account and never the domain. What still hangs on the rule:

| Rule today | What it prevents | What else could prevent it |
|---|---|---|
| A provider has one domain, exactly | A login system that lets in the whole world | An optional limit: your own login system already decides who may use Eigen |
| The DNS record | A typo, or someone else's domain, as a member domain | Without member domains nothing needs proving |
| Members and guests never share a domain | A guest's stored address meaning a member | Ask whether a member holds the address |
| "Allow SSO" per member | Someone who types a colleague's address at the login system, which some let people do | The person proves the account is theirs by its password, once |
| The owner and admins never use SSO | The login system being down, and an admin account taken over by address | The owner always keeps a password; Connect ends the second |

Two rules stay as they are: the first SSO sign-in deletes the Eigen password, so a leaver can't come in with an old one, and an address can't change, as phones and calendar files hold it. The standard says that only the login system's name and the person's fixed id there identify someone, never an address ([OpenID Connect Core § 5.7](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability)). Eigen does so after the first sign-in.

## The design

1. A person is an account with an id that never changes. The address is something it has, on any domain.
2. Who gets in: the people an admin adds, and everyone the login system lets into Eigen. The owner may limit a login system to one domain, or leave it empty.
3. SSO finds a person by the login system's own id. Unknown, and nobody has the address: a new member. Unknown, and an account has the address: nothing opens, except an account made without a password, as today, and never an admin's.
4. To use SSO on an account you have, you type its password once and connect it. The address there may be another one. This is how the owner and admins get SSO.
5. A guest opens what was shared with their address, with a mailed code. Sharing with an address goes to the member who has it, else it waits for a guest.
6. SCIM and SSO know a person by the same id, where the login system sends the same one.
7. Roles and access stay in Eigen. The login system says who you are, never what you may open.

## Steps, each can ship alone

No step should need a package or a database change: step 2 keeps the login system's id in the login table that exists, where SSO.md and the roadmap still expect a *migration*. The plan of step 2 has to prove that. Together they make Eigen more flexible and leave it about as big as it is.

**1. A login system without a domain** (S). On the add form the domain may stay empty, with no DNS step. It only makes new members and signs them in again; an address that has an account, or one on a member domain, is refused in clear words. Other servers notice nothing. The server part was tried: 54 lines added and 32 removed, and the sign-in, identity and sharing tests passed, but for the one that demands a domain. The calendar, mail and backup tests did not run on it. With the form, the login button and the articles, 200 to 250 lines. What to know first:

- One such login system per server.
- A former guest is refused until an admin deletes the guest account.
- Deleting the login system deletes its logins, and adding it again finds every address taken. Until step 3 those people need a password from an admin, and the delete dialog must say so.

**2. SCIM and SSO know the same person** (S–M). authentik in its default mode and Pocket ID send SCIM's `externalId` with the same value as SSO's `sub`. Eigen stores it as the login, in the table that exists, and then reaches a person by it and no longer by their domain, which today refuses even a disable once a domain is no longer proven. SCIM writes that login only on an account it made itself, or its key could open any account; one that SSO made has its login already, and SCIM may only find it by that. With two providers, the plan must say whose login SCIM writes. `GET /scim/v2/Users` would get a real answer, since Pocket ID finds the people to delete only there: someone deleted at Pocket ID stays active in Eigen today (read in both sources, not run). SSO.md keeps that list empty so that the key can't read who is on the server, so this is question 6 below. With Entra the two ids differ, and today's way by address stays.

**3. Connect instead of "Allow SSO"** (M). The password, typed at that moment, plus a sign-in at the login system. Then the DNS record, member domains, the delete of all guests on a domain, Allow SSO for people with a password, and the password at a promotion go: an estimated 230 lines in and 490 out. The library part was tried and works. What it can't do without:

- A session alone may not connect, or a minute at an open laptop is enough to take an account.
- It is written in the security log and mailed to the person.
- The domain limit is checked here and at every sign-in.
- At its start Eigen deletes the passwords of members with an SSO login. That must not hit someone for whom only SCIM wrote that login.
- Whether the password check needs a *route* of its own is settled in the plan, and is the owner's yes.

On a domain that was proven and isn't the mail domain, an address without an account can then be a guest's again, and an old share to it opens for whoever receives mail there.

Step 3 also ends the roadmap's row "The owner adds a member domain by hand", as member domains go.

**Beside these**: a switch that hides the password form (S), with a way in left for the owner ([SSO.md](../SSO.md#what-we-could-add-next)).

## Questions for the owner

1. **May Eigen believe the address a login system sends?** If people can type their own, someone can claim another person's address before that person has an account, and gets what is later shared with it. They never get into an existing account or an older share. The other way is a mailed code for each new person. *Advice: believe it, and say on the form to turn off self-service editing of accounts.*
2. **May the owner and admins use SSO?** Whoever runs the login system could then become owner of Eigen. *Advice: yes, by their own choice, and the owner always keeps a password.*
3. **May the DNS record go?** It proves you hold the domain, not that the login system is honest. *Advice: yes, in step 3, with the member domains it is there for.*
4. **Should a guest who becomes a member keep their shares?** Eigen would have to change shares in other people's homes, about 200 lines. *Advice: not until a second server asks.*
5. **Should the login system decide who is owner or admin?** #81 asks for it. A mistake there gives away the server. *Advice: no; Connect gives them SSO on the owner account.*

6. **May the SCIM key read who is on the server?** Without it Pocket ID can't switch off someone it deleted. *Advice: yes, but only the people SCIM or SSO made.*

## Not checked

No real Pocket ID, authentik, Keycloak or Entra was used, only their docs and source. Connect was tried without the password check, the mail and the log line. No screen was built.
