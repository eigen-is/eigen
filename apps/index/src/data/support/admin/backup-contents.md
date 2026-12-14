---
title: "What a backup contains and how it is checked"
description: "A reference for what one user's or team's backup holds, how Eigen verifies it, and how it relates to the backup of the whole server."
type: reference
category: Backups
tags: [admin, backup, restore, server]
related: [admin/back-up-home, admin/restore-home]
order: 92
updated: 2026-12-14
---

A backup made under **Backups** on a user's or team's page in Admin is one archive of one user or one team. This page lists what is in it and how Eigen checks it. To make or restore one, see [Back up a user or team](/support/admin/back-up-home) and [Restore a user or team](/support/admin/restore-home).

## What is in a backup

Everything in the account:

- All files in Drive, with their earlier versions, the Trash, and thumbnails.
- Documents, spreadsheets, presentations, drawings, and boards.
- Chats and calendars.
- For a user, their mail, contacts, and profile picture.
- The account's settings, and who each file is shared with.
- Files stored in S3, downloaded and included in full, so a restore never depends on the bucket.

Other users and teams, and the server's own settings, are in the [backup of the whole server](#whole-server-backup).

The archive is a `.tar.zst` file named `home-<id>-<date>-<time>.tar.zst`, in `backups/` in the install folder.

<div class="eigen-callout">

An archive holds every file, every mail, saved passwords, and any S3 keys the account uses. Treat it like a password. Keep any copy you take off the server encrypted, and delete it when you are done.

</div>

## How verification works

Eigen checks every archive after it is made, whenever you click **Verify** or **Verify again**, and at the start of every restore. Three checks run in order:

1. **Files**: every file has exactly the size and checksum recorded for it, and there is nothing extra.
2. **Databases**: each database passes an integrity check, and none is from a newer Eigen than this server.
3. **Documents**: a sample of the largest documents is opened to confirm the content reads back.

| Badge | Meaning |
|---|---|
| **Verified** | All three checks passed. You can restore from it. |
| **Failed** | A check failed. The archive is kept, but it doesn't restore. |
| **Not verified** | The archive has not been checked yet, as with one you copied onto the server by hand. |

Archives and safety copies stay until you delete them. One job runs at a time for each user or team.

## Whole-server backup

The owner backs up the whole server on the **Backups** page in [Admin](/admin), every night or by hand. It holds every user and team, and the server's own databases and settings as well. See [Back up and restore the whole server](/support/self-hosting/back-up-and-restore).

An archive of one user or team, copied out of a whole-server backup into the backups folder, lists under **Backups** on their page like any other. One out of a **Full** backup holds no files of a drive in an S3 bucket, so it doesn't restore on its own, and its row says why.
