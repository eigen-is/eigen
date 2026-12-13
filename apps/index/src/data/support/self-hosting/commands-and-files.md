---
title: "Commands, logs, and files"
description: "What each ./eigen command does, how to read the logs, and where Eigen keeps its settings and data in the install folder."
type: reference
category: Maintenance
tags: [self-hosting, commands, logs, status, files]
related: [self-hosting/troubleshooting, self-hosting/update, self-hosting/back-up-and-restore]
order: 110
updated: 2026-12-13
---

Everything you do with Eigen on the server goes through `./eigen` in the install folder. `./eigen help` lists the commands, and `./eigen <command> --help` tells more about one.

## Commands

| Command | What it does |
|---|---|
| `./eigen setup` | Asks the setup questions, starts Eigen, and prints the link that finishes the setup. Run it again to change an answer. |
| `./eigen status` | Shows the version, a waiting update, the services, disk space, the newest backup, any copy of the accounts a setup kept, the certificate, and the mail queue |
| `./eigen logs [service]` | Follows the logs of every service, or of one. Ctrl-C stops it. |
| `./eigen restart` | Starts Eigen, and any part of it that stopped |
| `./eigen stop` | Stops Eigen. When a server backup or its upload to your backup bucket is running, it waits for that to end first. `./eigen restart` starts it again. |
| `./eigen update` | Installs a new release. `--in 10m` warns everyone who has Eigen open, then waits. See [Update Eigen](/support/self-hosting/update). |
| `./eigen rollback` | Goes back to the version before the last update. `--in 10m` warns everyone first, then waits. |
| `./eigen backup` | Backs up the whole server into `backups/` while Eigen runs. Its exit code tells a script whether the backup verified and reached the bucket. Eigen keeps these backups until you delete them; for a backup every night, turn on the nightly backup instead. See [Back up now](/support/self-hosting/back-up-and-restore#back-up-now). |
| `./eigen restore <backup>` | Puts a whole-server backup back, on this server or a new one. `--in 10m` warns everyone first, then waits. |
| `./eigen reset-password <email>` | Sets a new password for an account. See [Reset a password from the server](/support/self-hosting/reset-a-password). |
| `./eigen reset-2fa <email>` | Turns off two-factor authentication for an account that lost its authenticator and recovery codes, the owner's included. See [Remove two-factor authentication](/support/self-hosting/reset-a-password#remove-two-factor-authentication). |

`./eigen` runs one command that changes Eigen at a time, like an update, a rollback, or a restore. A second one stops with "Another ./eigen command is running." `./eigen backup` does not count: it changes nothing, and runs on the running server.

## Status

`./eigen status` also names the install folder, and the newest backup with its age and size. The Backup row turns red when the last nightly backup failed. It warns when the last backup has warnings, when that backup did not reach your backup bucket, when there is no backup yet, and when nightly backups are on but no Full backup has verified in two days. It also lists the copies of `data/` and `.env.production` that restores kept aside in the install folder, with the command that deletes them. An update or a restore that stopped while writing the launcher and Compose files shows as `files of <version>, running <version>`, and `./eigen restart` writes the files of the version that runs.

A setup that finds accounts on the server, such as those of an earlier attempt that failed, first saves a copy of them in `data/server/users3.backup-<time>.db`. Eigen never deletes it, because it may be the only copy of real accounts. A Setup copy row warns about each one. Delete it with `sudo rm` once you need none of the accounts in it.

## Logs

`./eigen logs` follows the last lines of every service and keeps going. `./eigen logs eigen-api` shows only the server itself. The services are:

| Service | What it is | Runs when |
|---|---|---|
| `eigen-api` | The Eigen server | Always |
| `caddy` | Eigen's own web server, with HTTPS | Eigen handles HTTPS |
| `eigen-static` | The web pages, for your own web server to forward to | Your web server forwards to Eigen |
| `postfix` | Mail in and out | Eigen hosts your mail |
| `dovecot` | IMAP, for mail apps | Eigen hosts your mail |
| `unbound` | Looks up other mail servers | Eigen hosts your mail |
| `rspamd` | Checks arriving mail for spam | Eigen hosts your mail, with the spam filter on |
| `valkey` | Keeps what the spam filter learns | Eigen hosts your mail, with the spam filter on |

Docker keeps three log files of 10 MB for each service, and ten of 50 MB for `postfix` and `dovecot`, so a run of password guessing is still there when you look.

When a step of `./eigen` fails, it shows the last lines of its output. The full output is in `.eigen/last-step.log`.

## Security log

Eigen writes these to one file per day in `data/server/security-log/`:

- Sign-ins on the web: those that worked, those that failed, and those waiting for a two-factor code.
- Refused sign-ins of a mail, calendar, contacts, or file app.
- Changes people make to their own password, two-factor, and app passwords.
- Changes admins and `./eigen` make to accounts, teams, settings, and backups.

A day runs from midnight to midnight UTC. Each line is one JSON object, with the IP address and the browser of a sign-in. A person is named by their account ID, a guest by their address. A failed sign-in with an address no account has keeps no address, because people sometimes type their password there.

The log is there to find and look into misuse of an account, not to measure how people work. The owner and admins read it a day at a time under **Security log** in Admin ([Read the security log](/support/admin/security-log)). Eigen keeps today and the 90 days before it, or as many days as the owner sets in Settings, and deletes older days. It checks when it starts and every 24 hours after, so a day can stay up to a day longer. Every backup holds the days of log before it.

To follow today's file:

```bash
sudo tail -f data/server/security-log/$(date -u +%F).jsonl
```

## Where things live

Everything is in the install folder, like `/opt/eigen`:

| Path | What it holds |
|---|---|
| `eigen` | The `eigen` command |
| `.env.production` | Your setup answers and the version you run. Its owner can read it, and so can Eigen, through group 1000, so the backup can take it along. |
| `.env.example` | Every setting, with a comment on each |
| `docker-compose.yml` | Which services run. An update rewrites it. |
| `docker-compose.override.yml` | Your own Compose settings, if you made one. An update leaves it alone. |
| `data/home/`, `data/team/`, `data/org/` | Every user's, team's, and organization's files, mail, calendars, and contacts |
| `data/guest/` | The workspaces of guests, people who sign in with a code. A backup leaves them out: after a restore, a guest keeps their account and starts with an empty workspace. |
| `data/server/` | The accounts, the server settings, the organization, and the [security log](#security-log) |
| `data/dkim/` | The key that signs outgoing mail |
| `data/certs/` | The certificate of the mail server |
| `backups/` | Whole-server backups, and backups of single users and teams made in Admin |
| `caddy-data/` | The HTTPS certificates of Eigen's own web server |
| `eigen.nginx.conf`, `eigen.apache.conf`, `eigen.Caddyfile` | Settings for your own web server, when it forwards to Eigen |
| `docker/fail2ban/` | Rules for fail2ban, when you host mail |
| `scripts/` | The hourly reset of a demo server. A normal install does not use it. |
| `.eigen/` | The command's own notes, like `last-step.log` |

Two things live outside the folder, each in a Docker volume of its own: mail still waiting to go out, and what the spam filter has learned.
