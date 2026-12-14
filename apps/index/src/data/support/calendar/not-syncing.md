---
title: "Your calendar is not syncing"
description: "Fix CalDAV sync problems between Eigen Calendar and an external calendar app such as Apple Calendar, Thunderbird, or BusyCal."
type: troubleshooting
tags: [calendar, caldav, sync, troubleshooting, app-passwords]
related: [calendar/get-started]
order: 200
updated: 2026-12-14
---

A calendar app such as Apple Calendar or Thunderbird stays in step with Eigen over CalDAV. Most sync problems come down to the wrong address, the wrong password, or a calendar that CalDAV doesn't show.

## Check the connection settings

Open the [**Integrations** page](/space/services) in Space and find these values:

- **Server URL**, under **Calendar (CalDAV)**: the address for most calendar apps.
- **Server URL (Thunderbird)**: a longer address that points straight at your calendars, for Thunderbird and other apps that need it.
- **Username**, under **Sign-in**: your Eigen email address.

Copy the address from the page rather than typing it. A single wrong character stops the connection.

## Sign in with an app password

Sign in with an [app password](/support/connect/app-passwords). You can revoke one at any time without changing your main password.

1. Open the [**Integrations** page](/space/services) in Space.
2. In **New app password**, type a name, such as "Apple Calendar", and click **Generate**.
3. Copy the password now. It is shown only once.

In your calendar app, use your Eigen email address as the username and the app password as the password.

## Common problems

**The app asks for a password again and again, or shows `401 Unauthorized`.** The username or password is wrong. Check that the username is your Eigen email address. Then delete the app password on the Integrations page, generate a new one, and enter it in your calendar app.

**The address is refused, or the app can't find the account.** Copy the **Server URL** from the Integrations page again. Some apps, including Thunderbird, need **Server URL (Thunderbird)**: try that one.

**The app connects but shows no calendars.** CalDAV shows the calendars you own. Calendars shared with you and team calendars are in [Calendar](/calendar) in the browser.

**Events don't appear on the other side.** Many apps sync every few minutes rather than straight away. If events still don't appear after a minute or two, reconnect the account in your calendar app's settings, so it syncs everything again.
