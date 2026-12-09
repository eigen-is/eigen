---
title: "Set up two-factor authentication"
description: "Protect your Eigen account by requiring a code from your authenticator app alongside your password when you sign in."
type: how-to
tags: [account, security, two-factor, authenticator, backup codes]
related: [account/change-password, account/signed-in-devices]
order: 30
updated: 2026-12-11
---

Two-factor authentication (2FA) adds a second check at sign-in. After you enter your password, Eigen asks for a six-digit code from an authenticator app on your phone. If someone gets hold of your password, they still cannot sign in without that code.

If you sign in only with [SSO](/support/account/sign-in-with-sso), Space doesn't show **Change password** or **Two-factor authentication**, because your organization's login system handles both.

## Before you start

You need an authenticator app on your phone or tablet. Any standard (TOTP) authenticator app works, including Google Authenticator, Authy, and Microsoft Authenticator.

Documents you have open in this browser reload once, within 15 seconds, when you turn 2FA on or off.

## Turn on two-factor authentication

1. Open [**Two-factor authentication**](/space/security/2fa) in Space.
2. In the **Current password** field, enter your Eigen password and click **Enable two-factor authentication**.
3. A QR code appears. Open your authenticator app, choose to add a new account, and scan the code.
4. If you cannot scan the QR code, click the copy button next to the setup key and paste it into your app manually.
5. Click **Continue**.
6. Your app shows a six-digit code. Enter it in the **Verification code** field and click **Verify and enable**.

If the code is correct, two-factor authentication is now on and Eigen shows your recovery codes.

Browsers that are already signed in stay signed in. To end them, sign out your other devices on [Signed-in devices](/support/account/signed-in-devices).

## Save your recovery codes

Recovery codes let you sign in if you ever lose access to your authenticator app. Eigen shows them once, immediately after setup.

- Click **Copy all codes** to copy them to your clipboard, then paste them somewhere safe, such as a password manager.
- Once you have saved them, click **I've saved my recovery codes** to finish.
- If you leave the page before that, Eigen asks first, since it shows the codes only once.

<div class="eigen-callout">

Recovery codes can each be used only once. If you use one to sign in, treat it as spent. If you run out or think your codes have been compromised, turn 2FA off and set it up again to get a fresh set.

</div>

## Sign in with two-factor authentication

When you sign in to Eigen and 2FA is on, you are taken to a second screen after entering your password. Enter the six-digit code shown in your authenticator app and click **Verify**.

You can tick **Trust this device** to skip the code check on that device for 30 days, or until your password is reset, an admin signs you out everywhere, or you set 2FA up again.

## Use a recovery code to sign in

If you do not have your authenticator app to hand, click **Use a backup code instead** on the sign-in screen. Enter one of your saved recovery codes in the **Backup code** field and click **Verify with backup code**.

## If you lose your authenticator and your recovery codes

Ask an admin of your Eigen server to remove 2FA from your account. You then sign in with your password alone, and Eigen sends you an email that says who removed it and when. Set up 2FA again as described above, so your account is protected again.

If you are an admin or the owner, no admin can do this for you. Ask whoever runs the server, who removes it with a command: see [Reset a password from the server](/support/self-hosting/reset-a-password#remove-two-factor-authentication).

## Turn off two-factor authentication

1. Open [**Two-factor authentication**](/space/security/2fa) in Space.
2. Click **Disable two-factor authentication**.
3. Enter your password in the **Confirm your password** field and click **Disable**.

Two-factor authentication is removed from your account straight away. When you set 2FA up again, every device you ticked **Trust this device** on asks for the code at its next sign-in.

Browsers that are already signed in stay signed in, here too. To end them, sign out your other devices on [Signed-in devices](/support/account/signed-in-devices).

## App passwords for external clients

When two-factor authentication is on, external apps such as Thunderbird or Finder cannot use your main password. You need to create an app password for each of them. Turning 2FA on disconnects the mail apps that are connected, and those that used your main password need an app password to get back in. See [Create and manage app passwords](/support/connect/app-passwords) for the details. If you sign in with SSO, you have no main password, so these apps always use an app password: see [If you sign in with SSO](/support/connect/app-passwords#if-you-sign-in-with-sso).
