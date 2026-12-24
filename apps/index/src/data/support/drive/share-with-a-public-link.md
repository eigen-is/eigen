---
title: "Share with a public link"
description: "Let anyone who has the link view a file, a folder or a document, with no account and no sign-in."
type: how-to
category: Sharing
tags: [drive, sharing, permissions, public-link]
related: [drive/share-a-file, getting-started/how-sharing-works, admin/guests]
order: 25
updated: 2026-12-23
---

A public link lets anyone who has it view a file, a folder or a document, without an account and without signing in. Use it for a link on a website, in a newsletter or in a group chat, where you can't name the readers.

## Turn on a public link

1. Open the **Share** dialog for the file, folder or document, as in [Share a file or folder](/support/drive/share-a-file).
2. Under **General access**, choose **Anyone with the link**. The line under it reads "Anyone on the internet with the link can view".
3. Click **Copy link** next to **People with access**.
4. Click **Save**, and send the link to whoever you like.

::: grid columns="1"
![The Share dialog with General access set to Anyone with the link, and the line "Anyone on the internet with the link can view" under it](/data/about/media/drive-still-public-link.webp)
:::

To change **General access**, you need to own the item, or be added to it by name as an editor, yourself or through a team.

## The link is the item's address

The link is the same address you see in the browser when you open the item, and it doesn't change. Anyone who has ever seen it can open the item for as long as it is public.

<div class="eigen-callout">

A public folder opens everything inside it, its subfolders included. The **Share** dialog of an item in it names the folder, such as "(inherited from /foldername)". Moving an item out of the folder closes the folder's link for it. A chat room in the folder still asks people to sign in.

</div>

## What someone with the link sees

Someone who opens the link without signing in can:

- Look at a file in its preview and download it.
- Browse a public folder, open what is in it, and download a folder in it or several files as one zip file.
- Read a document. In Docs they can also print it.
- See the comments on a document, with who wrote each one. Someone who commented as a guest is named by their email address.

The top bar has a **Log in** button that brings them back to the same item after they sign in.

::: grid columns="1"
![A document opened from a public link without signing in, read-only, with the log in button at the top right](/data/about/media/drive-still-public-visitor.webp)
:::

## Turn a public link off

Open the **Share** dialog, choose **Restricted** or **Anyone signed in with the link** under **General access**, and click **Save**. From then on the link opens nothing for someone who isn't signed in. Moving the item to the trash also closes the link.

An item in a public folder offers **Same as /foldername** instead of **Restricted**: it stays open until you change the folder's own **General access** or move the item out.

To close the link on a set day instead, give it an expiry date, as in [Give the link an expiry date](/support/drive/share-a-file#give-the-link-an-expiry-date).

The owner of your Eigen server can turn public links off for everyone. While they are off, a public link opens nothing, and the item's **Share** dialog says so. See [Enable and configure guest access](/support/admin/guests).
