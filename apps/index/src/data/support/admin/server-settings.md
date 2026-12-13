---
title: "Server settings"
description: "A reference for the Settings page in Admin, covering your organization name, the server status, the sender of Eigen's mail, storage quotas, default storage type, backups of the whole server, email notifications, and the landing page buttons."
type: reference
tags: [admin, settings, quotas, storage, notifications, mail, backup]
related: [admin/get-started, admin/storage-quotas, self-hosting/back-up-and-restore]
order: 80
updated: 2026-12-13
---

The **Settings** page in Admin is where the server owner sets up the organization, mail, storage, backups, and notifications. Only the owner sees it: go to [Admin](/admin) and click **Settings** in the sidebar.

The **Save** button appears at the bottom of the page once you change something. **Reset** throws away every unsaved change.

## General

**Organization name** is the name people see in Eigen and in the mail it sends. **Web address** and **Mail domain** were set when the server was first set up, and are shown here for reference.

::: grid columns="1"
![The top of Settings: the organization name, the web address and the server](/data/about/media/admin-still-settings.webp)
:::

## Server

This section shows how the server is doing.

| Row | What it shows |
|---|---|
| **Version** | The version of Eigen the server runs |
| **Mail** | Whether this server hosts mailboxes, sends its mail through your relay, or sends no email |
| **Disk** | How much disk space is free |
| **Certificate** | When the server's HTTPS certificate expires |

## Mail

The sender of the notifications, codes, and invitations Eigen sends. Leave a field empty to use the default.

| Field | What it controls | Default |
|---|---|---|
| **Sender name** | The name these emails come from | Your organization name |
| **Sender address** | The address these emails come from. Your mail relay must allow it. | `noreply@` your mail domain |
| **Relay sends as users** | Shows on a server without mailboxes that sends through a relay. Turn it on if your relay allows any address on your mail domain: mail someone causes, like a share notification, then comes from their own address. | Off |

**Send test mail** sends one email from you to you. Save your changes first, since the test uses the saved sender. If it fails, Eigen shows the relay's answer.

## Storage quotas

The default limits for every user. You can raise them for a team: see [Set storage quotas](/support/admin/storage-quotas).

| Field | What it controls | Default |
|---|---|---|
| **Mail, Contacts & Calendar (MB)** | Combined storage for a user's email, contacts, and calendars. **Contacts & Calendar (MB)** on a server without mailboxes. | 100 MB |
| **Default mount (MB)** | Storage for a user's primary Drive. A raised limit reaches every drive right away, a lowered one shrinks no one. | 500 MB |
| **Max upload (MB)** | Largest single file a user can upload | 35 MB |
| **Trash retention (days)** | How long deleted files stay in the Trash. 0 keeps them until the Trash is emptied. | 30 days |

## Defaults

**Storage type** is where new users' Drive files are written: **Local (full names)**, **Local (ID-based)**, or **S3 bucket**. It applies to users who haven't signed in yet, and moves no one's files.

For **S3 bucket**, fill in the **S3 configuration** form (**Endpoint**, **Bucket**, **Prefix**, **Region**, **Access key ID**, and **Secret access key**) and click **Test connection** before you save. The saved secret is never shown again: leave the field empty to keep it.

<div class="eigen-callout">

If the connection test reports that bucket versioning is off or suspended, click **Enable safe defaults** under **Bucket safety**. Without versioning, an overwritten file cannot be recovered. See [Make an S3 bucket safe for Eigen](/support/admin/s3-bucket-safety).

</div>

## Backups

A backup of the whole server: every user and team, and the server's own databases and settings. Backups are not encrypted. For how to use them, see [Back up and restore the whole server](/support/self-hosting/back-up-and-restore).

| Field | What it controls | Default |
|---|---|---|
| **Back up every night** | A Full backup once a day, at the time below | Off |
| **Time** | When the nightly backup starts, in your own time with UTC beside it | 02:00 UTC |
| **Nightly backups to keep** | How many good nightly backups stay on the server | 7 |
| **Include files in S3 buckets** | Shows when a drive is in an S3 bucket. On, the nightly backup copies those files too. Off, the bucket keeps them. | Off |
| **Upload to a backup bucket** | Sends each verified backup to a private S3 bucket used for nothing else. It shows the same S3 fields and **Test connection** as the storage type. | Off |
| **Backups to keep in the bucket** | How many nightly backups the bucket keeps | 30 |

When you save a new backup bucket, write its details down somewhere other than this server.

**Back up now** makes a backup straight away. Each backup in the list shows its date, why it was made, its size, and whether it verified and reached the bucket. Hover over a row to **Upload to the bucket** again or **Delete** it. A backup leaves the server by the bucket, or by a copy you make on the server.

## Email notifications

Whether Eigen sends an email for each kind of event. Everyone with an account gets the notification in Eigen either way.

| Toggle | What triggers the email | Default |
|---|---|---|
| **Email guests when added to share** | A guest is given access to a file or folder. This is often how a guest learns about it. | On |
| **Email users when added to share** | A user is given access to a file or folder | Off |
| **Email guests when assigned a comment or card** | A guest is assigned a comment or card | On |
| **Email users when assigned a comment or card** | A user is assigned a comment or card | Off |
| **Email users for calendar invites** | A user receives a calendar invitation | On |
| **Email owner on access request** | Someone clicks **Request access** on a file or folder. The email goes to its owner, or to the team that owns it. | On |

## Landing page

Your own buttons on the public landing page, each with a title and a web address. **Show install section** adds the one-line install command to the page. See [Add your own buttons to the landing page](/support/admin/landing-page-buttons).
