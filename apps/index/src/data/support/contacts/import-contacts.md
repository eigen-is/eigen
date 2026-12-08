---
title: "Import contacts from a vCard file"
description: "Bring contacts into Eigen from a .vcf file, either from your computer or from a file already in Drive."
type: how-to
category: Basics
tags: [contacts, import, vcard, vcf]
related: [contacts/export-contacts, contacts/get-started, connect/contacts-client, drive/preview-a-file]
order: 90
updated: 2026-12-03
---

Most address books can save contacts as a vCard file, which has the extension `.vcf`. Contacts reads those files, so you can bring people over from a phone, from another mail provider, or from a colleague who sent you a card.

## Import from the contact list

1. Open [Contacts](/contacts) and click **My contacts** in the sidebar.
2. Click the **⋮** button at the top of the list.
3. Click **Import contacts…**. The **Import contacts** dialog opens.
4. Pick the file in one of two ways:
   - Click **Upload from device**, then choose a `.vcf` file from your computer.
   - Or browse your Drive, click a `.vcf` file, and click **Import**.

A message tells you what happened, for example "Imported 12 contacts, skipped 3 duplicates". A contact counts as a duplicate when it is already in your address book, matched by its email address or by the vCard's own ID. Importing the same file again skips every contact you already have, those without an email address included. A contact you changed in the other app since then comes in as a new contact. A team's list has no **⋮** button, since its admin keeps the members.

## Import a file you already have in Eigen

You can import a `.vcf` file without opening Contacts.

1. Find the file in [Drive](/drive), or as an attachment on an email, a chat message, or a card.
2. In Drive, right-click the file or click its **⋮** button. For an attachment, right-click the chip, or press and hold it on a phone.
3. Click **Import to Contacts**.

To look inside the file first, select it and press **Space**. The [preview](/support/drive/preview-a-file) shows each contact as a card and has the same **Import to Contacts** button.

::: grid columns="1"
![A .vcf attachment open in the preview, with Import to Contacts at the bottom](/data/about/media/contacts-still-vcard.webp)
:::

## What comes across

Each card comes across whole, photo included, and categories become labels. Contact groups, the kind Apple Contacts creates, are skipped, since Contacts uses labels instead.

A contact you already have is skipped, never merged: one with the same email address, or one you exported from Eigen earlier. Nothing you already had is changed.

## If the import fails

A file over 20 MB or with more than 1,000 contacts is refused, so split it before you import. A file in an older encoding than UTF-8 is refused too: open it in a text editor and save it again as UTF-8. **Not a vCard file** means the file isn't a `.vcf` file, and **No contacts found in this file** means it held no contact Eigen could take.

Contacts share their storage with Mail. If it runs out part way through, the import stops and tells you how many contacts went in.
