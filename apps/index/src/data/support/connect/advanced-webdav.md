---
title: "Advanced WebDAV with rclone and Mountain Duck"
description: "Use rclone or Mountain Duck to mount your Eigen drives with better performance and reliability than the built-in WebDAV client in Finder or File Explorer."
type: how-to
category: WebDAV
tags: [webdav, drive, rclone, mountain-duck, sync, backup]
related: [connect/mount-drive-on-your-computer, connect/app-passwords]
crossSections: [drive]
order: 50
updated: 2026-12-13
---

On big folders, rclone and Mountain Duck are faster than Finder or File Explorer and keep the file list up to date. They connect to a drive with the same details as [Mount Drive on your computer](/support/connect/mount-drive-on-your-computer).

## Before you start

On the [**Integrations**](/space/services) page in Space, get two things:

- **The WebDAV URL** of the drive, under **WebDAV (Drive sync)**. Each drive needs its own connection.
- **An [app password](/support/connect/app-passwords).** Type a name under **App passwords**, such as `rclone`, and click **Generate**. Copy the password now: it's shown only once.

Your username is your Eigen email address.

## Connect with rclone

[rclone](https://rclone.org) is a free command-line tool for macOS, Windows, and Linux. It mounts a drive as a folder, and makes backups.

1. Run `rclone config` and add a new remote.
2. Choose **WebDAV** as the storage type.
3. Set **URL** to the WebDAV URL, **Vendor** to **Other**, **User** to your email address, and the password to the app password.

Then mount the remote as a folder:

```
rclone mount eigenDrive: /path/to/mountpoint --vfs-cache-mode full
```

Replace `eigenDrive` with the name of your remote, and `/path/to/mountpoint` with an empty folder. `--vfs-cache-mode full` lets desktop apps open and save files normally. On macOS, rclone needs [FUSE-T](https://www.fuse-t.org), and on Windows [WinFsp](https://winfsp.dev). Both are free.

Eigen documents show as folders in the mount. Open them in the browser to work on them.

## Connect with Mountain Duck

[Mountain Duck](https://mountainduck.io) is a paid app for macOS and Windows that mounts a drive in Finder or File Explorer and reconnects on its own.

1. Create a new WebDAV (HTTPS) bookmark.
2. Enter the server: the part of the WebDAV URL after `https://` and before the first `/`.
3. Enter the path: the rest of the URL, starting with `/webdav/`.
4. Enter your Eigen email address and the app password.
5. Save the bookmark and connect.

## Back up a drive with rclone

To copy everything from a drive to a folder on your computer:

```
rclone copy eigenDrive: /path/to/local/backup
```

To keep a folder in step with the drive, run `rclone sync` instead. It also removes files from the folder that are gone from the drive.

```
rclone sync eigenDrive: /path/to/local/backup
```

Both copy Eigen documents as folders, with their full contents.
