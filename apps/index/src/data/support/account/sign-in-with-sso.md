---
title: "Sign in with SSO"
description: "Sign in to Eigen through your organization's own login page, and see what changes when you have no Eigen password."
type: how-to
tags: [account, sso, sign-in, security, app passwords]
related: [connect/app-passwords, getting-started/your-first-steps, account/signed-in-browsers]
crossSections: [getting-started]
order: 15
updated: 2026-12-11
---

Single sign-on (SSO) lets you sign in to Eigen through your organization's own login page, with the account you already use at work. Your administrator sets it up and decides who may use it.

## Sign in

When your organization has set up SSO, the **Sign in** tab shows **Sign in with SSO** below the password form.

1. Click **Sign in with SSO**.
2. If Eigen asks for your **Work email**, type it and click **Continue**. Eigen asks only when your server has SSO for more than one email domain. To go back to the password form, click **Use your password instead**.
3. Sign in on your organization's login page.

You come back to Eigen, signed in. If it doesn't work, Eigen says why above the form, for example when your administrator hasn't allowed SSO for your account yet.

Admins always sign in with their username and password. The **Guest** tab is for people from outside: if you type your work address there, Eigen tells you "This address signs in on the Sign in tab."

## No Eigen password

When you sign in only with SSO, you have no Eigen password. Space doesn't show **Change password** or **Two-factor authentication**, because your organization's login system handles both.

## App passwords for mail, calendar and file apps

Without an Eigen password, an app password is how your mail, calendar and file apps sign in. Eigen makes one only if you signed in within the last day. Otherwise it asks you to click **Confirm with SSO** and sign in on your organization's login page again. See [Create and manage app passwords](/support/connect/app-passwords#if-you-sign-in-with-sso).

## Sign out on a shared computer

Signing out of Eigen doesn't sign you out of your organization's login page. On a shared computer, sign out there too. Otherwise the next person who clicks **Sign in with SSO** comes in as you, without being asked for a password.

If you forgot to sign out of Eigen on a computer, sign that browser out from [Signed-in browsers](/support/account/signed-in-browsers).

## Mail

If your address isn't on the mail domain your Eigen server hosts, you have no Mail in Eigen, and mail apps can't sign in. Calendar, Contacts, Drive and the other apps work as usual.
