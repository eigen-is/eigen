---
title: "Back up and restore the whole server"
description: "Back up all of Eigen every night while it runs, keep a copy in a bucket of its own, know what a backup leaves out, and put one back with ./eigen restore."
type: how-to
category: Maintenance
tags: [self-hosting, backup, restore, s3, cron, rsync, rclone]
related: [self-hosting/move-to-another-server, self-hosting/update, admin/server-settings, admin/back-up-home, admin/backup-contents]
order: 90
updated: 2026-12-29
---

Eigen backs up the whole server while it runs: every account's mail, files, contacts, and calendars, the settings, `.env.production`, and the key that signs your mail. Nobody is signed out and nothing stops. Set up a nightly backup, keep a copy off the server, and you can [put a backup back](#put-a-backup-back) with one command.

## Back up every night

The owner turns this on in Eigen itself:

1. Sign in as the owner, open [Admin](/admin), and click **Backups** under **Server**.
2. Under **Schedule**, turn on **Back up every night**.
3. Pick the **Time**. The list shows your own time with UTC beside it.
4. Set **Nightly backups to keep**. The default is 7.
5. Click **Save** under **Backup bucket**.

Each night Eigen makes a Full backup, checks it, and deletes the oldest nightly ones past the number you keep. A night that failed never pushes out the last complete backup.

