---
title: "Sign in with SSO"
description: "Sign in to Eigen through your organization's own login page, and see what changes when you have no Eigen password."
type: how-to
tags: [account, sso, sign-in, security, app passwords]
related: [connect/app-passwords, getting-started/your-first-steps, account/signed-in-browsers]
crossSections: [getting-started]
order: 15
updated: 2026-12-22
---

Single sign-on (SSO) lets you sign in to Eigen through your organization's own login page, with the account you already use at work. Your administrator sets it up and decides who may use it.

## Sign in

When your organization has set up SSO, the **Sign in** tab shows **Sign in with SSO** below the password form.

1. Click **Sign in with SSO**.
2. If Eigen asks for your **Work email**, type it and click **Continue**.
3. Sign in on your organization's login page.

You come back to Eigen, signed in. If it doesn't work, Eigen says why above the form.

Admins always sign in with their username and password.

## Your password and app passwords

With SSO, your organization's login system handles your password and two-factor authentication, so Space shows neither. If you had an Eigen password before, your first SSO sign-in removes it and your Eigen two-factor, and signs out your other browsers. Your app passwords keep working.

Your mail, calendar and file apps sign in with an app password. Eigen makes one only if you signed in within the last day. Otherwise it asks you to click **Confirm with SSO** and sign in again. See [Create and manage app passwords](/support/connect/app-passwords#if-you-sign-in-with-sso).

## Sign out on a shared computer

<div class="eigen-callout">

Signing out of Eigen doesn't sign you out of your organization's login page. On a shared computer, sign out there too. Otherwise the next person who clicks **Sign in with SSO** comes in as you, without being asked for a password.

</div>

If you forgot to sign out of Eigen on a computer, sign that browser out from [Signed-in browsers](/support/account/signed-in-browsers).
