---
title: "Welcome new users with an email and a contact"
description: "Write the welcome message new users find in their Inbox, and add the owner to their contacts, from the Onboarding page in Admin."
type: how-to
tags: [admin, onboarding, email, users, contacts]
related: [admin/manage-members, admin/waitlist]
order: 105
updated: 2026-12-14
---

When a new account is set up, Eigen can put a welcome message in that person's Inbox and add the owner to their contacts. You set up both on the **Onboarding** page in Admin, which only the server owner sees: go to [Admin](/admin) and click **Onboarding** in the sidebar.

## Write the welcome email

The welcome email is under **New users**, on a server that hosts mailboxes.

1. Check that **Send welcome email** is on. It is on by default.
2. Edit **Welcome email subject**. It starts as `Welcome to {orgName}!`.
3. Edit **Welcome email body**. The message arrives formatted the way it looks here.
4. Click **Save**.

You can use these placeholders in both, and the same list shows under the body:

| Placeholder | Filled in with |
|---|---|
| `{name}` | The new user's name |
| `{orgName}` | Your organization's name |
| `{domain}` | Your server's domain |

The message lands in the new user's Inbox as their mailbox is created, from your organization's name. It works even before outgoing email is set up. A change you make later reaches the next new user, and resends nothing to people who already have an account.

## Add the owner to new users' contacts

Under **New users**, turn on **Add owner to new user contacts**, then click **Save**. It is off by default.

Each new user then starts with the owner in Contacts, so they have at least one address to write to on their first day.
