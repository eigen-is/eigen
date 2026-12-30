---
title: "Why an email will not send"
description: "Fix the common reasons a message won't send: a missing recipient, a rejected message, or an attachment that is too large or over your storage limit."
type: troubleshooting
category: Troubleshooting
tags: [mail, sending, attachments, errors, troubleshooting]
related: [mail/compose-and-send, mail/attach-files]
order: 200
updated: 2026-12-30
---

When a message doesn't go, Mail tells you why, under a field or in a short message at the bottom of the window. A message that fails to send stays in your **Drafts** folder, so you can fix the problem and try again.

## "Add at least one recipient"

**The To field is empty.** Add an address in **To** and click **Send** again.

## "Add a subject or a message"

**The subject and the message are both empty.** Add a subject or write something, then send. With a message but no subject, Mail asks **Send without subject?** instead. Click **Send** to send it anyway.

## The message could not be sent

**The server turned the message down.** If it refused every recipient, the message at the bottom names them, such as **Delivery to alice@example.com failed**. An address on your own domain is refused the moment you send when it doesn't exist, often a typo, or when that person's account is deactivated. Check the addresses and send again from **Drafts**.

If you see **Failed to send email**, the server couldn't take the message at all. If that keeps happening for everyone you write to, contact whoever runs your Eigen server.

## "This draft no longer has…"

**A file was removed from the draft while you had it open**, for example by a colleague in a [team mailbox](/support/mail/team-mailbox), or in another tab or mail app. Nothing was sent. Attach the file again, or click **Send** again to send the email without it.

## "You can't write from…"

**The address in From is one you can't send from**, often an alias of a [team mailbox](/support/mail/team-mailbox) that an admin removed after you started the draft. Nothing was sent. Pick another address in **From** and click **Send** again.

## It reached some people but not others

**The message went out, and some addresses were refused.** It counts as sent, so it moves to **Sent**, and the message at the bottom names the refused addresses. Check them for typos and for colleagues who have left, then open the email in **Sent** and forward it to the people who missed it.

## An attachment is too large

**The file is over the size limit**, and Mail shows **Upload too large**. An attachment can be at most 25 MB, and less when your storage is nearly full. To send a bigger file, share it from Drive instead:

1. Upload the file to Drive, or find it there.
2. [Share it](/support/drive/share-a-file) and copy the link.
3. Paste the link into your message.

## Your mail storage is full

**Adding an attachment fails** with **Not enough storage left**. Your mail, contacts, and calendar share one storage limit. When it is nearly full, a **Storage** bar at the bottom of the sidebar in Mail shows how much you have used. Empty your **Trash** and **Spam** folders, or delete old messages with large attachments, then try again.
