---
title: "Add and manage members"
description: "Create a new user account, change a member's role, reset their password, remove their two-factor authentication, sign them out everywhere, deactivate them, allow single sign-on, or remove them from your Eigen server."
type: how-to
tags: [admin, members, users, roles, password, two-factor, sessions, deactivate]
related: [admin/teams, admin/guests]
order: 20
updated: 2026-12-12
---

Members are the people with full accounts on your Eigen server. You manage them from the [**Users**](/admin/users) page in Admin. You need an admin or owner role to do any of this.

::: video src="/data/about/media/admin-hero" caption="The list of users, one member's details, then a team with its drive and its members."
:::

## Add a member

1. Open [**Users**](/admin/users) in Admin.
2. Click the **+** button in the toolbar.
3. Fill in the **Name** and **Username** fields. The username becomes the person's email address on your mail domain. A random **Password** is pre-filled; you can replace it with your own of at least 8 characters, and the copy button next to it copies it. On a server with single sign-on, the field is called **Username or email**, and you can type a whole address on a verified domain instead. When your mail domain is itself a verified domain, **Signs in with SSO only** is on for a new member and the dialog shows no password field. See [Add a member who signs in with SSO](/support/admin/single-sign-on#add-a-member-who-signs-in-with-sso). A field that is empty or wrong says so under it when you click **Create**, and nothing is created until you fix it.
4. Set the **Role**: **Member** for a regular account, or **Admin** to give the person admin access.
5. Click **Create**.

The account is ready immediately. The new member joins the [team](/support/admin/teams) named after your organization, if your server has one, and gets what was shared with that team. Share the email address and the temporary password with the new person so they can sign in. They can change their password after logging in.

## Change a member's role

1. On the [**Users**](/admin/users) page, click the person's name to open their detail panel.
2. Click **Edit** at the top of the detail panel.
3. Under **Role**, open the dropdown and choose **Admin** or **Member**.
4. Click **Save**.

The change takes effect straight away. **Cancel** closes the form and keeps the role as it was. Owners cannot have their role changed this way.

Admins always sign in with a password. So when the member signs in with SSO or has no password yet, **Save** opens **Make [name] an admin** instead, with a new password filled in. Copy it or type your own, click **Make admin**, and share the password with them securely. Like a password reset, this signs them out everywhere and their app passwords stop working. From then on they sign in with this password. A member who already has a password and doesn't sign in with SSO is made an admin with no password prompt.

## Reset a member's password

You can set a new password for any non-owner member, for example if they are locked out.

1. Click the member's name to open their detail panel.
2. Under **Sign-in**, click **Reset password** to open **Reset password for [name]**.
3. A new password is pre-filled. You can replace it with your own if you prefer, and the copy button next to it copies it. A password shorter than 8 characters says so under the field, and nothing changes until it is long enough.
4. Click **Reset password**.

The dialog generates a random password. The reset signs the person out on every device, their [app passwords](/support/connect/app-passwords) stop working, and mail apps that are connected are disconnected at once. So they add new app passwords in their mail, calendar, and file apps. Every browser where they ticked **Trust this device** asks for their 2FA code again. Share the new password with them securely. They can change it themselves from [Security settings](/space/security/password) after signing in.

Only the owner can reset the owner's password here. Whoever runs the server can also reset it with `./eigen reset-password` and the owner's address: see [Reset a password from the server](/support/self-hosting/reset-a-password).

## Remove two-factor authentication

When a member has lost both their authenticator app and their recovery codes, you can turn off their two-factor authentication (2FA) so they can sign in again.

The **2FA** column on the [**Users**](/admin/users) page shows a check for everyone who has 2FA on, and a dash for everyone who hasn't. It is about signing in with a password: someone who signs in with [SSO](#allow-single-sign-on) uses your login system's own 2FA, and a member who has no password in Eigen shows **SSO** there. Click **2FA** to sort everyone without it to the top. A member's detail panel says the same in its **Two-factor** row: **On**, **Off**, or **Through SSO**.

1. Click the member's name to open their detail panel.
2. Click **Edit** at the top of the detail panel.
3. In the **Two-factor** row, which says **On**, click **Remove 2FA** to open **Remove 2FA for [name]**. The button shows only for a member with 2FA on, never for an admin or the owner.
4. Click **Remove 2FA**. It takes effect at once, without the form's **Save**.

The person now signs in with their password alone and can set up 2FA again. They stay signed in where they are, and their [app passwords](/support/connect/app-passwords) keep working. Until they set up 2FA again, their mail, calendar, and file apps also accept their account password. Eigen sends them an email that says who removed it and when.

