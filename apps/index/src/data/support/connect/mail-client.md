---
title: "Set up Eigen Mail in a mail client"
description: "Read and send your Eigen email from any IMAP and SMTP client, such as Thunderbird or Apple Mail, using an app password."
type: how-to
category: Email
tags: [mail, imap, smtp, thunderbird, apple mail, app passwords, integrations]
related: [connect/app-passwords, connect/overview, mail/team-mailbox]
crossSections: [mail]
order: 30
updated: 2026-12-21
---

Read and send your Eigen email in Thunderbird, Apple Mail, or any other IMAP and SMTP mail app, next to the browser or instead of it.

## Before you start

You sign in with an [app password](/support/connect/app-passwords), not your main password. Open the [**Integrations**](/space/services) page in Space, type a name in **New app password**, such as `Thunderbird`, and click **Generate**. Copy the password now: it's shown only once.

## Connection settings

The same page shows your username under **Sign-in** and the servers under **Mail (IMAP)**, each with its port below its name:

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
7. Click **Done**. Thunderbird checks the settings and downloads your folders. A folder you make in Eigen shows up in your mail app too, as [Make, rename, and delete folders](/support/mail/make-rename-and-delete-folders) explains.

## Set up in Apple Mail

1. In Mail, open the account settings and add a new account. Choose **Other Mail Account**.
2. Enter your name, your Eigen email address, and the app password.
3. If Mail doesn't find the settings itself, enter the servers from the table above, with port `993` for IMAP and `465` for SMTP, and SSL on for both.

## Add a team mailbox

Add a [team mailbox](/support/mail/team-mailbox) to your mail app as an account of its own, next to yours. On the [**Integrations**](/space/services) page, copy the team's address under **Mail (IMAP)**, from the **Username** field that has the team's name in it.

1. Generate an app password of your own, as for your own mail.
2. In your mail app, add another account with the same servers and ports.
3. Use the team's main address as the username, and your app password as the password.

What you send from this account goes out from the team's address.

To send from one of the team's email aliases, such as `press@`, check that your mail app lets you add another address to an account, often called an identity. Add the alias to this account that way, and keep signing in with the team's main address.

## If something doesn't work

If your mail comes in but nothing sends, see [Send as your own address](/support/connect/sending-address). If the app can't sign in, see [Fix authentication failures](/support/connect/auth-failures).
