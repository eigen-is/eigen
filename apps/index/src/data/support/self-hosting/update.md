---
title: "Update Eigen"
description: "Install a new release with one command, know what a release may change and what stays readable, and go back with a rollback."
type: how-to
category: Maintenance
tags: [self-hosting, update, rollback, release, breaking]
related: [self-hosting/back-up-and-restore, self-hosting/commands-and-files]
order: 80
updated: 2026-12-13
---

An update is one command, and so is going back. Eigen backs itself up before every update, so you can go back to the version you had. The update to 0.5.0 is the exception: read [The update to 0.5.0](#the-update-to-050) before you run it.

## Update to the newest release

In the install folder, run:

```bash
./eigen update
```

1. Eigen downloads the new release while it keeps running.
2. When the release notes list breaking changes, it shows them and asks whether to go on. Without a terminal, like from cron, it refuses until you run `./eigen update --accept-breaking`.
3. It tells everyone who has Eigen open that it is about to restart. With `--in`, it warns them first and waits: see [Warn everyone first](#warn-everyone-first).
4. While Eigen keeps running, it makes a backup in `backups/`. When a backup is already running, it waits for that one to end. If the backup fails, the update stops there and Eigen runs on as it was.

   When the new version adds a part yours lacks, such as the spam filter, that part downloads now, while Eigen still runs.
5. Eigen stops, switches to the new version, and starts again.

Eigen is down only for the switch. Meanwhile the open tabs say that Eigen is updating, and if Eigen hosts your mail, other mail servers get a temporary error, such as a 451, and send again on their own, so no mail is lost. When it is back, every open browser tab reloads by itself onto the new version. Anything a tab had not saved yet is lost, such as text typed while Eigen was down or a comment not yet sent. What people change between the end of the backup and the stop is not in the backup, so the update prints the time the backup ends. A part that downloads after the backup makes that time a little longer. When it is done, it removes older images. It keeps the images of the version before, so `./eigen rollback` can go back to it.

To see whether there is an update, and what it brings, without installing it: `./eigen update --check`. To install a specific release: `./eigen update 1.2.3`.

## Warn everyone first

To give people time to save their work, warn them and wait before the restart:

```bash
./eigen update --in 10m "Back at three"
```

Every open Eigen page shows a banner at its foot, like the message `shutdown` sends to every terminal: "Eigen restarts for an update in 10 minutes", with your message below it. It counts down in minutes, and in seconds in the last minute. The terminal counts down too.

The time needs its unit: `90s`, `10m`, or `1h`, the longest wait. The message is optional, up to 200 characters, and comes right after the time. A version goes before `--in`: `./eigen update 1.2.3 --in 10m`.

The wait comes after the download and the question about breaking changes, and before the backup. Ctrl+C cancels it, and so does a lost SSH session, so run a long wait in tmux or screen. When you cancel, or the update fails, the banner goes away and Eigen runs on as it was.

`./eigen rollback --in 10m` and `./eigen restore <backup> --in 10m` warn the same way, right before Eigen stops.

## The backup an update makes

The backup is a Full one: the accounts, settings, databases, files, and mail. Some releases convert how Eigen stores part of its data, and the version before cannot read the converted data. A Full backup can bring it back either way.

It is named `server-pre-update-<level>-<date>-<time>.tar`. Eigen keeps the two newest good ones, and always the one the last update made. They stay on the server: they are not sent to your backup bucket. They do not replace your nightly backups: see [Back up and restore the whole server](/support/self-hosting/back-up-and-restore).

The backup runs on the running server, so with Eigen stopped `./eigen update` refuses. Start Eigen with `./eigen restart`, or copy `data/` and `.env.production` somewhere safe and run `./eigen update --no-backup`. Without a backup, `./eigen rollback` has nothing to go back to.

It refuses too when you edited `.env.production` since Eigen started and Eigen still reads the file as it was. Run `./eigen restart`, then `./eigen update` again.

## Go back with a rollback

```bash
./eigen rollback
```

This goes back to the version before the last update. First it tries to keep your data as it is now.

Most updates do not change how your data is stored. While Eigen keeps running, the version before checks that it can open all of the data, and asks whether to go on. Then the rollback stops Eigen, and the version before checks again what Eigen wrote since its first check, which is quick. Then it switches back to the version before and starts Eigen. Files, documents, mail, calendars, and contacts stay as users left them. The backup stays in `backups/`.

When the version before cannot open the data, the rollback puts back the backup the update made instead, the way [`./eigen restore`](/support/self-hosting/back-up-and-restore#put-a-backup-back) does, with the version that backup names, and starts Eigen. Everything comes back as it was before the update, files and mail included. What people changed since is lost. The data it replaces is kept aside, not deleted. Every open browser tab reloads once. It asks first. Like a restore, it needs `data/` as a plain folder inside the install folder, on the same disk, with room to unpack the backup.

When the check itself stops before it can tell, for example because the server ran out of memory or a database stayed busy, the rollback stops too, and Eigen keeps running on your data as it is. Only a database the version before finds damaged, or one too new for it, makes the rollback put the backup back. Fix what it says, then run `./eigen rollback` again. When the second check stops, Eigen starts again on the version you updated to. If you press Ctrl+C at the question, the rollback stops and changes nothing.

`./eigen rollback --yes` skips the questions, for scripts. A rollback goes back one update, not further. To go back further, `./eigen rollback --help` lists the backups earlier updates made that Eigen kept, and `./eigen restore <file>` puts one of them back.

A rollback to a version from before **Deactivate** lets the people you deactivated sign in again, so deactivate them again after you update.

## The update to 0.5.0

From 0.5.0 on, Eigen stores who a file is shared with by account, not by email address. The first start of 0.5.0 converts the data of every account and team once, before Eigen answers anyone. That start takes longer than usual, and `./eigen update` waits for it.

The update removes some data for good:

- **Every spreadsheet is deleted**, the ones in the trash too, because 0.5.0 stores spreadsheets in a new way. To keep one, download it before the update with **File → Download → Microsoft Excel (.xlsx)**, and import it again afterwards.
- **Every calendar is emptied.** Its events are gone, and it is no longer shared with anyone. Its name and color stay. A phone or computer that syncs with Eigen starts its sync over and finds the calendar empty.
- **A share with an address on your own mail domain that has no account is removed**, and so is a share with an address that isn't a valid email address. Every other share stays.
- **A backup of one account or team from before 0.5.0 cannot be restored** on 0.5.0.

Chats keep every message, under the address it was sent from. For someone with an account, those old messages are no longer theirs: they can't edit or delete them, an old whisper to or from them can't be read by anyone, and an old emote aimed at them no longer says "you". A mention in an old message shows as the plain email address and notifies nobody. A guest's old messages stay theirs. Comments keep their addresses the same way, also on Stickies cards: an old comment or card assigned to someone with an account no longer counts as assigned to them.

### When Eigen does not start after the update

If a database cannot be converted, Eigen does not start, and `./eigen update` ends with "Eigen did not start; ./eigen logs shows why". In `./eigen logs`, each file that failed has a line that starts with `[update]`. Eigen has served nobody yet, so nobody has changed anything since the update made its backup. Eigen keeps trying to start, and each try skips what it already converted.

There are three ways out:

1. Repair the file the log names, then run `./eigen restart`.
2. Run `./eigen rollback`. See [Going back after 0.5.0](#going-back-after-050).
3. Move the folder of that account out of `data/`, then run `./eigen restart`. Don't count on putting it back later. A drive in it with any file history, or with a file shared with an email address, does not open. A drive without either opens, and its spreadsheets are deleted. If one of its notifications names a person, the whole account does not open. Its calendars open empty. Eigen also refuses the backups of that account from before 0.5.0.

### Going back after 0.5.0

A rollback after the update to 0.5.0 is not supported. `./eigen rollback` still runs. On a server that keeps its files on its own disk, it puts back the backup the update made. When a drive keeps its files in a bucket, that backup does not hold them: the spreadsheets the update deleted stay gone, and a document that was opened on 0.5.0 does not open on the version before.

## Your data across releases

From 0.5.0 on, your data and your backups stay readable in every release after it. When a release changes how Eigen stores something, the update converts what you have, once, so nothing is left in the old form.

The files around Eigen are different. Before 1.0, a release can change the `./eigen` command, the settings in `.env.production`, or the Docker Compose setup, and the old way stops working. Going back is different too: the version before may not read what an update converted, which is why the update makes a Full backup first.

A release that changes something you have to act on marks it as breaking in its notes. `./eigen update` shows you the notes, asks before it goes on, and makes a Full backup first. Read the notes before you say yes: they say what the update removes, and whether `./eigen rollback` can still bring everything back.
