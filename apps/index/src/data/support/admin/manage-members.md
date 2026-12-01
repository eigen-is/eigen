---
title: "Add and manage members"
description: "Create a new user account, change a member's role, reset their password, or remove them from your Eigen server."
type: how-to
tags: [admin, members, users, roles, password]
related: [admin/teams, admin/guests]
order: 20
updated: 2026-11-30
---

Members are the people with full accounts on your Eigen server. You manage them from the [**Users**](/admin/users) page in Admin. You need an admin or owner role to do any of this.

::: video src="/data/about/media/admin-hero" caption="The list of users, one member's details, then a team with its drive and its members."
:::

## Add a member

1. Open [**Users**](/admin/users) in Admin.
2. Click the **+** button in the toolbar.
3. Fill in the **Name** and **Username** fields. The username becomes the person's email address on your mail domain. A random **Password** is pre-filled; you can replace it with your own of at least 8 characters, and the copy button next to it copies it. A field that is empty or wrong says so under it when you click **Create**, and nothing is created until you fix it.
4. Set the **Role**: **Member** for a regular account, or **Admin** to give the person admin access.
5. Click **Create**.

The account is ready immediately. The new member joins the [team](/support/admin/teams) named after your organization, if your server has one, and gets what was shared with that team. Share the email address and the temporary password with the new person so they can sign in. They can change their password after logging in.

## Change a member's role

1. On the [**Users**](/admin/users) page, click the person's name to open their detail panel.
2. Under **Role**, open the dropdown and choose **Admin** or **Member**.
3. Click **Save**.

The change takes effect straight away. Owners cannot have their role changed this way.

## Reset a member's password

You can set a new password for any non-owner member, for example if they are locked out.

1. Click the member's name to open their detail panel.
2. Click the key icon in the toolbar to open **Reset password for [name]**.
3. A new password is pre-filled. You can replace it with your own if you prefer, and the copy button next to it copies it. A password shorter than 8 characters says so under the field, and nothing changes until it is long enough.
4. Click **Reset password**.

The dialog generates a random password. The reset signs the person out on every device, and their [app passwords](/support/connect/app-passwords) stop working, so they add new ones in their mail, calendar and file apps. Share the new password with them securely. They can change it themselves from [Security settings](/space/security/password) after signing in.

Only the owner can reset the owner's password here. Whoever runs the server can also reset it with `./eigen reset-password` and the owner's address: see [Reset a password from the server](/support/self-hosting/reset-a-password).

## Remove a member

<div class="eigen-callout">

Deleting a user permanently removes their account, files, emails, contacts, and calendars, including their files in an S3 bucket and the [safety copies](/support/admin/restore-home) of their account. This cannot be undone.

</div>

1. Click the member's name to open their detail panel.
2. Scroll to the **Danger zone** section at the bottom.
3. Click **Delete user**.
4. Read the confirmation and click to confirm.

The account and all associated data are deleted. Owners cannot be removed this way.

Where the person still appears, such as in a share list, a chat, or an event's guest list, they show as their name followed by **(deleted)**. A member deleted before Eigen 0.5.0 shows as **Deleted account** in a file's history, and as their email address in older chats and comments. If you later create an account with the same address, it is a new person: it gets none of the old account's shares, chats, or invitations.
