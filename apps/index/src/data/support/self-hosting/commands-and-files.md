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
| `./eigen status` | Shows the version, a waiting update, the services, disk space, the newest backup, the certificate, and the mail queue |
| `./eigen logs [service]` | Follows the logs of every service, or of one. Ctrl-C stops it. |
| `./eigen restart` | Starts Eigen, and any part of it that stopped |
| `./eigen stop` | Stops Eigen, after a running server backup and its upload end. `./eigen restart` starts it again. |
| `./eigen update` | Installs a new release. See [Update Eigen](/support/self-hosting/update). |
| `./eigen rollback` | Goes back to the version before the last update |
| `./eigen backup` | Backs up the whole server into `backups/` while Eigen runs. See [Back up now](/support/self-hosting/back-up-and-restore#back-up-now). |
| `./eigen restore <backup>` | Puts a whole-server backup back, on this server or a new one |
| `./eigen reset-password <email>` | Sets a new password for an account. See [Reset a password from the server](/support/self-hosting/reset-a-password). |
| `./eigen reset-2fa <email>` | Turns off two-factor authentication for an account, the owner's included. See [Remove two-factor authentication](/support/self-hosting/reset-a-password#remove-two-factor-authentication). |

`update`, `rollback`, and `restore` take `--in 10m` to warn everyone who has Eigen open, then wait. `./eigen` runs one of the commands that change Eigen at a time. A second one stops with "Another ./eigen command is running."

## Status

`./eigen status` also names the install folder. The Backup row turns red when the last nightly backup failed, and warns when a backup has warnings, did not reach your backup bucket, or is missing. It lists the copies of `data/` and `.env.production` that restores kept aside, with the command that deletes them.

A setup that finds accounts on the server, such as those of an earlier attempt that failed, first saves a copy of them in `data/server/users3.backup-<time>.db`. A Setup copy row warns about each one. Eigen never deletes it, because it may be the only copy of real accounts: delete it with `sudo rm` once you need none of the accounts in it.

## Logs

`./eigen logs` follows the last lines of every service. `./eigen logs eigen-api` shows only the server itself. The services are:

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

When a step of `./eigen` fails, it shows the last lines of its output. The full output is in `.eigen/last-step.log`.

## Security log

Eigen writes the sign-ins, the refused sign-ins of apps, and the changes to passwords, two-factor, app passwords, accounts, teams, settings, and backups to one file per day in `data/server/security-log/`. A day runs from midnight to midnight UTC, and each line is one JSON object. Admins read it a day at a time under **Security log** in Admin ([Read the security log](/support/admin/security-log)). Eigen keeps today and the 90 days before it, or as many days as the owner sets in Settings, and deletes older days once a day.

To follow today's file:

```bash
sudo tail -f data/server/security-log/$(date -u +%F).jsonl
```

## Where things live

Everything is in the install folder, like `/opt/eigen`:

| Path | What it holds |
|---|---|
| `eigen` | The `eigen` command |
| `.env.production` | Your setup answers and the version you run |
| `.env.example` | Every setting, with a comment on each |
| `docker-compose.yml` | Which services run. An update rewrites it. |
| `docker-compose.override.yml` | Your own Compose settings, if you made one. An update leaves it alone. |
| `data/home/`, `data/team/`, `data/org/` | Every user's, team's, and organization's files, mail, calendars, and contacts |
| `data/guest/` | The workspaces of guests, people who sign in with a code. A backup leaves them out. |
| `data/server/` | The accounts, the server settings, the organization, and the [security log](#security-log) |
| `data/dkim/` | The key that signs outgoing mail |
| `data/certs/` | The certificate of the mail server |
| `backups/` | Whole-server backups, and backups of single users and teams made in Admin |
| `caddy-data/` | The HTTPS certificates of Eigen's own web server |
| `eigen.nginx.conf`, `eigen.apache.conf`, `eigen.Caddyfile` | Settings for your own web server, when it forwards to Eigen |
| `docker/fail2ban/` | Rules for fail2ban, when you host mail |
| `.eigen/` | The command's own notes, like `last-step.log` |

Two things live outside the folder, each in a Docker volume of its own: mail still waiting to go out, and what the spam filter has learned.
