---
title: "Add and manage members"
description: "Create a new user account, change a member's role, reset their password, remove their two-factor authentication, sign them out everywhere, deactivate them, allow single sign-on, or remove them from your Eigen server."
type: how-to
tags: [admin, members, users, roles, password, two-factor, sessions, deactivate]
related: [admin/teams, admin/guests]
order: 20
updated: 2026-12-29
---

Members are the people with full accounts on your Eigen server. You manage them from the [**Users**](/admin/users) page in Admin, as an admin or the owner. Most of what you do starts in a member's detail panel: click their name to open it.

::: video src="/data/about/media/admin-hero" caption="The list of users, one member's details, then a team with its drive and its members."
:::

## Add a member

1. On the [**Users**](/admin/users) page, click the **+** button in the toolbar.
2. Fill in **Name**, up to 100 characters, and **Username**. The username becomes the person's email address on your mail domain.
3. A random **Password** is filled in. Keep it, or type your own of at least 8 characters.
4. Set the **Role**: **Member**, or **Admin** to give the person admin access.
5. Click **Create**.

The account is ready straight away. Send the person their address and the password, and they can change the password after they sign in. The new member joins the [team](/support/admin/teams) named after your organization, if your server has one.

On a server with single sign-on, you can also add someone who signs in with SSO only: see [Add a member who signs in with SSO](/support/admin/single-sign-on#add-a-member-who-signs-in-with-sso).

## Change a member's role

1. In the member's detail panel, click **Edit**.
2. Under **Role**, choose **Admin** or **Member**.
3. Click **Save**.

Admins always sign in with a password. So when you make an admin of someone who signs in with SSO or has no password yet, **Save** opens **Make [name] an admin** with a new password filled in. Click **Make admin** and share the password with them securely. Like a password reset, this signs them out everywhere and their app passwords stop working.

## Reset a member's password

When a member is locked out, give them a new password.

1. In the member's detail panel, under **Sign-in**, click **Reset password**.
2. A new password is filled in. Keep it, or type your own.
3. Click **Reset password**.

The reset signs the person out on every device, and their [app passwords](/support/connect/app-passwords) stop working, so they make new ones for their mail, calendar, and file apps. Share the new password with them securely. They can change it in [Security settings](/space/security/password).

Only the owner can reset the owner's password here. Whoever runs the server can also reset it: see [Reset a password from the server](/support/self-hosting/reset-a-password).

## Remove two-factor authentication

When a member has lost both their authenticator app and their recovery codes, turn off their two-factor authentication (2FA) so they can sign in again. The **2FA** column on the [**Users**](/admin/users) page shows who has it on.

1. In the member's detail panel, click **Edit**.
2. In the **Two-factor** row, click **Remove 2FA**.
3. Click **Remove 2FA** to confirm. It takes effect at once.

The person now signs in with their password alone and can set up 2FA again. If your server [requires 2FA](/support/admin/server-settings#sign-in), Eigen asks them to set it up before they can go on. Eigen emails them who removed it and when.

If the lost phone was signed in to Eigen, [reset their password](#reset-a-members-password) as well, or [sign them out everywhere](#sign-a-member-out-everywhere) to keep their password.

You can remove 2FA for members only. An admin or the owner who is locked out gets help from whoever runs the server: see [Reset a password from the server](/support/self-hosting/reset-a-password#remove-two-factor-authentication).

## Sign a member out everywhere

When a member loses a phone or laptop, end every session they have, and keep their password.

1. In the member's detail panel, under **Sign-in**, click **Sign out everywhere**.
2. Click **Sign out everywhere** to confirm.

The person is signed out in every browser, and their [app passwords](/support/connect/app-passwords) stop working. Their password, 2FA, and single sign-on stay as they are, so they can sign in to Eigen in a browser again. Their mail, calendar, and file apps need a new app password. To keep them out, [deactivate them](#deactivate-a-member) instead.

## Deactivate a member

When someone leaves, or has to stay out for a while, lock them out and keep their account.

1. In the member's detail panel, scroll to **Danger zone** and click **Deactivate**.
2. Click **Deactivate** to confirm.

The person is signed out everywhere and locked out of every way to sign in, app passwords included. Their files, mail, and calendars stay. When your server hosts their mail, new mail to their address is refused until you reactivate them, and the sender gets an error. Refused mail doesn't arrive later. Their copy of a [team's mail](/support/admin/teams#give-a-team-a-mail-address) still arrives, so when someone has left for good, also [remove them from their teams](/support/admin/teams#remove-a-member-from-a-team). The list shows their name struck through.

To let them back in, click **Edit** in their detail panel, then **Reactivate** beside the **Deactivated** date, and confirm.

When your login system [adds and removes people in Eigen](/support/self-hosting/add-and-remove-people-with-scim), it deactivates the people you disable there on its own. Not every login system does so for people you delete there, so disable them first. Bringing them back is still **Reactivate** in Admin.

You can deactivate a [guest](/support/admin/guests) the same way.

## Allow single sign-on

Once the owner has [set up single sign-on](/support/admin/single-sign-on) for a domain, members with an address on that domain get a **Single sign-on** row in their detail panel. It says **Not allowed**, **Allowed**, or **Signs in with SSO**.

To allow one member, click **Edit** in their detail panel, then **Allow SSO**, and confirm with **Allow**. Their first SSO sign-in then opens the account they already have, removes its password and two-factor, and signs out their other browsers. Their app passwords keep working. To allow every such member at once, click **Allow SSO for everyone** in the toolbar of the [**Users**](/admin/users) page.

<div class="eigen-callout">

Before you allow someone, make sure the account is really theirs. SSO lets them into everything in the account. If you're not sure who knows its password, [reset the password](#reset-a-members-password) first, then allow SSO.

</div>

To end a member's SSO sign-in, [reset their password](#reset-a-members-password). To keep someone out for good, remove them at your login system as well. When your login system [adds and removes people in Eigen](/support/self-hosting/add-and-remove-people-with-scim), disabling them there is enough: it deactivates them in Eigen.

## Remove a member

<div class="eigen-callout">

Deleting a user permanently removes their account, files, emails, contacts, and calendars, including their files in an S3 bucket and the [safety copies](/support/admin/restore-home) of their account. This cannot be undone.

</div>

1. In the member's detail panel, scroll to **Danger zone**.
2. Click **Delete user**, read the confirmation, and confirm.

To lock someone out and keep their data, [deactivate them](#deactivate-a-member) instead. Someone who signs in with [SSO](#allow-single-sign-on) gets a new account at their next SSO sign-in, so remove them at your login system as well. When your login system [adds and removes people in Eigen](/support/self-hosting/add-and-remove-people-with-scim), it makes a new account too the next time it sends them to Eigen, so take them out of Eigen's application there before you delete them.

Where the person still appears, such as in a share list or a chat, they show as their name followed by **(deleted)**.
