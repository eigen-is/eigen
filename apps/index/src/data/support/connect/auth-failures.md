---
title: "Fix authentication failures"
description: "Resolve 401 Unauthorized errors when connecting an external client to Eigen Mail, Calendar, or Drive."
type: troubleshooting
category: Authentication
tags: [authentication, app passwords, imap, caldav, webdav, "401", integrations]
related: [connect/app-passwords, connect/overview]
order: 200
updated: 2026-12-15
---

When an app shows a sign-in error or won't connect, the cause is almost always the password, the username, or a connection without HTTPS.

## 401 Unauthorized

A `401 Unauthorized` error means Eigen got your username and password but couldn't confirm them.

**The password was mis-copied.** App passwords are long and easy to get wrong. On the [**Integrations**](/space/services) page, delete the password from the list under **Sign-in** with the trash icon, type a name in **New app password** and click **Generate** for a fresh one, and copy it straight from the box.

**You used your main password.** With two-factor authentication on, apps need an [app password](/support/connect/app-passwords). Create one on the [**Integrations**](/space/services) page and enter it in the app.

**The username is wrong.** Use your Eigen **email address**, as shown in the **Username** field on the [**Integrations**](/space/services) page.

**The app opens a team mailbox.** Use the team's main address as the username, not an extra one, and an app password of your own, not your main password. See [Add a team mailbox](/support/connect/mail-client#add-a-team-mailbox).

**An admin signed you out everywhere or reset your password.** Both delete every app password you had. Make a new one and enter it in the app.

**The app shows `429 Too many failed authentication attempts`.** Too many sign-ins failed, and Eigen stops checking passwords for a while. Switch the app to an app password, which still works, or stop the app that keeps retrying and wait 15 minutes.

**The account is deactivated or a guest account.** A deactivated account is refused in every app: ask your administrator. A guest account works in the browser only, and apps show `403 Guests cannot access this resource` as a password problem.

## The app can't connect, or the connection times out

**The address is wrong.** Copy it again from the [**Integrations**](/space/services) page. CalDAV and WebDAV URLs end with a `/`, and Thunderbird uses its own, longer CalDAV URL.

**The connection doesn't use HTTPS.** Start the URL with `https://`. For IMAP, use port `993` with SSL/TLS. For SMTP, use port `465` with SSL/TLS. Eigen refuses an unencrypted connection, even with the right password.

## Still not working

1. Delete the app password on the [**Integrations**](/space/services) page.
2. Generate a new one, with a name that says which app it's for, and copy it.
3. In your app, remove the account and add it again, with the new app password.

If it still fails, open your Eigen address in a browser on the same device to check it's reachable, and check that the server address in the app matches it.
