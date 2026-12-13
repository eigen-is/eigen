---
title: "Set up two-factor authentication"
description: "Protect your Eigen account by requiring a code from your authenticator app alongside your password when you sign in."
type: how-to
tags: [account, security, two-factor, authenticator, backup codes]
related: [account/change-password, account/signed-in-browsers]
order: 30
updated: 2026-12-13
---

Two-factor authentication (2FA) adds a second check at sign-in. After you enter your password, Eigen asks for a six-digit code from an authenticator app on your phone. If someone gets hold of your password, they still need that code to sign in.

You need an authenticator app on your phone or tablet, such as Google Authenticator, Authy, or Microsoft Authenticator. If you sign in only with [SSO](/support/account/sign-in-with-sso), your organization's login system handles this instead.

## Turn on two-factor authentication

1. Open [**Two-factor authentication**](/space/security/2fa) in Space.
2. Enter your Eigen password in **Current password** and click **Enable two-factor authentication**.
3. In your authenticator app, add a new account and scan the QR code. If you can't scan it, copy the setup key and paste it into the app.
4. Click **Continue**.
5. Enter the six-digit code from your app in **Verification code** and click **Verify and enable**.

Two-factor authentication is now on, and Eigen shows your recovery codes. Browsers that were signed in stay signed in. To sign them out, click **Sign out your other browsers** below the codes.

## Save your recovery codes

Recovery codes let you sign in if you lose your authenticator app. Eigen shows them only once, right after setup.

1. Click **Copy all codes** and paste them somewhere safe, such as a password manager.
2. Click **I've saved my recovery codes**.

Each code works once. If you run out, or think someone else has your codes, turn 2FA off and set it up again to get a fresh set.

## Sign in with two-factor authentication

After your password, enter the six-digit code from your authenticator app and click **Verify**. Tick **Trust this device** to skip the code on that device for 30 days.

Without your app at hand, click **Use a backup code instead**, enter one of your recovery codes in **Backup code**, and click **Verify with backup code**.

## If you lose your authenticator and your recovery codes

Ask an admin of your Eigen server to remove 2FA from your account. You sign in with your password alone, and Eigen sends you an email that says who removed it and when. Then set up 2FA again to protect your account.

If you are an admin or the owner, ask whoever runs the server to remove it with a command: see [Reset a password from the server](/support/self-hosting/reset-a-password#remove-two-factor-authentication).

## Turn off two-factor authentication

1. Open [**Two-factor authentication**](/space/security/2fa) in Space.
2. Click **Disable two-factor authentication**.
3. Enter your password in **Confirm your password** and click **Disable**.

## App passwords for other apps

With two-factor authentication on, apps such as Thunderbird or Finder sign in with an app password instead of your main password. Turning 2FA on signs out the mail apps that are connected, and those on your main password need an app password to get back in. See [Create and manage app passwords](/support/connect/app-passwords).
