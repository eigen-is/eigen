---
title: "Back up a user or team"
description: "Create a verified backup of one user or one team in Admin, then download, verify, or upload an archive."
type: how-to
category: Backups
tags: [admin, backup, restore, server]
related: [admin/restore-home, admin/backup-contents]
order: 90
updated: 2026-12-29
---

Back up one user or one team in Admin. The backup is one archive file that holds everything in that account: files, mail, documents, and settings. For the whole server, see [Back up and restore the whole server](/support/self-hosting/back-up-and-restore).

Admins can back up users. Only the owner backs up the owner's account, and only the owner creates or downloads a team's backup, since it holds the keys of the team's S3 storage.

## Create a backup

1. Go to [Admin](/admin).
2. Open **Users** and pick a user, or open **Teams** and pick a team.
3. In the detail panel, scroll to **Backups**.
4. Click **Back up now**.

The backup runs in the background, so you can keep working. When it finishes, you see **Backup created**, and the archive appears in the list with a badge:

- **Verified**: the archive passed every check and is ready to restore.
- **Not verified**: the archive has not been checked yet.
- **Failed**: a check found a problem. Click **Failed checks** on its row to see what went wrong, and make a fresh backup.

A file that is gone from the disk or bucket doesn't stop the backup. Click **Warnings** on the archive's row to see which, and the archive still restores, without that file. A file that is there but can't be read does stop it, and the error names the file. A switched-off drive with such a file is left out whole, with a warning unless it is in an S3 bucket.

<div class="eigen-callout">

A backup file holds everything in that account, including its storage credentials. Treat it as a secret: keep any copy somewhere safe and encrypted, and delete it once you are done with it.

</div>

::: video src="/data/about/media/admin-backup" caption="A member's backup created and verified, then deleted again."
:::

## Download or verify an archive

Click **⋮** on an archive's row and then **Download** to save it to your computer.

Every backup is checked once when it is made. To check an archive again, click **⋮** on its row and then **Verify again**. See [What a backup contains](/support/admin/backup-contents).

## Upload an archive

The owner can bring in a backup file from another machine.

1. Under **Backups**, click **Upload backup**.
2. Choose the archive file.
3. Click **Verify** on its row.

For a file larger than about 1 GB, whoever runs the server copies it into `backups/` in the install folder and gives it to user 1000 (`sudo chown 1000:1000 backups/<file>`). It appears in the list as **Not verified**: click **Verify** before you restore from it. A backup of the whole server holds an archive of every user and team, which whoever runs the server can [copy into the backups folder](/support/self-hosting/back-up-and-restore#restore-one-user-or-team-from-a-server-backup).

## Delete an archive

Click **⋮** on an archive's row and then **Delete**, and confirm. This removes the file for good.

To put an account back from an archive, see [Restore a user or team](/support/admin/restore-home).
