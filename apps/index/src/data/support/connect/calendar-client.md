---
title: "Set up Eigen Calendar in a calendar client"
description: "Sync your Eigen calendars with Apple Calendar, Thunderbird, or any CalDAV-compatible app using an app password."
type: how-to
category: CalDAV
tags: [calendar, caldav, sync, integrations, app-passwords, thunderbird, apple-calendar]
related: [connect/app-passwords, connect/overview]
crossSections: [calendar]
order: 40
updated: 2026-12-13
---

Keep your Eigen calendars in step with Apple Calendar, Thunderbird, or any other CalDAV app on your computer or phone. Events you add on either side appear on the other within a minute or two.

## Before you start

You need the server address and an app password.

**Copy the server address.** Open the [**Integrations** page](/space/services) in Space. Under **CalDAV (Calendar sync)** you find:

- **Server URL**: the address for most apps.
- **Server URL (Thunderbird)**: a longer address that points straight at your calendars, for Thunderbird.
- **Calendar — …**: one address per calendar, to add a single calendar.

Copy the address rather than typing it: one wrong character stops the connection.

**Make an [app password](/support/connect/app-passwords).** On the same page, type a name under **App passwords**, such as `My phone`, and click **Generate**. Copy the password now: it's shown only once.

You sign in with your Eigen **email address** as the username and the app password as the password.

## Connect in Apple Calendar

### macOS

1. Open the **Calendar** app and choose **File → Add Account**.
2. Choose **Other CalDAV Account** and click **Continue**.
3. Set **Account Type** to **Manual**.
4. Enter your Eigen **email address**, your app password, and the **Server URL**.
5. Click **Sign In**.

### iOS

1. Open **Settings** and go to **Calendar → Accounts → Add Account**.
2. Choose **Other**, then **Add CalDAV Account**.
3. Paste the **Server URL** into **Server**, and enter your Eigen **email address** and your app password.
4. Tap **Next**. iOS finds your calendars on its own.

## Connect in Thunderbird

1. In Thunderbird, open the **Calendar** tab and click **New Calendar**.
2. Select **On the Network** and click **Next**.
3. Choose **CalDAV** as the format.
4. Paste the **Server URL (Thunderbird)** into **Location**, and click **Find Calendars**.
5. Enter your Eigen **email address** and the app password when asked.
6. Tick the calendars you want and click **Subscribe**.

To add a calendar you make in Eigen later, add it as a new calendar in Thunderbird with its **Calendar — …** address.

## Which calendars sync

Your app shows the calendars you own. Calendars shared with you and team calendars stay in [Calendar](/calendar) in the browser.

## If it doesn't connect

**The server address is refused**: copy the full address again, with the `/` at the end. Thunderbird needs the **Server URL (Thunderbird)**.

**No calendars appear**: sign out of the account in your app and back in, so it looks for your calendars again.

**Your name or password is refused**: see [Fix authentication failures](/support/connect/auth-failures).
