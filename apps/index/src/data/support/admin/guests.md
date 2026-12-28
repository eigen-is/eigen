---
title: "Enable and configure guest access"
description: "Control how external people sign in to view shared files, set how long inactive guest accounts are kept, and review current guests."
type: how-to
tags: [admin, guests, sharing, access]
related: [admin/get-started, drive/share-a-file]
order: 50
updated: 2026-12-28
---

Guests are people outside your organization who see the files you share with them. They sign in with a code sent to their email address, so they need no full account on your server.

## How guest access works

When someone shares a file or folder with an email address outside your mail domain, that person becomes a guest. The next time they visit your Eigen server and enter their email address, Eigen sends them a code of six letters. They enter it to sign in, and see only what was shared with them. The code works for one hour. If the mail doesn't arrive, they click **Ask for a code again**, check the address and click **Send code**. Within the hour the new mail holds the same code, so either mail works.

An address on your mail domain needs a member account instead, and so does an address on a domain verified for [single sign-on](/support/admin/single-sign-on#guests-on-the-domain).

## Configure guest access

Only the server owner sees these settings.

1. Open [**Guest access**](/admin/guest-settings) in Admin.
2. Change the settings you need, and click **Save**.

**Allow open guest signup** is on by default: anyone can ask for a sign-in code, and sees an empty workspace until something is shared with them. Turn it off to send codes only to addresses that something was shared with.

**Allow public links** is on by default: people can choose **Anyone with the link** in a **Share** dialog, so anyone with the link can view the item without signing in. See [Share with a public link](/support/drive/share-with-a-public-link). Turn it off, and every public link stops working until you turn it on again.

**Days of inactivity before deletion** removes guest accounts that have been inactive this long. The default is 7. The share stays, so the person gets their access back if they sign in again.

## Review and remove guests

The [**Guests**](/admin/guests) page lists every guest account, with their name, email address, and when they were last active.

To remove a guest, click them, then click **Delete user** at the bottom of their detail panel and confirm. The share stays, so they could sign in again and get their access back. To keep a guest out, [deactivate them](/support/admin/manage-members#deactivate-a-member) instead.

## Email guests about shares

By default, Eigen emails a guest when something is shared with them. Since a guest rarely has Eigen open, this is often how they learn about it. You turn it off or on in [**Settings**](/admin/settings) under **Email notifications**, with **Email guests when added to share**. **Email guests when assigned a comment or card** does the same when a guest is assigned a comment or card.
