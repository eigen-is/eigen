---
title: "Restore a user or team from a backup"
description: "Replace one user's or team's account with an earlier backup archive in Admin, and keep the current state as a safety copy."
type: how-to
category: Backups
tags: [admin, backup, restore, server]
related: [admin/back-up-home, admin/backup-contents]
order: 91
updated: 2026-12-13
---

Put one user's or team's account back to the state in a backup archive. Eigen checks the archive first, then replaces the account from it, and keeps the current state as a safety copy, so nothing is thrown away. Admins can do this, and only the owner can restore the owner's account.

An archive restores only the account it was made from, even when it comes from another server. To bring one over, see [Back up a user or team](/support/admin/back-up-home).

## Restore an account

1. Open [Admin](/admin), and pick the user under **Users** or the team under **Teams**.
2. In the detail panel, scroll to the **Backup** section.
3. Hover over the archive's row and click **Restore** (the circular arrow icon).
4. Read the **Restore this account** dialog and click **Restore**.

The section shows **Restoring account** while it runs, then **Account restored**. If the check fails, or the disk has no room to unpack the archive, the restore stops and the account stays exactly as it was.

An archive that failed its check, or that holds only part of the account, has no **Restore** button: its row says why. An archive copied in by hand says **Verify first**: click **Verify**.

## What people see while it runs

The account keeps working while Eigen checks the archive. It is unavailable only at the end, usually for a few seconds, while the archive takes its place:

- Anyone using the account sees a "Restore in progress" message. Nobody is signed out.
- Every open Eigen tab of the account reloads once the restore is done, to show the restored content. For a team, that goes for every member's tabs.
- Mail apps connected to the account reconnect on their own afterwards. New mail waits on the server and arrives in the restored account.

## Safety copies and undoing a restore

Every restore keeps the account as it stood beforehand, under **Safety copies** in the same **Backup** section:

- **The account before a restore** is the account as it was right before you restored it.
- **A restore that did not finish** is the leftover of an interrupted restore. You can only delete it.

To undo a restore, hover over the matching **The account before a restore** row and click **Restore this copy**. The account goes back, and its current state becomes a new safety copy.

Each safety copy is a full second copy of the account on disk. Click **Delete safety copy** once you are sure you no longer need it.
