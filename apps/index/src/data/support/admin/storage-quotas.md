---
title: "Set storage quotas and the default storage type"
description: "Set storage limits for the whole server, choose where new users' files are stored, and raise those limits for specific teams."
type: how-to
tags: [admin, quotas, storage, settings]
related: [admin/server-settings, admin/teams]
order: 60
updated: 2026-12-10
---

Storage quotas control how much space each user and team can use. You set server-wide defaults on the [**Settings**](/admin/settings) page, and you can raise those defaults for specific teams without changing the server-wide values. Only the server owner can access the **Settings** page.

## Set server-wide quotas

1. Sign in to Eigen as the server owner and open [Admin](/admin).
2. In the sidebar, click **Settings**.
3. Under **Storage quotas**, update the fields you want to change:
   - **Mail, Contacts & Calendar (MB)**: the combined storage limit for each user's email, contacts, and calendars. On a server without mailboxes, this field is **Contacts & Calendar (MB)**.
   - **Default mount (MB)**: the storage limit for each user's primary Drive.
   - **Max upload (MB)**: the largest single file any user can upload, at most 1023 MB.
   - **Trash retention (days)**: how long deleted files stay in the Trash before they are permanently removed. Set it to 0 to keep them until the Trash is emptied.
4. Click **Save**, or press Enter in a field.

The **Save** and **Reset** buttons appear only when you have unsaved changes. Click **Reset** to discard changes you have not yet saved.

<div class="eigen-callout">

These limits apply to all users by default. A raised **Default mount (MB)** applies to every user's drive right away. A lowered one shrinks no one: a user's drive keeps at least the limit it was created with. A user in a team with a higher override gets the higher limit. A user in multiple teams with different overrides gets the highest limit across all their teams.

</div>

## Set the default storage type for new users

The **Storage type** setting under **Defaults** on the same **Settings** page controls where new users' Drive files are written. Eigen sets it the first time a new user's workspace opens, usually at their first sign-in. Changing it moves no one's files and reaches only users who have not signed in yet.

1. In [Admin Settings](/admin/settings), scroll to **Defaults**.
2. Open the **Storage type** dropdown and choose one of the following:
   - **Local (ID-based)**: files are stored on disk using internal identifiers rather than names.
   - **Local (full names)**: files are stored on the server's local disk using their original filenames.
   - **S3 bucket**: files are stored in an S3-compatible object storage bucket.
3. If you select **S3 bucket**, fill in the **S3 configuration** fields (endpoint, bucket, prefix, region, access key ID, and secret access key) and click **Test connection** to verify the credentials before saving. Once saved, the secret access key is never shown again: leave its field empty to keep it, and type it again if you change the endpoint, bucket, prefix or access key ID.
4. Click **Save**.

## Override quotas for a team

You can raise the **Mail, Contacts & Calendar (MB)** and **Default mount (MB)** limits above the server default for everyone in a specific team. This lets you give certain groups more space without changing the server-wide defaults for everyone else.

1. Open [Admin](/admin), click **Teams** in the sidebar, and click the team in the list.
2. Click **Edit** at the top of the detail panel.
3. Scroll to **Quota overrides**.
4. Enter a value in **Mail, Contacts & Calendar (MB)** or **Default mount (MB)** (or both), of at least 10 MB. Leave a field empty to keep the server default for that quota type.
5. Click **Save**.

The override applies to all current and future members of that team. If you later remove the override by clearing the field and saving, those members return to the server-wide defaults.
