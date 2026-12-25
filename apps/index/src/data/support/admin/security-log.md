---
title: "Read the security log"
description: "See who signed in, who failed to, and what people and admins changed about accounts, one day at a time."
type: how-to
tags: [admin, security, sign-in, log]
related: [admin/get-started, admin/manage-members, admin/server-settings]
order: 95
updated: 2026-12-24
---

The security log shows who signed in to Eigen, who tried and failed, and what changed about people's accounts. Use it to look into an account you think someone misused. The owner and every admin can read it.

## What Eigen logs

- Every sign-in on the web, with its IP address and browser, and every one that failed.
- Every failed sign-in of a mail, calendar, contacts, or file app.
- Every change people make to their own password, two-factor, and app passwords.
- Every password Eigen removes because a member now signs in with [SSO](/support/account/sign-in-with-sso).
- What admins, the owner, and `./eigen` on the server change about accounts, teams, settings, and backups.
- Every account your [login system](/support/self-hosting/add-and-remove-people-with-scim) makes or deactivates.

A sign-in of a mail, calendar, contacts, or file app that went through is not logged. Neither is what people do in their files.

## Read a day

1. Open [Admin](/admin) and click **Security log** in the sidebar.
2. The page shows today, newest line first. Each row says what happened, with its time in UTC, and under it who acted and the IP address it came from. A refused sign-in has a red **Failed**.
3. To narrow the day down, pick **Sign-ins**, **Own changes**, or **Admin** from the dropdown in the top-right corner of the toolbar. **All** shows every line.
4. Click a row to see the whole line, with its time on your clock and in UTC. To close it, click **Close** (the **X**), or press **Esc**.

To see another day, click **Previous day** or **Next day**, the arrows at the right of the toolbar, and click **Today** to come back. Days run from midnight to midnight UTC. You can go back as far as the log keeps.

On a phone, and while a line is open beside the list, **Today** and the four filters fold into the **⋮** button (**View options**) on the right of the toolbar.

## How long the log is kept

Eigen keeps 90 days of the log. The owner can change this under **Security log** in [Settings](/support/admin/server-settings#security-log), from 30 to 365 days. Every backup holds its own copy of the log.

## Notes above the list

- A day of more than 5,000 lines shows only its last 5,000, and the page says how many there are. Pick a filter to find the lines you need.
- A line Eigen can't read, for example one cut off when the server's disk was full, is left out, and the page says how many.
- When Eigen can't write to the log, a red note says since when. New lines are lost until it can, so check the free disk space on the server.

<div class="eigen-callout">

Every admin can read the whole log, the owner's sign-ins, IP addresses, and browsers included.

</div>
