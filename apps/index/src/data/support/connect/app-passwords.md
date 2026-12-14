---
title: "Create and manage app passwords"
description: "Generate a separate password for external clients like Thunderbird or Finder, and revoke one when you no longer need it."
type: how-to
category: Authentication
tags: [app passwords, integrations, two-factor, imap, caldav, webdav, security]
related: [connect/mount-drive-on-your-computer, account/sign-in-with-sso, account/signed-in-browsers]
crossSections: [account]
order: 20
updated: 2026-12-14
---

An app password is a separate password you give to another app, such as Thunderbird, Apple Mail, or Finder, instead of your main Eigen password. With two-factor authentication on, an app password is required. Make one for each app, and revoke any of them without affecting the others.

## Create an app password

1. Open the [**Integrations**](/space/services) page in Space and scroll to **App passwords**.
2. In the **Name** field, type what it's for, such as `Thunderbird` or `My laptop`.
3. Click **Generate**.
4. Copy the password now. **You will not be able to see it again.**
5. Paste it into the app, with your Eigen **email address** as the username. For a [team mailbox](/support/connect/mail-client#add-a-team-mailbox), use the team's address.

If you missed copying it, revoke it and generate a new one.

### If you sign in with SSO

When you sign in with [SSO](/support/account/sign-in-with-sso), an app password is how your mail, calendar, and file apps sign in. If you last signed in more than a day ago, Eigen asks you to confirm first:

1. Click **Confirm with SSO**.
2. Sign in on your organization's login page. You come back to the **Integrations** page.
3. Type the name again and click **Generate**.

## Revoke an app password

1. Open the [**Integrations**](/space/services) page and scroll to **App passwords**. The list shows when each password was created and last used.
2. Click the trash icon in the row of the password, then click **Delete** to confirm.

The password stops working straight away, and the app using it asks you to sign in again.
