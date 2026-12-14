---
title: "Mount Drive on your computer"
description: "Open your Eigen Drive files in Finder or File Explorer by connecting Drive as a network drive."
type: how-to
category: WebDAV
tags: [webdav, drive, finder, windows, mount]
crossSections: [drive]
related: [drive/get-started, connect/app-passwords, connect/advanced-webdav]
updated: 2026-12-14
---

Connect a drive to your computer, and your files appear in Finder or File Explorer like any other folder. You open, edit and save them there, without the browser.

## Before you start

You sign in with an [app password](/support/connect/app-passwords), not your main password. Open the [**Integrations** page](/space/services) in Space, enter a name in **New app password**, such as "My laptop", and click **Generate**. Copy the password now: it's shown only once.

Under **Drive (WebDAV)**, the same page lists the URL of each of your drives. Copy the one you want to connect.

## Connect on macOS

1. In Finder, choose **Go → Connect to Server** (⌘K).
2. Paste the WebDAV URL and click **Connect**.
3. Choose **Registered User**. Enter your Eigen email address as the name and the app password as the password.
4. Click **Connect**. The drive appears under **Locations** in the Finder sidebar.

For big folders, [rclone or Mountain Duck](/support/connect/advanced-webdav) are faster than Finder.

## Connect on Windows

1. Open Services (`services.msc`), find **WebClient**, and set its startup type to **Automatic**. Windows needs it to connect a WebDAV drive.
2. Open **This PC** in File Explorer and choose **Map network drive**. In Windows 11 it's under the **⋯** menu.
3. Pick a drive letter, paste the WebDAV URL into **Folder**, and tick **Connect using different credentials**.
4. Click **Finish**, then enter your Eigen email address and the app password.

## Work with your files

Desktop apps such as Word, Excel and TextEdit open and save files on the drive directly. You can copy, move and delete files, and make folders, as in any other folder.

Eigen documents, spreadsheets and presentations show as folders. Open them in the browser to work on them.

## If it doesn't connect

**Windows says "The folder you specified does not appear to be valid"**: use **Map network drive** as in the steps above, not **Add a network location**. Check that the WebClient service runs and that the URL starts with `https://`.

**The drive doesn't appear on macOS**: check that the URL ends with a `/`.

**Your name or password is refused**: see [what to do when an app can't sign in](/support/connect/auth-failures).
