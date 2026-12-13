---
title: "What a restore brings back for your calendars"
description: "What returns when an admin restores your account from a backup, and the handful of calendar settings you have to set again."
type: reference
category: Basics
tags: [calendar, backup, restore, caldav, sharing]
related: [admin/restore-home, calendar/share-calendar, connect/calendar-client]
order: 110
updated: 2026-12-13
---

When an admin puts your account back from a backup, your events come back whole. A few settings belong to a calendar rather than to its events, and those can need setting again.

## Your events

Every event comes back with every detail it had: the title, date and time, time zone, location, description, guests and reminders. A repeating event comes back as the whole series, including every occurrence you moved, changed or removed.

Your phone or laptop recognizes the events that come back, so it adds no second copy.

## Your calendars

A calendar's name and color normally come back with everything else. Sometimes Eigen has to rebuild your list of calendars from the calendar files. Then:

- A calendar your phone or desktop app created keeps the name that app gave it.
- A calendar you made in Eigen comes back called **Recovered calendar**. Rename it from **Edit calendar** in the sidebar.
- Colors are picked fresh. Change them in the same dialog.

## What you set again after a rebuild

- Who each calendar is shared with. See [Share a calendar](/support/calendar/share-calendar).
- Which calendars are hidden, and which one is your default.
- The calendars other people shared with you. Ask each owner to share again.

## Connected calendar apps

A calendar app connected over CalDAV downloads nothing twice after a restore. After a rebuild it syncs your calendars in full once, which changes nothing you see. See [Set up Eigen Calendar in a calendar client](/support/connect/calendar-client).

## The version before the restore

A restore puts your account back as it stood when the backup was taken. Anything you added since then is in the version from just before the restore, which Eigen keeps beside it. An admin can put that version back. See [Restore a user or team from a backup](/support/admin/restore-home).
