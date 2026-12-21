# Proposal: Filters for mail

This proposal lets a person say once where a kind of mail belongs, from a message they are looking at. New mail like it then goes there by itself.

**Status:** proposed. Step 1, making a folder in the web app, is built, with renaming and deleting one ([MAIL.md](../MAIL.md#the-web-app-makes-renames-and-deletes-folders-the-way-a-mail-app-does)); the filters are not. The owner chose the small version, its first route and the subscriptions file on 2026-12-18 ([§ What the owner decides](#what-the-owner-decides)). Asked for in [#77](https://github.com/eigen-is/eigen/issues/77). Mail is described in [MAIL.md](../MAIL.md).

> **TLDR:** A filter is one sentence: **mail from *this sender* goes to *this folder***. You make it from a message, and the dialog shows which mail in your Inbox it would have caught before you save. When two filters match, the newest wins unless an older one is more precise, so making a filter is also how you correct one. There are no and/or trees, no order to manage and no separate exceptions: "keep this in the Inbox" is a filter like any other. Only mail that lands in the Inbox notifies. Making a folder in the web app comes first, because without folders a filter has nowhere to send anything.

## What people like and miss

The evidence is thin in places, so each line says how far it goes.

- **Most people never make a filter.** In a [survey of 230 people](https://wise.vub.ac.be/sites/default/files/theses/ThesisAnishaSachdeva.pdf) (a master's thesis, recruited through social media), 88 didn't know filters exist and another 62 knew but had never made one. Of those 62, 24 said it takes too much time and 14 that it is too hard. Others feared mail in the wrong folder.
- **The pattern is obvious, the form is the work.** "Adding a new one often takes a lot of clicks and typing, even when there is an obvious pattern", says a participant in a [CHI 2019 study](http://people.csail.mit.edu/soya/ocean/youps/) of mail automation.
- **Sender, subject and folder carry most of it.** In that study's one-week trial, 12 people who could program used the subject (60 times), the sender (49) and the content (41) most, and mostly moved mail to a folder (40) or marked it read (22). They also wanted more than any mail app offers, such as rules on earlier contact with a sender. This proposal leaves that out.
- **Sorting nobody asked for is distrusted.** One Gmail user [goes through all of Promotions](https://news.ycombinator.com/item?id=28635716) for fear of missing something, and a [review](https://sixcolors.com/post/2024/12/ios-18-2-mail-is-a-misfire/) calls Apple Mail's automatic categories a misfire.
- **One place per sender is too coarse.** HEY is liked for its fixed places, but a [reviewer](https://medium.com/@jonathan.goyvaerts/hey-com-a-review-and-why-i-wont-be-switching-8de2ee6b311e) found that one sender's order confirmations and newsletters can't go to different ones.
- **Clean-up over time has fans.** Single users praise Outlook's [Sweep](https://news.ycombinator.com/item?id=16975344) and Fastmail's [folders that empty themselves](https://news.ycombinator.com/item?id=44528347), and [miss it](https://news.ycombinator.com/item?id=5788227) in Gmail.
- **The case against filters is a fair one.** A [KDE developer](https://pointieststick.com/2026/05/03/kde-email-part-3-dont-filter-your-email/) argues that they hide mail in folders nobody opens, and need upkeep people stop doing. So a filter must be easy to see and easy to correct.

### What we take from the first ideas, and what we don't

| Idea | Verdict |
|---|---|
| Start from a message | Yes, it is the main way |
| Show the matching mail before saving | Yes. Fastmail has it, but not for a filter made from a message |
| Recognize a mailing list from its hidden header | Yes. Gmail and Fastmail do it too |
| Offer a filter after a move by hand | Yes, as a button in the toast that follows the move |
| Say in the message why it is in this folder | Yes, worked out from the filters on the spot, with nothing stored |
| Group the filters by folder | Yes |
| Folders with "quiet" settings and toggles | No. One rule does it: only the Inbox notifies |
| An Exclude button in the preview that works out the exception | No. It would have to guess why that one message is different, and a wrong guess hides mail |
| "Except: bookings and alerts" | No. It needs a classifier, which is what people distrust |
| Delete login codes from the Inbox after 24 hours | No. A filter can't tell a code from a security alert of the same sender, and the mistake deletes mail |
| Delete old mail in a folder | Later, as a setting of the folder ([§ Not now](#not-now)) |
| "Inactive" badges on old filters | No. It needs a counter written on every delivery, and an unused filter costs nothing |

## What a user sees

### From a message

A message's menu gets **Filter messages like this**, close to Gmail's words, in the list and in the reader. It opens a dialog that is already filled in:

```
Filter messages like this

Messages     [ From billing@vercel.com                 v ]
Subject has  [ Any subject                               ]
             Separate words with commas: invoice, receipt
Move to      [ Receipts                                v ]
             [ ] Mark as read
             Mail in Receipts doesn't notify you.

In your Inbox now: 8 messages
  Vercel Billing   Your invoice for December    12 Dec
  Vercel Billing   Your invoice for November    12 Nov
  ...
[x] Move these 8 too
                                    [Cancel]  [Create]
```

**Messages** offers what this message makes possible:

- *From billing@vercel.com*, the usual first choice
- *From anyone at vercel.com*, subdomains included
- *From the list "…"*, when it has a `List-Id` (step 3). It is the first choice when another message in the Inbox has the same one
- *Sent to support@…*, for each of the first five addresses in To and Cc that aren't the person's own. It is the first choice when the person's own address isn't there, such as on the copy a team address sends each member
- *From another sender…*, which opens a field for an address or a domain
- *Any sender, by subject*

**Subject has** takes words or phrases with commas between them, and any one of them is enough, also inside a longer word, upper or lower case alike. Empty ones, such as after a last comma, don't count. *Any sender* needs at least one, or it would catch all mail. So one filter, *Any sender* with "invoice, receipt, factuur", covers the freelancer whose invoices come from twenty vendors.

**Move to** starts empty, unless the dialog was opened after a move, and lists the person's own folders, New folder, Archive and *Keep in Inbox*. Trash is a question for the owner ([§ What the owner decides](#what-the-owner-decides)).

The list of messages follows every change and answers "will this do what I think?". If it shows too much, the person picks a narrower choice or types a word. It looks in the folder the message is in, or came from after a move, which is nearly always the Inbox. When that is also the folder under Move to, as for Keep in Inbox on a message in the Inbox, there is nothing to move and the tick box isn't there.

After Create one toast says "Filter created, 8 messages moved", and its Undo takes back both.

### After a move by hand

Moving a message to one of your own folders, by dragging or from the menu, shows "Moved to Receipts" with Undo, as an archive already does. When all moved messages have one sender, the toast has a second button, **Always move these**. It opens the dialog with the folder filled in, rather than making the filter at once, because "this sender" or "this list" is the one choice a person has to see.

### In a message that a filter covers

A muted line above a message in such a folder says "Mail from billing@vercel.com goes to Receipts." with two links. **Edit filter** opens it. **Wrong folder?** opens the dialog for the repair, with this sender, Keep in Inbox, and this message's subject for the person to shorten, up to its first comma and without a Re:, Fwd: or the like in front. The list then shows what is in Receipts, this message first, and its ticked box moves those back to the Inbox.

There is no line above a message in the Inbox. Nobody wonders why a message is there, and Space lists what is kept.

The dialog names any filter the new one goes before, such as "Goes before: billing@vercel.com goes to Receipts", so nobody overrules one without seeing it. A filter that catches exactly the same mail replaces the old one, and the dialog says "Replaces" then. So corrections don't pile up, and the list holds no two filters for the same mail.

### In Space

Space's Mail page gets a **Filters** section, grouped by folder:

```
Receipts
  From billing@vercel.com                                 Edit  Delete
  Any sender · subject has invoice, receipt or factuur    Edit  Delete
Reading
  From the list "The Pragmatic Engineer" (step 3)         Edit  Delete
Kept in Inbox
  From david@acme.com                                     Edit  Delete
                                                          [New filter]
```

**New filter** opens the same dialog with *From another sender* picked, for somebody who brings their filters along from another mail app. Delete works at once, and its toast has Undo. A folder that is gone shows in red above its filters, with one picker that repairs them all.

### Why the list stays short

Filters that make themselves are what nobody can maintain, so Eigen never makes one: each exists because somebody pressed Create. One filter with a few words can cover many senders, and one for the same mail replaces the old one. What is left is a list of plain sentences by folder, with no order to look after.

Accepted: somebody who presses Always move these for sixty senders has sixty lines. Each is one they chose, and one click removes it.

## The model

### A filter is who, some words and a folder

```ts
type MailFilter = {
    match: { kind: 'address' | 'domain' | 'list' | 'sentTo'; value: string } | { kind: 'any' };
    // The list's name, which the header gives.
    listName?: string;
    // One of these, anywhere in the subject, is enough. Empty: any subject, which the kind 'any' may not have.
    subject: string[];
    // A mailbox path. The Inbox means: keep it there.
    mailbox: string;
    markRead: boolean;
    savedAt: number;
};
```

The filters sit in `UserSettings.email` by id, at most 200, and go through the settings route that exists. Each save sends one filter, because a save of the whole list from a second tab would drop what the first tab added. A delete sends null for its id, and the route needs a few lines that turn it into a removal, since the merge would store the null. An edit saves a new id and removes the old one in the same request, because the merge would otherwise keep fields of the old filter. A removed id stays in memory as undefined until a restart, so readers and the limit of 200 skip it.

Two senders for one folder are two filters, and grouping by folder shows them together.

### The newest wins, but never over a narrower one

Two filters can match one message. Nobody should have to sort a list for that, so one rule decides: **leave out every matching filter that has a narrower matching one; of the rest, the one saved last wins.**

A filter is narrower than another when the other catches everything it catches and more. Two that catch the same mail are not narrower than each other, or both would drop out and none would win. Its sender is then the same or falls inside the other's: an address in its domain, a subdomain in the domain above it, anything, a list and *sent to* included, in *any sender*. A list, a *sent to* and an address are never inside each other. And the other has no words, or each word of the narrower one contains one of the other's. So "invoice" is narrower than "invoice, receipt", and `billing@vercel.com` without words is not narrower than *any sender* with "invoice", so there the newest wins. The rule always gives one winner.

So `bookings@klm.com` stays in the Inbox when `@klm.com` goes to Travel later. And the filter you make from a message works for that message, unless a narrower one already does. The dialog then says which, with a link to it. The server sets `savedAt`, since the clocks of a person's devices can differ. An edit counts as a new save, and picking another folder for a lost one doesn't.

A ranking by kind, such as list before address, can't work. GitHub's mail needs the list to win, since all projects share one address. A bot that posts to a team's list needs its address to win.

Accepted: somebody who files the project "eigen" by its list and later all of notifications@github.com elsewhere loses the first, because neither is a narrower case of the other. Saving the first one again puts it back on top. Reopen if people run into it.

### It runs once, at delivery

`Mail.mailboxDeliver` already chooses between Junk and the Inbox. The filters join that choice, and the message is written once, in its folder, read or unread.

- **Spam first.** Mail the spam filter marked goes to Junk, and no filter runs. A From address is easy to forge, so a filter must not carry spam past the check.
- **Mail for a missing folder goes to the Inbox.** This has to be built. Today a delivery to a folder that is gone would make it again, half finished, and a folder name the store refuses answers 400, which makes Postfix bounce the mail for good. So the settings route checks the name, and `append` looks for the folder under its lock, never makes it, and uses the Inbox when it is gone or goes away halfway.
- **Only the Inbox notifies.** Today every delivered message outside Junk does.
- **Filters only sort.** Invitations, the away reply and, once it is there, forwarding ([#76](https://github.com/eigen-is/eigen/issues/76)) work the same for a filtered message.
- **An admin's filters also sort the mail to `postmaster@` and `abuse@`** that lands in their mailbox.

### One matcher answers three questions

One function in `packages/lib`, with no React, takes a message's sender, recipients, subject and list, and returns the filter that applies. Delivery uses it to pick the folder, the dialog to find matches and the reader for its line. So the preview can't promise what delivery doesn't do. Addresses are compared in the form `wireAddress` gives and domains in that of `addressDomain`, and a subdomain matches only after a dot.

The reader's line says where such mail goes, not what once happened to this message, so it needs no record.

### The preview matches in the browser

The dialog loads the newest 500 messages of the folder once and matches them in the browser as the person types. It says "in your newest 500" when there are more. The route for a page of a mailbox already gives 500 rows with the sender, the recipients and the subject, so this needs nothing new. "Move these too" is the bulk move that exists.

Only the list id is missing from those rows, which is why lists are a step of their own. `mail.db` has no column for it, and adding one means a migration that reads every file again. Instead one route reads the headers of those 500 messages from their files. Reading and splitting the first 64 KB of 1,000 generated messages took 0.6 to 0.9 seconds on a laptop.

## Order and size

| Step | What | Size | Needs |
|---|---|---|---|
| 1 | Make a folder in the web app (built) | S–M | A route |
| 2 | Filters by sender, domain, sent to and subject: matcher, delivery, dialog, the toasts, the reader's line, Space | L | |
| 3 | Filters by list: the `List-Id` header, and the preview for it | S–M | A route |
| 4 | Filters for a team mailbox | S–M | A ruling |

**Step 1 is a must, and it is built.** Without it the dialog would have only Archive to offer. Its design is [below](#step-1-make-a-folder).

**Step 3 proves itself on real mail first.** Lists matter for GitHub projects and for mailing lists where many people post. They may also split an airline's promotions from its gate changes, but nobody has checked that, nor how many senders change their `List-Id` with every mailing. A look through one full mailbox answers both.

**Step 4 waits for a ruling.** Any member can read and move a team's mail, but only a team admin saves the team's settings, so somebody has to say who may change the filters of `support@`. Until then a team mailbox shows no menu row and no line.

## Step 1: make a folder

The sidebar's Folders heading gets a plus button, and shows also when there are no folders yet. *New folder* is also the last row of Move to folder, where it makes the folder and moves the mail in one go, and later of the filter's Move to. Each opens one small dialog with a name and Create. In a team mailbox any member can do it, as they already can from a mail app.

- **The name** is written the way mail apps write it, so `Ärger` becomes `&AMQ-rger` on disk. Only the reading half of that exists (`decodeModifiedUtf7`), so the writing half goes beside it. A name with a `.` or `/` is refused, because it would nest the folder, and so is the name of a standard folder, in capitals or not, or one that exists. The reason shows under the field.
- **Making it** is `createMailboxDir`, which the standard folders already use, under the store's lock.
- **Renaming and deleting** are built with it, from a pencil on each folder. A delete moves the folder's mail, and its subfolders' mail, to Trash. When filters come, a filter follows its folder: a rename takes it along, and a filter whose folder is deleted shows as one whose folder is gone ([§ In Space](#in-space)).

**A mail app sees the folder, but some hide it.** Tested with our Dovecot image: a folder laid out as Eigen does is in the full list (`LIST`) at once, accents and `&` included. It is not among the subscribed folders (`LSUB`), and Thunderbird has an option to show only those, which a bug report describes as on by default. There, mail a filter moved would seem gone. **Ruled by the owner (2026-12-18): Eigen adds the folder's name to Dovecot's `subscriptions` file.** IMAP.md names the exception in the same commit. The three ways were:

| Way | What it means |
|---|---|
| Eigen adds the folder's name to Dovecot's `subscriptions` file | Tested: Dovecot picks it up at once, writes names there as on disk (`&AMQ-rger`), and waits while a `subscriptions.lock` exists. It breaks [our rule](../IMAP.md#eigen-touches-dovecots-files-only-to-change-a-folder) that Eigen never writes Dovecot's files, for this one file, and Eigen has to take that lock too, or a subscribe at the same moment could get lost |
| Ask Dovecot to do it, through the API we use to end sessions | Keeps the rule, but Dovecot finds a person's mailbox only while they log in, so its user lookup has to change, and that API's key may then do more than end sessions |
| Leave it, and explain it in the help article | No code, but mail seems lost to whoever doesn't read it |

A line in Dovecot's config that subscribes every folder doesn't work: it makes a folder named `*`.

## What the owner decides

1. **A route to make a folder**, `POST /mail/:ownerId/mailboxes`. **Ruled: yes** (2026-12-18), for when step 1 is built.
2. **A route for the list preview**, `GET /mail/:ownerId/filter-preview`. Open, to be asked when step 3 starts. Recommended: yes, but only after the look at real mail. A no costs lists and nothing else.
3. **Trash as a folder to pick.** It is what "I never want to see this shop again" asks for, and Gmail has it. Eigen never empties Trash, so #77's reason against it is not right, but a mail app on somebody's phone may. **Ruled: not in the first version** (2026-12-18), as part of keeping it small. Archive with Mark as read keeps such mail out of sight and deletes nothing, and Trash is easy to add.

Who may change a team mailbox's filters is a question for step 4, not for now. No migration and no package.

## Not now

- **Delete mail older than 30 days in a folder.** The way to get self-cleaning newsletters without a timer on each message: Junk already works like this (`expireJunk`). It deletes mail without asking, so it needs its own decision.
- **Words in the body.** The study's third most used condition, so the first to add. The preview would need the bodies.
- **A notification for mail in a folder**, for somebody who sorts clients into folders and still wants to hear.
- **Never send this sender to Spam.** Not spam teaches the spam filter, and a forged From must not get a free pass.
- **Star or forward as an action.** Forwarding is #76.
