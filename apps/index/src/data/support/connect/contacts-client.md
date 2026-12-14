---
title: "Set up Eigen Contacts in a contacts app"
description: "Sync your Eigen contacts with Apple Contacts or DAVx5 on Android using CardDAV and an app password."
type: how-to
category: CardDAV
tags: [contacts, carddav, sync, integrations, app-passwords, davx5, apple-contacts]
related: [connect/app-passwords, connect/overview]
crossSections: [contacts]
order: 45
updated: 2026-12-14
---

Keep your Eigen contacts in step with Apple Contacts on a Mac or iPhone, or with DAVx5 on Android. Changes go both ways, photos and labels included, within a minute or two.

## Before you start

You need your Eigen web address and an app password.

**Your web address** is the one you open Eigen with in the browser, such as `https://your-domain`. Contacts apps find your address book from it.

**Make an [app password](/support/connect/app-passwords).** Open the [**Integrations** page](/space/services) in Space, type a name in **New app password**, such as `My phone`, and click **Generate**. Copy the password now: it's shown only once.

You sign in with your Eigen **email address** as the username and the app password as the password.

## Connect in Apple Contacts

### macOS

1. Open the **Contacts** app and choose **Contacts → Add Account**.
2. Choose **Other Contacts Account** and click **Continue**.
3. Set **Account Type** to **Manual**.
4. Enter your Eigen **email address**, your app password, and your web address in **Server Address**.
5. Click **Sign In**. Contacts finds your address book and starts syncing.

### iOS

1. Open **Settings** and go to **Contacts → Accounts → Add Account**.
2. Choose **Other**, then **Add CardDAV Account**.
3. Enter your web address in **Server**, and your Eigen **email address** and app password.
4. Tap **Next**. iOS finds your address book on its own.

## Connect in DAVx5 on Android

1. Install **DAVx5** from your app store and open it.
2. Tap **+** and choose **Login with URL and user name**.
3. Enter your web address in **Base URL**, your Eigen **email address** as the user name, and your app password. Tap **Login**.
4. Turn on **Contacts** sync for the address book DAVx5 finds.
5. Allow DAVx5 to access your contacts if Android asks.

## If it doesn't connect

**The server address is refused**: use your plain web address, such as `https://your-domain`, with nothing after it. If the app still can't find the account, try `https://your-domain/.well-known/carddav`.

**No contacts appear**: give the app a minute for its first sync. In DAVx5, check that **Contacts** sync is on and that you allowed access to your contacts.

**A blank contact shows up**: some apps store contact groups as a hidden entry, which DAVx5 or Thunderbird can show as a blank contact. It's harmless.

**Your name or password is refused**: see [Fix authentication failures](/support/connect/auth-failures).
