# Proposal: A recovery address, and forgot password through it

A person who forgot their password can set a new one themselves, through a link mailed to an outside address they confirmed before. Today only an admin or `./eigen reset-password` can help them (`resetUserPassword`, `apps/api/src/lib/user/reset-password.ts`).

**Status:** not built. The design is the owner's (7 December 2026). [ROADMAP.md](../ROADMAP.md#security-pack) has its row. The table and the routes need the owner's yes right before they are built.

## What a person does

1. In account settings they type an outside address, with their password and, with 2FA on, their code. Eigen mails a 6-digit code there and stores the address once the code is typed back.
2. On the sign-in page they choose Forgot password and type their Eigen address. The answer is always the same: "If this account has a recovery address, we sent a mail."
3. The link in that mail lets them set a new password. Like every reset, it signs them out everywhere and revokes their app passwords.

Forgot password mails only the recovery address, never the login address. With hosted mail that mailbox is on the server they are locked out of.

## The rules

- **A recovery address is never an identity.** It is read only from the account, never looked up by address. So a share with that address is a share with a guest, and nobody learns that it belongs to an account.
- **It has a table of its own**, `recovery_address` in `users3.db` (`userId`, `address`, `createdAt`). It stays out of `mail_address`, so `addressOwner` (`apps/api/src/lib/user/address-owner.ts`) never reads it.
- **Codes and links are stored hashed**, used once and short-lived, and wrong guesses are counted, as for the guest code (`apps/api/src/lib/auth/guest-auth.ts`). An account gets a few reset mails per hour, and an IP has a limit, as `checkOtpRateLimit` sets for guests.
- **The login address hears everything**: every add, change and removal of a recovery address, and every reset request.
- **A new address works only after a day**, so a thief with an open session can't add one and use it at once.
- **A reset keeps 2FA on.** The owner and admins can have a recovery address only with 2FA on, and the owner keeps `./eigen reset-password`.
- **Not for everyone**: guests have no password, and for an account that only signs in through SSO the provider resets it. A server setting turns the feature off.

Accepted: a stolen recovery mailbox gives the thief an account that has no 2FA.

## Routes

Add an address, confirm it, remove it, ask for a reset, and do the reset.
