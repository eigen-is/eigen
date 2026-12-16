---
title: "Connect external apps to Eigen"
description: "Use Eigen Mail, Calendar, Contacts, and Drive from any IMAP, CalDAV, CardDAV, or WebDAV client by generating an app password on the Integrations page."
type: overview
tags: [connect, imap, caldav, carddav, webdav, app-passwords, integrations]
related: [connect/app-passwords, connect/mount-drive-on-your-computer, connect/contacts-client]
order: 10
updated: 2026-12-15
---

Eigen works in the browser, and your Mail, Calendar, Contacts, and Drive also work in the apps on your computer or phone. You sign each app in with an app password.

## What you can connect

- **Mail (IMAP and SMTP)**: read and send your email in Thunderbird, Apple Mail, or any other mail app. See [Set up Eigen Mail in a mail client](/support/connect/mail-client).
- **Calendar (CalDAV)**: keep your events in step with Apple Calendar, Thunderbird, and most Android and iOS calendar apps. See [Set up Eigen Calendar in a calendar client](/support/connect/calendar-client).
- **Contacts (CardDAV)**: sync your contacts both ways with Apple Contacts, DAVx5 on Android, or Thunderbird. See [Set up Eigen Contacts in a contacts app](/support/connect/contacts-client).
- **Drive (WebDAV)**: open and edit your files in Finder or File Explorer. See [Mount Drive on your computer](/support/connect/mount-drive-on-your-computer).

## App passwords

Each app signs in with an **app password**, not your main password. You can revoke one at any time without changing your main password.

Open the [**Integrations** page](/space/services) in Space, type a name in **New app password**, such as `Thunderbird` or `iPhone`, and click **Generate**. Copy the password straight away: it's shown only once. See [Create and manage app passwords](/support/connect/app-passwords).

Your Eigen **email address** is the username in every app. Only a [team mailbox](/support/connect/mail-client#add-a-team-mailbox) uses the team's main address instead.

## Your connection details

The [**Integrations** page](/space/services) lists every server address, port, and URL you need:

- **Sign-in**: your username, and your app passwords.
- **Calendar (CalDAV)**: the server URL, a longer one for Thunderbird, and one per calendar.
- **Contacts (CardDAV)**: the server URL, and the address-book URL.
- **Mail (IMAP)**: the IMAP and SMTP servers, ports, and security setting, and the username of each team mailbox.
- **Drive (WebDAV)**: one URL per drive, for your own drives and your team drives.
