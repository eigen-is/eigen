---
title: "Server settings"
description: "A reference for the Settings page in Admin, covering your organization name, the server status, the sender of Eigen's mail, storage quotas, default storage type, required two-factor authentication, the security log, and email notifications."
type: reference
tags: [admin, settings, quotas, storage, notifications, mail, security, two-factor]
related: [admin/get-started, admin/storage-quotas, admin/security-log, self-hosting/back-up-and-restore, admin/landing-page-buttons]
order: 80
updated: 2026-12-24
---

The **Settings** page in Admin is where the server owner sets up the organization, mail, storage, sign-in, the security log, and notifications. Only the owner sees it: go to [Admin](/admin) and click **Settings** under **Server** in the sidebar.

Backups of the whole server and the landing page have pages of their own next to it, **Backups** and **Landing page**. See [Back up and restore the whole server](/support/self-hosting/back-up-and-restore) and [Add your own buttons to the landing page](/support/admin/landing-page-buttons).

Your changes count once you click **Save** at the bottom of the page. **Reset** throws away every unsaved change.

## General

**Organization name** is the name people see in Eigen and in the mail it sends.

::: grid columns="1"
![The top of Settings: the organization name, the web address and the server](/data/about/media/admin-still-settings.webp)
:::

## Server

This section shows how the server was set up and how it is doing.

| Row | What it shows |
|---|---|
| **Web address** | The address people open Eigen at, set at first setup |
| **Mail domain** | What comes after the `@` in everyone's address, set at first setup |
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

## Sign-in

**Require two-factor authentication** makes everyone who signs in with a password set up [two-factor authentication](/support/account/two-factor) (2FA) before they can use Eigen. It is off by default. Set up 2FA for your own account first: until then, this row shows **Set up two-factor authentication** in place of the switch.

- It also counts for people who are signed in now. Nobody is signed out, but Eigen opens only the setup for them until it is done.
- Guests and people who sign in with [SSO](/support/account/sign-in-with-sso) are not asked.
- Mail, calendar, and file apps that are already connected keep working.

The **2FA** column on the [**Users**](/admin/users) page shows who still has to set it up. Until someone has done so, their password alone is enough to do it, so ask people to set it up soon.

## Security log

**Days to keep the security log** sets how long Eigen keeps the [security log](/support/admin/security-log): from 30 to 365 days, 90 by default. Eigen keeps today and that many whole days before it, and deletes older days at its next daily cleanup. Backups keep their own copy.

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
