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

The setup wizard creates your admin account and gets the server ready for everyone else. It opens from the setup link that `./eigen setup` prints when it finishes. This page walks you through what to expect.

## The setup wizard

Open the setup link in a browser. It looks like `https://eigen.example.com/admin/#setup=…`, and you will see the **Welcome to Eigen** screen. Fill in the form below to get started.

The link works once, so nobody who finds your server before you can claim it. Opening `/admin` without it shows **Open the setup link that ./eigen setup printed.** instead of the form. Lost the link? Run `./eigen setup` again on your server, and it prints a fresh one.

### Server configuration

**Organization name** is the display name for your organization. It appears in the interface and in emails sent to members.

**Sender name** and **Sender address** are who Eigen's own emails come from. Leave **Sender name** empty to send as your organization name, which the field shows in gray. **Sender address** starts as `noreply@` your mail domain. As the form says: "Notifications, codes and invitations are sent from this address. Your mail relay must be allowed to send from it." You can change both later on the **Settings** page.

**Storage type** controls where Eigen stores user files. Three options are available:

- **Local (full names)**: files are stored on the server's local disk using their original names. A good default for most self-hosted setups.
- **Local (ID-based)**: files are stored on disk using internal identifiers rather than names.
- **S3 bucket**: files are stored in an S3-compatible object storage bucket. If you choose this option, extra fields appear for the **Endpoint**, **Bucket**, **Prefix**, **Region**, **Access key ID**, and **Secret access key**. Click **Test connection**: setup completes only once the connection works.

### Admin account

**Full name** is the display name for your admin user account.

**Username** is the first part of your admin address. The suffix next to it (for example `@example.com`) is the mail domain you picked in `./eigen setup`. You sign in with this address. Role and system names, like `admin`, `root`, `support` and `postmaster`, are reserved, so use your own name, like `jane`.

**Password** must be at least eight characters.

### Completing setup

Click **Complete setup**. A field that is empty or wrong says so under it, and nothing is sent until you fix it. Eigen creates the organization and the admin account, then shows a **Setup complete!** confirmation. Click **Go to login** to reach the sign-in page.

## What you can do after signing in

Once you are signed in with your admin account, Eigen opens the admin panel at [/admin](/admin). The sidebar groups the main areas under **People**, **Security** and **Server**. Every admin sees:

- **Users**: view and manage all user accounts, add new users, and change roles.
- **Teams**: create groups of members to share content with whole teams at once.
- **Guests**: see external guest accounts that have been granted access to specific files.
- **Security log**: see who signed in, who failed to, and what changed about accounts, one day at a time. See [Read the security log](/support/admin/security-log).
- A user's or team's detail pane includes a **Backup** section. On the owner's account, only the owner sees it. See [Back up a user or team](/support/admin/back-up-home).

As the server owner, you also see:

- **Waitlist**, under **People**: if the waitlist is enabled, review and accept or reject applications here.
- **Single sign-on**, under **Security**: add your organization's login system for a domain and verify the domain. See [Set up single sign-on](/support/admin/single-sign-on).
- **Guest access**, under **Security**: control whether guests can sign in without a prior share, and how long inactive guest accounts are kept.
- **Settings**, under **Server**: rename the organization, check on the server, set the sender of Eigen's emails and send a test mail, and configure storage quotas, default storage type for new users, how long the security log is kept, and email notifications.
- **Backups**, under **Server**: back up the whole server every night or now, send each backup to a bucket off the server, and see the backups on the server. See [Back up and restore the whole server](/support/self-hosting/back-up-and-restore).
- **Landing page**, under **Server**: show the install command and add your own buttons on the public landing page. See [Add your own buttons to the landing page](/support/admin/landing-page-buttons).
- **Onboarding**, under **Server**: control the waitlist, the invite email, and the welcome email sent to new users.

See [Add and manage members](/support/admin/manage-members) to invite your first users, and [Server settings](/support/admin/server-settings) to adjust quotas and defaults.
