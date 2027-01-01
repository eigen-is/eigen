# Proposal: one simple way in, with SSO on any address

**Status:** not built. The owner chose this design on 1 January 2027, and it replaces the earlier one in this file. [The roadmap](../ROADMAP.md#security-pack) plans it. How it works today: [SSO.md](../SSO.md), [IDENTITY.md](../IDENTITY.md), [GUEST-ACCESS.md](../GUEST-ACCESS.md). It answers most of [#81](https://github.com/eigen-is/eigen/issues/81), and what [#16](https://github.com/eigen-is/eigen/issues/16), [#59](https://github.com/eigen-is/eigen/issues/59) and [#68](https://github.com/eigen-is/eigen/issues/68) asked stays or gets better.

Your login system says who someone is. Eigen remembers which account that is, and decides what they may do.

## The rules

1. **Everyone your login system lets into Eigen can be a member**, on any address. You choose there who that is.
2. **Eigen knows a member by the fixed id the login system gives them.** The address counts only the first time.
3. **If your address already has an account, prove it is yours**: sign in the old way once, and connect.
4. **An account nobody ever had a way into opens for the first person with its address.** An admin or SCIM made it ahead, without a password.
5. **Once connected, your password is gone.** Only the owner keeps one, for when the login system is down.
6. **Eigen decides what you may do.** Admins and the owner sign in like everyone else.
7. **Deactivate closes every way in and keeps everything.** An admin or the login system can do it, and only an admin can undo it.

A guest opens what was shared with their address, by a mailed code. The mail domain, and a domain the owner names for a login system, are for members only.

Today one rule makes sign-in complicated: the domain of an address says what a person is. It needs a DNS record, deletes guests, and keeps out everyone on Gmail. Shares, chats and comments have stored a member's id since 0.5.0, so nothing needs that rule any more.

## What people see

- **Someone new** clicks **Sign in with SSO**. The first time Eigen asks: **Make my account**, or **I already have an account**. Without that question, someone whose two addresses differ would get a second, empty account.
- **Someone with a password** reads: "You already have an account here. Sign in with your password once to connect it." Or they click **Connect** in Space, also when the addresses differ. It works within ten minutes after a sign-in, and the login system asks who they are again, so an open laptop or a shared computer connects nobody by accident. Eigen mails them and writes it in the security log.
- **A guest** is refused and told to ask an admin to delete the guest account, and people share again. Step 2 ends that, in the same release.
- **An admin** connects like anyone. Someone who never signed in can't be made an admin yet.
- **The login system is down:** the owner signs in with the password and can give others one. They connect again later by themselves.
- **Someone leaves:** with SCIM they are out within seconds, an admin too, but never the owner. Without it they can't sign in again, and open browsers and app passwords work until an admin clicks Deactivate.
- **An address passes to someone else:** refused until an admin deletes the old account. The new person starts with nothing.

## What the owner sees

**Adding a login system** asks for its address, a client ID and a client secret. One field is optional: **Only addresses on** a domain. There is no DNS record. The form warns that people must not be able to change their own email address there, and that an id must never pass to someone else. Pocket ID lets people change it unless `ALLOW_OWN_ACCOUNT_EDIT` is off.

**Changing one** keeps everyone connected, so a login system can move to another host name. **Replacing one:** add the new one, let people connect it, remove the old one. For those who didn't, an admin sets a password, or lets their accounts open at the next first sign-in again.

**With more than one**, the login page has a button for each, named by its domain or its host.

**A switch** comes later: **Everyone signs in with SSO**. The password form then goes behind a small link, for the owner and for people who still have to connect.

## How it is built

- **better-auth's own OAuth routes** run the sign-in, with a small login-system object of Eigen's in its provider list. They replace `@better-auth/sso`, which opens an existing account only for an address on the provider's domain and brings SAML code nobody uses. better-auth's `genericOAuth` plugin doesn't fit either: it reads the login system at every start, which can hang all sign-in, or else checks no signature.
- **The rules sit in one hook**, `validateUserInfo`, which runs before anything is written and sees whether a sign-in is a Connect. `/link-social` and `/sign-in/social` also take an ID token in the body, which gets past the hook or the callback, so Eigen refuses that.
- **Waiting for a first sign-in is no flag:** it is a member with no password and no login who never signed in. The login system's own "verified" claim is ignored.
- **One address is one person:** no new account when any spelling of its address is taken.
- **A login system on a private network** needs no setting any more. A public one may name only public addresses, and Microsoft's `common` page stays refused.

Tried on better-auth 1.7.32 with a faked login system, not in Eigen: a new member, Connect under another address, an account that waits, a second person with the same address, and a forged token.

## Existing servers

- Connected members sign in as before. Their ids and the redirect address stay. A server with more than one login system shows a button for each, where it asked for a work email.
- Going back to an older version locks out connected admins, and members it would not have let in, until the owner gives them a password.
- A proven login system keeps its domain under **Only addresses on**, so the update lets nobody new in. An unproven one stays off until the owner saves it again.
- Everyone with a password keeps it until they connect, also someone an admin allowed who never used SSO.

## Steps

Steps 1 and 2 go out in one release (owner, 1 January 2027). With step 1 alone, a share with an outside address stops opening when that person joins with SSO.

1. **The seven rules** (L). It adds and removes about as much code.
2. **Guests connect too** (M). A guest signs in with the mailed code, clicks Connect and becomes a member who still opens what was shared with their address. No share is rewritten: a share with an address opens for whoever proved it.
3. **The switch** "Everyone signs in with SSO" (S).
4. **Groups as teams** (M), when someone asks.

## Left out

- **Owner or admin by a group at the login system.** One wrong group there gives away the server.
- **Signing people out after some days without SCIM.** It interrupts work and leaves mail apps open.
- **Following a changed address.** Phones and calendar files hold it.

## Weak spots

- Trust moves to the login system. Where people can type their own address, they can take an account that still waits, or the later shares of an outsider.
- Someone SCIM made an account for, whose own account has another address, can still have an empty one beside it. An admin deletes it.
- Someone without an email address at the login system can't sign in. A deleted member comes back, empty, at the next click; to keep someone out, deactivate.
- The list Eigen adds its object to is inside better-auth and no promised API.
- No real login system was used yet. Whether each of them asks again for `prompt=login` isn't checked.
