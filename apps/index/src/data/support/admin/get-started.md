---
title: "Set up your Eigen server"
description: "Run the first-time setup wizard to configure your organization, storage, and admin account before anyone can sign in."
type: overview
category: Basics
tags: [admin, setup, getting-started, configuration]
related: [admin/manage-members, admin/server-settings]
order: 10
updated: 2026-12-13
---

The setup wizard creates your admin account and gets the server ready for everyone else. It opens from the setup link that `./eigen setup` prints when it finishes.

## The setup wizard

Open the setup link in a browser. You see the **Welcome to Eigen** screen with a short form.

The link works once, so nobody who finds your server before you can claim it. Lost it? Run `./eigen setup` again on your server, and it prints a fresh one.

### Server configuration

- **Organization name** is the name people see in Eigen and in the emails it sends.
- **Sender name** and **Sender address** are who Eigen's own emails come from. Leave **Sender name** empty to send as your organization name. Your mail relay must be allowed to send from the **Sender address**.
- **Storage type** is where Eigen stores files. **Local (full names)** keeps them on the server's disk under their own names, a good default. **Local (ID-based)** keeps them on disk under internal identifiers. **S3 bucket** keeps them in an S3-compatible bucket: fill in its fields and click **Test connection**.

You can change all of these later on the **Settings** page.

### Admin account

- **Full name** is your display name.
- **Username** is the first part of your admin address, on the mail domain you picked in `./eigen setup`. You sign in with this address. Use your own name, like `jane`: names like `admin` and `postmaster` are reserved.
- **Password** needs at least eight characters.

Click **Complete setup**. When you see **Setup complete!**, click **Go to login** and sign in.

## What you can do in Admin

Once you are signed in, Eigen opens the admin panel at [/admin](/admin). The sidebar holds:

- **Users**: add members and change their roles. See [Add and manage members](/support/admin/manage-members).
- **Teams**: group members to share with them all at once. See [Create and manage teams](/support/admin/teams).
- **Guests**: see the people outside your organization you shared files with.

A user's or team's detail pane also has a **Backup** section. See [Back up a user or team](/support/admin/back-up-home).

As the server owner, you also see:

- **Settings**: the organization name, the sender of Eigen's emails, storage, backups, and email notifications. See [Server settings](/support/admin/server-settings).
- **Onboarding**: the waitlist, the invite email, and the welcome email for new users.
- **Guest access**: how guests sign in and how long inactive guest accounts are kept. See [Enable and configure guest access](/support/admin/guests).
- **Single sign-on**: sign in through your organization's own login system. See [Set up single sign-on](/support/admin/single-sign-on).
- **Waitlist**: accept or reject sign-up requests, while the waitlist is on. See [Manage the waitlist](/support/admin/waitlist).
