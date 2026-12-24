---
title: "Reset a password from the server"
description: "Set a new password, or turn off two-factor authentication, for any account, the owner's included, when nobody can sign in to Admin."
type: how-to
category: Maintenance
tags: [self-hosting, password, admin, owner, account, two-factor]
related: [admin/manage-members, account/change-password, account/two-factor]
order: 120
updated: 2026-12-18
---

Forgot the owner's password, or the password of the only admin? Whoever runs the server can set a new one from the install folder. Eigen must be running.

## Set a new password

1. On the server, go to the install folder, like `cd /opt/eigen`.
2. Run the command with the address of the account:

   ```bash
   ./eigen reset-password jane@example.com
   ```

3. Type the new password, then type it again to confirm. It needs at least eight characters.

Rather have Eigen make one up? Run `./eigen reset-password jane@example.com --generate`. It prints the new password once, so copy it straight away.

## What else changes

The account is signed out everywhere, mail apps that are connected included. Its app passwords, for mail, calendar, and file apps, stop working too, so make new ones on the **Integrations** page after you sign in. See [Create and manage app passwords](/support/connect/app-passwords).

If the account signs in with SSO, the reset ends that too, until an admin allows SSO for it again. See [Allow single sign-on](/support/admin/manage-members#allow-single-sign-on).

## From Admin instead

An admin who can still sign in can reset anyone's password on the [**Users**](/admin/users) page, except the owner's. Only the owner resets the owner's password there. See [Add and manage members](/support/admin/manage-members).

## Remove two-factor authentication

Lost the authenticator app and the recovery codes of the owner's or an admin's account? Turn off its two-factor authentication (2FA) from the install folder:

```bash
./eigen reset-2fa jane@example.com
```

The account then signs in with its password alone, and its address gets an email that says 2FA was removed from the server's command line. It stays signed in where it is, and its app passwords keep working. If your server [requires 2FA](/support/admin/server-settings#sign-in), its browsers open only the 2FA setup until it is done. Set up 2FA again after you sign in: see [Set up two-factor authentication](/support/account/two-factor).

An admin can remove 2FA for a member in Admin: see [Remove two-factor authentication](/support/admin/manage-members#remove-two-factor-authentication).
