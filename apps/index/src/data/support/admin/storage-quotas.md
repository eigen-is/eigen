---
title: "Set storage quotas and the default storage type"
description: "Set storage limits for the whole server, choose where new users' files are stored, and raise those limits for specific teams."
type: how-to
tags: [admin, quotas, storage, settings]
related: [admin/server-settings, admin/teams]
order: 60
updated: 2026-12-14
---

Storage quotas set how much space each user can use. The server owner sets the defaults for everyone on the [**Settings**](/admin/settings) page, and a team's settings can raise them for its members.

## Set server-wide quotas

1. Sign in as the server owner, open [Admin](/admin), and click **Settings** in the sidebar.
2. Under **Storage quotas**, change the fields you need:
   - **Mail, Contacts & Calendar (MB)**: the combined limit for each user's email, contacts, and calendars. On a server without mailboxes, it is **Contacts & Calendar (MB)**.
   - **Default mount (MB)**: the limit for each user's primary Drive.
   - **Max upload (MB)**: the largest single file a user can upload.
   - **Trash retention (days)**: how long deleted files stay in the Trash. 0 keeps them until the Trash is emptied.
3. Click **Save**.

A raised **Default mount (MB)** reaches every user's drive right away. A lowered one shrinks no one.

## Set the default storage type for new users

**Storage type**, under **Defaults** on the same page, is where new users' Drive files are written. It applies to users who haven't signed in yet, and moves no one's files.

1. In [Admin Settings](/admin/settings), scroll to **Defaults**.
2. Open **Storage type** and choose one:
   - **Local (full names)**: on the server's disk, under each file's own name.
   - **Local (ID-based)**: on the server's disk, under internal identifiers.
   - **S3 bucket**: in an S3-compatible bucket.
3. For **S3 bucket**, fill in the **S3 configuration** fields and click **Test connection**. Then make the bucket safe: see [Make an S3 bucket safe for Eigen](/support/admin/s3-bucket-safety).
4. Click **Save**.

## Override quotas for a team

Give the members of one team more space, and keep the defaults for everyone else.

1. Open [Admin](/admin), click **Teams** in the sidebar, and click the team.
2. Click **Edit** at the top of the detail panel.
3. Under **Quota overrides**, enter a value in **Mail, Contacts & Calendar (MB)**, **Default mount (MB)**, or both. Leave a field empty to keep the server default.
4. Click **Save**.

The override applies to everyone in the team, now and later. The team's own calendar and mailbox share the server default. A member of several teams gets the highest limit. Clear the field and save to return them to the server defaults.
