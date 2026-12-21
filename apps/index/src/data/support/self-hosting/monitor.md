---
title: "Monitor your server"
description: "Turn on Eigen's metrics page, let Prometheus, Zabbix, or another monitor read it, and learn what each number means."
type: how-to
category: Maintenance
tags: [self-hosting, monitoring, prometheus, zabbix, metrics, status]
related: [self-hosting/commands-and-files, self-hosting/back-up-and-restore]
order: 115
updated: 2026-12-21
---

Eigen has a metrics page that shows how the server is doing: the version, the backups, the disk, the accounts, and failed sign-ins. Your monitor reads that page and warns you when the backups stop or the disk fills up. The page is off until you give it a key.

The page uses the [Prometheus text format](https://prometheus.io/docs/instrumenting/exposition_formats/), which many monitors read, such as [Prometheus](https://prometheus.io), [Zabbix](https://www.zabbix.com), and [Telegraf](https://docs.influxdata.com/telegraf/v1/input-plugins/prometheus/). This article uses Prometheus as the example.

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

The page is now at `https://<your domain>/eigen/metrics`. It answers only a request that sends the key as a bearer token, in the header `Authorization: Bearer <your key>`. Reading it once every 15 to 60 seconds is fine.

To see what your monitor gets, ask for the page yourself:

```bash
curl -H "Authorization: Bearer <your key>" https://<your domain>/eigen/metrics
```

To turn the page off again, remove the line and run `./eigen restart`.

## Example: Prometheus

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

Prometheus can also read the key from a file: put `credentials_file: /path/to/key` in place of `credentials`.

Prometheus warns you by rules. These are a good start, and the same checks make sense in any monitor. Save them in a file and name that file under `rule_files` in your Prometheus configuration:

```yaml
groups:
  - name: eigen
    rules:
      - alert: EigenDown
        expr: up{job="eigen"} == 0
        for: 5m
      - alert: EigenBackupTooOld
        expr: time() - eigen_backup_last_success_timestamp_seconds > 2 * 86400
        for: 1h
      - alert: EigenNoBackup
        expr: up{job="eigen"} == 1 unless eigen_backup_last_success_timestamp_seconds
        for: 1h
      - alert: EigenBackupNotUploaded
        expr: eigen_backup_not_uploaded == 1
        for: 1h
      - alert: EigenDiskAlmostFull
        expr: eigen_disk_available_bytes / eigen_disk_size_bytes < 0.1
        for: 15m
```

`EigenBackupTooOld` warns you when the last good backup is more than two days old, and `EigenNoBackup` when there is none yet. They expect a backup every night, so [turn on nightly backups](/support/self-hosting/back-up-and-restore) first.

Alertmanager or Grafana then sends the warning to you.

## Use Zabbix

1. Make an item of the type **HTTP agent** that reads `https://<your domain>/eigen/metrics`, with the header `Authorization` set to `Bearer <your key>`.
2. For each number you want to follow, add a dependent item with the preprocessing step **Prometheus pattern**, and the name of the number as its pattern, such as `eigen_disk_available_bytes` or `eigen_users{kind="member"}`.
3. Add triggers for the warnings you want.

Zabbix explains each step in [Prometheus checks](https://www.zabbix.com/documentation/current/en/manual/config/items/itemtypes/http/prometheus).

<div class="eigen-callout">

Run your monitor on another server, and let it send warnings to an address or an app that doesn't run on this one. Then a warning still reaches you when this server is down.

</div>

## What each number means

**Version**

- `eigen_build_info{version}`: the version of Eigen the server runs. The value is always `1`.

**Backups**

- `eigen_backup_last_success_timestamp_seconds`: when the newest backup without errors or warnings was made. A backup you start yourself counts too. It appears after the first one.
- `eigen_backup_last_failed`: `1` when the newest nightly backup failed.
- `eigen_backup_not_uploaded`: `1` when the newest nightly backup should be in your backup bucket but isn't.

**Disk**

- `eigen_disk_available_bytes`: free space on the disk that holds Eigen's data.
- `eigen_disk_size_bytes`: the size of that disk.

**Accounts**

- `eigen_users{kind}`: accounts by kind: `member`, `guest`, and `deactivated`. A deactivated account counts only as `deactivated`.
- `eigen_active_users_7d`: members who signed in or used Eigen in a browser in the last 7 days.

**Sign-ins**

- `eigen_sign_in_failures_total{via}`: failed sign-ins. `web` is the browser, `mail` is mail apps, and `dav` is calendar, contacts, and file apps.
- `eigen_sign_in_refused_total{via}`: sign-ins from `mail` or `dav` apps that Eigen turned away after too many failed attempts.

The two sign-in counts start at 0 each time Eigen restarts, so watch how fast they rise, not the count itself. In Prometheus, `increase()` and `rate()` do that, for example to warn when failed sign-ins jump within an hour. [Read the security log](/support/admin/security-log) to see who and from where.