When a user or team keeps files in an S3 bucket, **Include files in S3 buckets** appears too. See [Drives in an S3 bucket](#drives-in-an-s3-bucket).

When a backup fails, has warnings, or does not reach the bucket, the owner gets a notification, and `./eigen status` shows it too. A warning names a user or team whose files are gone from their disk or bucket, or with a switched-off drive that can't be read, except a drive in an S3 bucket in a Full + S3 backup. That backup still restores, without those files.

## Keep a copy off the server

A backup on the same disk does not survive the loss of that disk. Send every backup to an S3 bucket:

1. In **Backups**, under **Backup bucket**, turn on **Upload to a backup bucket**.
2. Fill in the **Endpoint**, **Bucket**, **Access key ID**, and **Secret access key** of a bucket you made for this alone. **Prefix** and **Region** are optional.
3. Click **Test connection**.
4. Set **Backups to keep in the bucket**. The default is 30.
5. Click **Save**.

Eigen refuses a bucket that anyone can read. It also refuses one that holds Eigen's own files, or a key that opens one, so one lost bucket or key cannot take your data and your backups together. When the test warns about uploads that were cut off halfway, add a lifecycle rule to the bucket that aborts incomplete multipart uploads after 1 day.

Each backup goes to `<prefix>/<your web address>/` in the bucket as soon as it is made. Backups you make by hand stay in the bucket until you delete them there. The backup an update makes stays on the server. The secret key is never shown again: leave its field empty to keep the saved one.

<div class="eigen-callout">

**Keep the bucket's details somewhere other than this server.** Write down the endpoint, the bucket name, and both keys. The only other copy is inside the backups, so a new machine can't reach them without you. Backups are not encrypted: keep the bucket private and its keys for this bucket alone.

</div>

### Copy backups without a bucket

You can also copy the backups to another computer, a NAS, or a cloud drive, with a cron job on the server. Let it run a few hours after the nightly backup. A backup gets its name in `backups/` only when it is fully written, so the job never copies half of one. One that is still being made goes along the next night.

Both examples expect Eigen in `/opt/eigen` and run as root, since only root and Eigen can read the backups. Put one of them in `/etc/cron.d/eigen-backup-copy`.

Use `rsync` for a computer or NAS you reach over SSH. Root on the server needs an SSH key without a passphrase that the other side accepts:

```bash
0 6 * * * root rsync -a /opt/eigen/backups/server-*.tar backup@nas.example.com:eigen-backups/
```

Use [rclone](https://rclone.org) for a cloud drive or any other storage it supports. Run `sudo rclone config` first to add that storage, here under the name `offsite`:

```bash
0 6 * * * root rclone copy /opt/eigen/backups offsite:eigen-backups --include "/server-*.tar"
```

Run the command once by hand with `sudo` first. SSH then asks you to accept the other side's key, which it cannot do from cron.

Each run sends only the backups the other side does not have yet. It deletes nothing there, so the copies grow by at least one backup a night until you remove old ones. Eigen cannot tell you when a copy fails, so check now and then that the newest backup arrived.

Backups are not encrypted. Send them only to a place you trust, or through an [rclone crypt remote](https://rclone.org/crypt/). Keep that remote's passwords somewhere other than this server: without them nobody can read the copies.

## Back up now

In **Backups**, under **Server backups**, click **Back up now**. When a drive is in an S3 bucket, pick **Full** or **Full + S3** first. Or, on the server, run this in the install folder:

```bash
./eigen backup
```

It prints each step, then the name and size of the backup.

| Level | Command | What it holds |
|---|---|---|
| **Full** | `./eigen backup` | Everything, except the files of drives stored in an S3 bucket. This is the default and what the nightly backup makes. |
| **Full + S3** | `./eigen backup --s3` | Everything, the files in S3 buckets too |

For a backup every night, use [Back up every night](#back-up-every-night) rather than cron: Eigen deletes old nightly backups, but keeps every one `./eigen backup` makes. `./eigen backup --help` lists its exit codes, for a script.

Backups land in `backups/` in the install folder, named `server-<why>-<level>-<date>-<time>.tar`, where `<why>` is `scheduled`, `manual`, or `pre-update`. Delete the ones you make by hand in **Backups** when you no longer need them. Treat a backup like `.env.production`: it holds everything.

`./eigen backup` needs Eigen running. With Eigen stopped, a copy of `data/` and `.env.production` is a backup too.

The list under **Server backups** shows each backup with its date, its level, and why it was made: **Scheduled**, **Manual**, or **Before an update**. It shows the size, and whether the backup verified and reached the bucket. Click **Not in this backup** on a row for any user or team that failed, or **Warnings** for files that were left out. **Restore** shows the commands for that backup, ready to copy. The **⋮** menu has **Upload to the bucket**, which sends a good backup again even if the bucket has it, and **Delete**. There is no download: a backup leaves the server by the bucket, or by [a copy you make yourself](#copy-backups-without-a-bucket).

::: grid columns="1"
![Backups: seven nightly backups kept, and a backup of the whole server made by hand, verified](/data/about/media/admin-still-backups.webp)
:::

## What a backup leaves out

- `caddy-data/`, the HTTPS certificates. Eigen gets them again by itself.
- A fresh mail server certificate. Behind your own web server, run your certbot hook once after a restore: see [Mail certificates without Eigen's own web server](/support/self-hosting/behind-your-web-server#mail-certificates-without-eigens-own-web-server).
- Mail still waiting to go out, and what the spam filter has learned. Docker keeps them in volumes of their own.
- The `backups/` folder itself.
- `docker-compose.override.yml`, if you made one.
- A way into the backup bucket. Its keys are inside the backups in that bucket, so keep a copy of them yourself.
- Guests' workspaces. After a restore, a guest keeps their account and starts with an empty workspace.
- A user or team folder that no account owns. After a restore it is only in `data.pre-restore-<date>-<time>`.

## Drives in an S3 bucket

A Full backup holds the list of a drive's files in an S3 bucket, not the files themselves: the bucket keeps those. Turn on versioning so it keeps their history too, as in [Make an S3 bucket safe for Eigen](/support/admin/s3-bucket-safety). A restore of a Full backup leaves the bucket as it is, so a file changed since shows its new content.

A Full + S3 backup holds every file of those drives as well. For a bucket that was damaged or lost, `./eigen restore <backup> --s3-from-archive` uploads them into the bucket again.

## Put a backup back

In the install folder, name a backup in `backups/`, or give the path of one:

```bash
./eigen restore server-scheduled-full-<date>-<time>.tar
```

1. While Eigen keeps running, it checks the backup, shows what it holds, and asks whether to go on. It names any user or team that is not in the backup.
2. It stops Eigen, moves the current `data/` and `.env.production` aside as `data.pre-restore-<date>-<time>` and `.env.production.pre-restore-<date>-<time>`, and puts the backup in their place.
3. It starts Eigen again, on the version that made the backup.

Everyone is signed in as they were when the backup was made, and every open browser tab reloads once. A user or team the backup lacks has their data only in `data.pre-restore-<date>-<time>`. `--yes` skips the question, for scripts.

To give people time to save their work, add `--in` with a time and a message: `./eigen restore <backup> --in 10m "Back at three"`. See [Warn everyone first](/support/self-hosting/update#warn-everyone-first).

Check that all is well, then delete what was kept aside. Each copy of `data/` is as large as your data was, and `./eigen status` lists them until you do:

```bash
sudo rm -rf data.pre-restore-<date>-<time> .env.production.pre-restore-<date>-<time>
```

A few things to know:

- Restore refuses a backup of a newer Eigen than the one you run: update first, then restore.
- `data/` must be a plain folder inside the install folder, on the same disk, with room to unpack the backup. Restore checks this before it stops Eigen.
- If a restore is cut off while it swaps the data in, Eigen stays stopped and `./eigen` says so. `./eigen restart` finishes the restore and starts Eigen.

To restore on a new machine, see [Move Eigen to another server](/support/self-hosting/move-to-another-server).

## Try a restore without moving

To find out whether your backups work, restore one on a second machine while your server keeps running. The test server is a copy of yours: it has your web address, every drive in an S3 bucket with its keys, and your nightly backup into the same folder of your backup bucket. Five minutes after it starts, it checks whether a nightly backup is due, and a nightly backup there deletes the oldest ones in that folder, your server's too. So stop it straight after the restore.

<div class="eigen-callout">

**Do not sign in to the test server when a user or team keeps a drive in an S3 bucket**, not even through a hosts-file entry. That drive writes to the same bucket as your server: whatever you change or delete there, such as a user or a trash, changes your server's files too, and only the bucket's versioning brings them back.

</div>

1. Restore the backup on the second machine as in steps 2 and 3 of [Move Eigen to another server](/support/self-hosting/move-to-another-server). Skip opening ports, and leave your server and your domain as they are.
2. As soon as the restore says Eigen is running, stop it:

   ```bash
   ./eigen stop
   ```

3. Read what the restore printed: how many users and teams the backup holds, and any that are not in it. The restore checked every file and database before it put anything in place, so a restore that got this far has a backup that works.
4. Delete the second machine, or its install folder. Do not start Eigen on it again.

## Restore one user or team from a server backup

Each server backup holds a backup of every user and team, under `homes/`. Copy one out into `backups/`, and an admin can restore that user or team in Admin:

```bash
cd /opt/eigen
sudo tar -tf backups/server-scheduled-full-<date>-<time>.tar | grep homes/
sudo sh -c 'tar -xOf backups/server-scheduled-full-<date>-<time>.tar homes/home-<id>-<date>-<time>.tar.zst > backups/home-<id>-<date>-<time>.tar.zst'
sudo chown 1000:1000 backups/home-<id>-<date>-<time>.tar.zst
```

It shows up under **Backups** on that user's or team's page, as **Not verified**, and offers **Restore** once an admin clicks **Verify**. See [Restore a user or team](/support/admin/restore-home).

## Back up one user or team

An admin can also back up and restore one user or one team in Admin, with every file included. See [Back up a user or team](/support/admin/back-up-home).
