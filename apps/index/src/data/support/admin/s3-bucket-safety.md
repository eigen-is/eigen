---
title: "Make an S3 bucket safe for Eigen"
description: "Use the Bucket safety panel to turn on versioning and an old-version cleanup rule for the S3 bucket that holds your files."
type: how-to
tags: [admin, storage, s3, settings, backup]
related: [admin/storage-quotas, admin/server-settings]
order: 70
updated: 2026-12-13
---

When Eigen stores files in an S3 bucket, it writes the whole file again on every save. Without versioning on the bucket, the previous copy is gone for good. The **Bucket safety** panel shows where the bucket stands and can set it right for you. Only the server owner can reach it.

## Open the panel

1. Sign in as the owner, go to [Admin](/admin), and click **Settings** in the sidebar.
2. Under **Defaults**, set **Storage type** to **S3 bucket**.
3. Fill in the **S3 configuration** form, and click **Test connection**.

When the test works, the **Bucket safety** panel appears below the form. The same form and panel appear when you give a team its own storage, under **Mounts** in the team's detail panel.

## What the panel tells you

The panel has two lines, each with a tick or a warning sign. **Versioning** protects your files. **Old-version cleanup** is about cost: a document someone works on all day leaves many old versions behind.

| The line says | What it means |
|---|---|
| Versioning: on | Old copies are kept, so an overwrite or a delete can be undone. |
| Versioning: off. Overwrites are permanent. | A save or a delete loses the old copy for good. |
| Versioning: suspended. New overwrites are permanent. | Earlier versions are still there, but nothing new is kept. |
| Old-version cleanup: expires versions after 30 days | A rule removes old versions after this many days, which keeps the cost down. |
| Old-version cleanup: no rule. Old versions grow forever. | You keep paying for every old version. |
| Old-version cleanup: another lifecycle rule is in place. | The bucket has a rule Eigen didn't write, and Eigen leaves it alone. |
| … cannot be read with this access key. | The key has no permission to read the bucket's settings. |

## Turn on safe defaults

1. Click **Enable safe defaults** at the top of the panel.
2. Under **Expire old versions after (days)**, set how many days old versions are kept. It starts at 30.
3. Click **Enable**.

Eigen turns on versioning for the whole bucket and adds one cleanup rule, which covers only the path in **Prefix** if you set one. More days gives you longer to recover a file, and costs more storage. Thirty days is a good start for most servers.

To change the number of days later, click **Change** at the end of the **Old-version cleanup** line.

## Set the bucket up by hand

When the access key can't change the bucket's settings, or the bucket already has a lifecycle rule of its own, the panel shows the same settings as `aws` commands instead of the button. Click the copy button on the commands and run them yourself, from a machine where the AWS command-line tool is set up for that provider. Keep the rule's ID as it is, so Eigen recognizes the rule as its own.

<div class="eigen-callout">

The lifecycle command replaces the bucket's whole lifecycle configuration. If the bucket already has rules you want to keep, add them to the command before you run it.

</div>

To check the bucket later, click **Test connection** again. The two lines always show what the bucket says right now.
