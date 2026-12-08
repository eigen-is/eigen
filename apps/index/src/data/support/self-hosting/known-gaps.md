---
title: "What Eigen does not do yet"
description: "The known gaps of a pre-1.0 Eigen, from single sign-on to encrypted backups, so you know them before you install."
type: reference
category: Basics
tags: [self-hosting, limits, roadmap, sso, backup]
related: [self-hosting/get-started, self-hosting/requirements, self-hosting/update]
order: 140
updated: 2026-12-07
---

Eigen is not 1.0 yet, and it is built by one person. The core works, but some things you may expect are not there. This page lists the ones that matter before you install. No need to report these as bugs.

## Server and backups

| Missing | What there is today |
|---|---|
| A promise that your data survives every release | Before 1.0, a release can change how something is stored. See [what 1.0 means for your data](/support/self-hosting/update#what-10-means-for-your-data). |
| Encrypted backups | Backups are not encrypted, in `backups/` or in your backup bucket. Keep the bucket private and its keys for it alone. See [Back up and restore the whole server](/support/self-hosting/back-up-and-restore). |
| Changing the mail domain after the first setup | The accounts you create are made on it, so pick it with care |

## Sign-in and mail

| Missing | What there is today |
|---|---|
| Single sign-on over SAML, and signing in with a Microsoft or Google account without adding your own login system | Eigen's own accounts, with two-factor sign-in and app passwords, and single sign-on through a login system such as authentik or Keycloak: see [Set up single sign-on](/support/admin/single-sign-on). |
| A spam filter that learns from mail apps | When Eigen hosts your mail, **Report spam** and **Not spam** in Mail teach the spam filter. Moving mail to or from Spam in another mail app moves it and teaches nothing. |
| The Mail app for mail hosted somewhere else | Leave your mail with your current provider (Proton Mail, Google Workspace, Microsoft 365, Fastmail…) and use your own mail app. Eigen then has no Mail app. See [Keep your existing mail](/support/self-hosting/keep-your-mail). |
