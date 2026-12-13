---
title: "Set up Eigen Mail in a mail client"
description: "Read and send your Eigen email from any IMAP and SMTP client, such as Thunderbird or Apple Mail, using an app password."
type: how-to
category: Email
tags: [mail, imap, smtp, thunderbird, apple mail, app passwords, integrations]
related: [connect/app-passwords, connect/overview]
crossSections: [mail]
order: 30
updated: 2026-12-13
---

Read and send your Eigen email in Thunderbird, Apple Mail, or any other IMAP and SMTP mail app, next to the browser or instead of it.

## Before you start

You sign in with an [app password](/support/connect/app-passwords), not your main password. Open the [**Integrations**](/space/services) page in Space, type a name under **App passwords**, such as `Thunderbird`, and click **Generate**. Copy the password now: it's shown only once.

## Connection settings

The same page shows these values under **IMAP (Email sync)**:

| Setting | Value |
|---|---|
| **IMAP server** | Your Eigen host (shown on the Integrations page) |
| **IMAP port** | `993` |
| **Security** | SSL/TLS |
| **SMTP server** | Your Eigen host (same as IMAP) |
| **SMTP port** | `465` |
| **Username** | Your Eigen email address |
| **Password** | The app password you generated |

## Set up in Thunderbird

1. In Thunderbird, open **Edit → Account Settings** (or **Thunderbird → Account Settings** on macOS).
2. At the bottom of the account list, click **Account Actions → Add Mail Account**.
3. Enter your name, your Eigen email address, and the app password, then click **Configure manually**.
4. For incoming mail, set the protocol to **IMAP**, enter the server from the Integrations page, set the port to `993`, and set security to **SSL/TLS**.
5. For outgoing mail, enter the same server, set the port to `465`, and set security to **SSL/TLS**.
6. Set the authentication method to **Normal password** for both.
7. Click **Done**. Thunderbird checks the settings and downloads your folders.

## Set up in Apple Mail

1. In Mail, open the account settings and add a new account. Choose **Other Mail Account**.
2. Enter your name, your Eigen email address, and the app password.
3. If Mail doesn't find the settings itself, enter the servers from the table above, with port `993` for IMAP and `465` for SMTP, and SSL on for both.

If your mail comes in but nothing sends, see [Send as your own address](/support/connect/sending-address). If the app can't sign in, see [Fix authentication failures](/support/connect/auth-failures).