If the lost phone was also signed in to Eigen, [reset their password](#reset-a-members-password) as well, which signs them out everywhere. If their password wasn't saved on the phone, [sign them out everywhere](#sign-a-member-out-everywhere) instead, which keeps their password.

Any admin can remove 2FA for a member, but not for another admin or the owner. Everyone turns their own 2FA off in Space, which asks for their password: see [Turn off two-factor authentication](/support/account/two-factor#turn-off-two-factor-authentication). An admin or owner who is locked out gets help from whoever runs the server, who removes it with `./eigen reset-2fa` and their address: see [Reset a password from the server](/support/self-hosting/reset-a-password#remove-two-factor-authentication).

## Sign a member out everywhere

When a member loses a phone or laptop, you can end everything they're signed in with, without giving them a new password. When someone leaves, [deactivate them](#deactivate-a-member) instead, which also keeps their password from working.

1. Click the member's name to open their detail panel.
2. Under **Sign-in**, click **Sign out everywhere** to open **Sign out [name] everywhere**. It shows for everyone but the owner and yourself.
3. Click **Sign out everywhere**.

The person is signed out in every browser, their [app passwords](/support/connect/app-passwords) stop working, and mail apps that are connected are disconnected. Every browser where they ticked **Trust this device** asks for their 2FA code again. Their password, 2FA and single sign-on stay as they are.

What still lets them back in depends on how they sign in, and the confirmation says so:

- **With a password and no 2FA**: their password still works, in a browser and in their mail, calendar and file apps, until you [reset it](#reset-a-members-password).
- **With a password and 2FA**: they can sign back in with their password and 2FA code. Their mail, calendar and file apps stay out until they make a new app password.
- **With SSO**: your login system lets them back in until you remove them there.

You can sign out a [guest](/support/admin/guests) the same way. They sign in again with a code by email. Everyone signs out their own browsers in Space: see [See and sign out your browsers](/support/account/signed-in-browsers).

## Deactivate a member

When someone leaves, or has to stay out for a while, you can lock them out and keep their account as it is.

1. Click the member's name to open their detail panel.
2. Scroll to the **Danger zone** section at the bottom and click **Deactivate** to open **Deactivate [name]**. It shows for everyone but the owner and yourself.
3. Click **Deactivate**.

The person is signed out everywhere and can't sign in again: not with their password, not with single sign-on, and not from a mail, calendar or file app, with their password or an app password. Mail apps that are connected are disconnected. Their files, mail and calendars stay, and mail sent to them still arrives in their mailbox. Their detail panel shows **Deactivated** with the date, and the list shows their name struck through.

To let them back in, open their detail panel, click **Edit**, then click **Reactivate** beside the **Deactivated** date to open **Reactivate [name]**, and click **Reactivate**. They can sign in again as before.

A [password reset](#reset-a-members-password) while they are deactivated keeps them deactivated, but it still ends their single sign-on, deletes their app passwords and makes their trusted browsers ask for the 2FA code again. After you reactivate them, they sign in with the new password and make new app passwords, and an SSO member needs SSO allowed again. [Sign out everywhere](#sign-a-member-out-everywhere) deletes their app passwords too.

You can deactivate a [guest](/support/admin/guests) the same way. They can't sign in with a code by email until you reactivate them, and what was shared with them stays shared.

## Allow single sign-on

Once the owner has [set up single sign-on](/support/admin/single-sign-on) for a domain and verified it, members with an address on that domain who aren't an admin or the owner show a **Single sign-on** row in their detail panel. Single sign-on takes an address whose part before the @ uses only letters, digits, dots, hyphens and underscores, so a member with any other address, such as `jürgen@acme.com`, gets no row and signs in with their password:

- **Not allowed**: the member can't use SSO yet.
- **Allowed**: the member may use SSO and hasn't signed in with it yet.
- **Signs in with SSO**: the member has signed in with SSO. The list shows **SSO** beside their role.

To allow one member, click **Edit** at the top of their detail panel, then **Allow SSO** in the **Single sign-on** row. Confirm with **Allow**. Their first SSO sign-in then links to the account they already have.

To allow every such member at once, click the **Allow SSO for everyone** button in the toolbar of the [**Users**](/admin/users) page. It shows only while at least one member can be allowed. The confirmation names the member, or how many members it allows. Click **Allow**.

Before you allow someone, make sure the account is really theirs. SSO lets them into the account as it is, and its password, sessions and app passwords keep working for whoever already has them. If the account isn't the person's own, [delete it](#remove-a-member) instead. If you're not sure who knows its password, [reset the password](#reset-a-members-password) first, which signs everyone out, and then allow SSO.

There is no button to take this back. To end a member's SSO sign-in, [reset their password](#reset-a-members-password), which also takes their permission away. An admin can give it back, one by one or with **Allow SSO for everyone**, so to keep someone out for good, remove them at your login system as well.

## Remove a member

<div class="eigen-callout">

Deleting a user permanently removes their account, files, emails, contacts, and calendars, including their files in an S3 bucket and the [safety copies](/support/admin/restore-home) of their account. This cannot be undone.

</div>

1. Click the member's name to open their detail panel.
2. Scroll to the **Danger zone** section at the bottom.
3. Click **Delete user**.
4. Read the confirmation and click to confirm.

The account and all associated data are deleted. The owner's account and your own can't be removed this way.

Deleting doesn't keep out someone who can sign in with [SSO](#allow-single-sign-on): their next SSO sign-in makes a new account. Remove them at your login system as well. To lock someone out and keep their account and data, [deactivate them](#deactivate-a-member) instead.

Where the person still appears, such as in a share list, a chat, or an event's guest list, they show as their name followed by **(deleted)**. A member deleted before Eigen 0.5.0 shows as **Deleted account** in a file's history, and as their email address in older chats and comments. If you later create an account with the same address, it is a new person: it gets none of the old account's shares, chats, or invitations.
