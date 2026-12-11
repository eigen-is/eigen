---
title: "Enable and configure guest access"
description: "Control how external people sign in to view shared files, set how long inactive guest accounts are kept, and review current guests."
type: how-to
tags: [admin, guests, sharing, access]
related: [admin/get-started, drive/share-a-file]
order: 50
updated: 2026-12-11
---

Guest access lets people outside your organization view files you have shared with them. Guests sign in with a one-time code sent to their email address, not a password, so they do not need a full account on your server.

## How guest access works

When you share a file or folder with an email address that isn't on your mail domain, Eigen adds that email to the share. An address on your mail domain is never a guest: it needs a member account first. Neither is an address on a domain verified for [single sign-on](/support/admin/single-sign-on#guests-on-the-domain). The next time that person visits your Eigen server and enters their email address, Eigen sends a six-digit code to their inbox. They enter the code to sign in and see only the content shared with them.

A code works for 15 minutes. If a guest asks for another code, only the newest one works. A mistyped code can be entered again.

Guest accounts are separate from member accounts. They cannot access any app, setting, or file that has not been explicitly shared with them.

A guest you give edit access works on the file like anyone else. They can't share it with more people, and the **File** menu offers them no **Email collaborators**.

## Configure guest access settings

The guest access settings are only visible to the server **Owner**. Admins cannot see this section.

1. Open [**Guest access**](/admin/guest-settings) in Admin.
2. Adjust the settings as needed and click **Save**.

### Allow open guest signup

When **Allow open guest signup** is on (the default), anyone can enter their email address and request a sign-in code, even before anything has been shared with them. They will be able to sign in, though they will see an empty workspace until you share something.

Turn this off if you want to restrict sign-in codes to email addresses that already have a pending share. With open signup off, someone whose email is not in any share gets an error when they request a code.

### Allow public links

When **Allow public links** is on (the default), people on your server can choose **Anyone with the link** in a **Share** dialog. Anyone who has such a link can then view the file, folder or document without an account and without signing in ([Share with a public link](/support/drive/share-with-a-public-link)).

Turn it off and nobody can make a new public link. Every link already made stops working too, for people who aren't signed in and for signed-in people who weren't added to the item. Turn it on again and those links open the same items once more. A demo server never allows public links.

### Days of inactivity before deletion

Once a day, Eigen removes guest accounts that have not been active for longer than this many days. The default is 7. You can set any value from 1 to 365.

This removes the guest account, but the share stays. If the same person signs in again later, they get their access back. A guest you [deactivated](/support/admin/manage-members#deactivate-a-member) is never removed this way.

## Review and remove guest accounts

The [**Guests**](/admin/guests) page lists all current guest accounts in the same table as the **Users** page, with each guest's name, email address, and when they were last active. You can search by name or email address, and click a column header to sort by it.

Click a guest to open their detail panel, which shows when they were last active and when they joined. To remove a guest immediately, click **Delete user** at the bottom of the panel and confirm the deletion. This removes the account, not the share, so if you shared something with that person before, they could sign in again and their access would be restored. To keep a guest out, [deactivate them](/support/admin/manage-members#deactivate-a-member) from the same panel instead.

## Email notifications for guests

When you share a file with a guest's email address, Eigen can send them a notification email. You control this from [**Settings**](/admin/settings), under **Email notifications**, using the **Email guests when added to share** toggle.

This is on by default. A guest rarely has Eigen open, and one who never signed in has no bell, so turning it off means they may not know a file has been shared with them unless you tell them yourself.

The **Email guests when assigned a comment or card** toggle, also on by default, does the same when someone assigns a guest a comment or card.
