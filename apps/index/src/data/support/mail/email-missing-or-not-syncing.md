---
title: "Email is missing or not syncing"
description: "Track down a message you can't find in Mail, and fix sync problems between Eigen and an external mail app over IMAP."
type: troubleshooting
category: Basics
tags: [mail, email, imap, sync, troubleshooting]
related: [mail/get-started, mail/move-email-between-folders, connect/mount-drive-on-your-computer]
order: 210
updated: 2026-12-21
---

A message that seems to have vanished is usually in another mailbox. And if you also read your mail in another app, a setting there is the most likely cause.

## A message has disappeared from the Inbox

**Archiving, reporting spam, and deleting all move a message.** Look in these mailboxes in the sidebar:

- **Archive**, if it was archived.
- **Spam**, if it was reported as junk or looked like spam when it arrived. Messages in Spam are deleted for good after at least 30 days.
- **Trash**, if it was deleted.

To bring a message back to your Inbox, [move it there](/support/mail/move-email-between-folders).

## A message is in none of the six standard mailboxes

**It may be in one of your own folders.** Folders you made in Mail or in another mail app on the same account, or that came across from an old provider, appear in the sidebar under **Folders**. Click one to read what's in it. A folder inside another folder shows its full path, such as **Clients/Acme**.

To make, rename, or delete a folder, see [Make, rename, and delete folders](/support/mail/make-rename-and-delete-folders).

## Mail in the browser looks out of date

**Mail updates on its own** as messages arrive, are read, or are moved. If a view still looks stale, reload the page.

## An external mail app isn't showing new mail

Check the account settings in the app, such as Apple Mail, Thunderbird, or your phone's mail app:

- **Set the account up as IMAP**, so every app stays in step with the server.
- **Connect with SSL/TLS on port 993.** The server refuses a plain, unencrypted connection.
- **Sign in with an [app password](/support/connect/app-passwords)**, not your main password.

The full settings are in [Set up Eigen Mail in a mail client](/support/connect/mail-client). If the app still won't connect, the app password is the most common cause. It's shown only once, so if you're not sure you copied it right, delete it on the [**Integrations** page](/space/services) and generate a new one.

## A folder you made in another app is missing from Mail

**Mail lists a folder only when it can use its name.** A name that holds a dot or a slash, or is empty, keeps the folder out of the sidebar. The folder and its mail stay on the server. Rename it in your other app, or move the messages into a folder Mail lists.
