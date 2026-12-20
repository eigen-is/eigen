---
title: "Watch your server with Prometheus"
description: "Turn on Eigen's metrics page, let Prometheus read it with a key, and learn what each number means."
type: how-to
category: Maintenance
tags: [self-hosting, monitoring, prometheus, metrics, status]
related: [self-hosting/commands-and-files, self-hosting/back-up-and-restore]
order: 115
updated: 2026-12-20
---

Eigen can show how the server is doing in a form Prometheus reads: the version, the backups, the disk, the accounts, and failed sign-ins. Prometheus then warns you, for example when the nightly backup fails or the disk fills up. The page is off until you give it a key.

## Turn it on

1. Make a key on the server:

   ```bash
   openssl rand -hex 32
   ```

2. Add it to `.env.production` in the install folder:

   ```bash
   EIGEN_METRICS_TOKEN=<your key>
   ```

3. Restart Eigen, so it reads the key:

   ```bash
   ./eigen restart
   ```

The page is now at `https://<your domain>/eigen/metrics`. It answers only a request that sends the key as a bearer token. To turn the page off again, remove the line and run `./eigen restart`.

## Let Prometheus read it

Add a job to `scrape_configs` in your Prometheus configuration:

```yaml
scrape_configs:
  - job_name: eigen
    scheme: https
    metrics_path: /eigen/metrics
    authorization:
      type: Bearer
      credentials: <your key>
    static_configs:
      - targets: ['eigen.example.com']
```

Prometheus can also read the key from a file: put `credentials_file: /path/to/key` in place of `credentials`. Reading the page once every 15 to 60 seconds is fine.

## What each number means

| Metric | What it tells you |
|---|---|
| `eigen_build_info{version}` | The version of Eigen the server runs. Always `1`. |
| `eigen_backup_last_success_timestamp_seconds` | When the newest backup without errors or warnings was made. It appears after the first one. |
| `eigen_backup_last_failed` | `1` when the last nightly backup failed |
| `eigen_backup_not_uploaded` | `1` when the last nightly backup did not reach your backup bucket |
| `eigen_disk_available_bytes` | Free space on the disk that holds Eigen's data |
| `eigen_disk_size_bytes` | The size of that disk |
| `eigen_users{kind}` | Accounts: `member`, `guest`, and `deactivated`. A deactivated account counts only as `deactivated`. |
| `eigen_active_users_7d` | Members who signed in or used Eigen in a browser in the last 7 days. Deactivated members don't count. |
| `eigen_active_users_30d` | The same for the last 30 days |
| `eigen_sign_in_failures_total{via}` | Failed sign-ins: `web` in the browser (passwords, codes, single sign-on and guest codes), `mail` from mail apps, `dav` from calendar, contacts, and file apps |
| `eigen_sign_in_refused_total{via}` | Sign-ins from `mail` or `dav` apps that Eigen turned away after too many failed attempts |

The two sign-in counts start at 0 each time Eigen restarts, as Prometheus expects. Use `increase()` or `rate()` on them, for example to warn when failed sign-ins jump within an hour. [Read the security log](/support/admin/security-log) to see who and from where.

`eigen_backup_last_success_timestamp_seconds` is missing until the first good backup, and an alert on its age never fires while it is missing. Alert on `absent(eigen_backup_last_success_timestamp_seconds)` too.
