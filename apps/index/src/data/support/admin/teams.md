---
title: "Create and manage teams"
description: "Create a team in Admin, add and remove members, give it a mail address, and delete a team you no longer need."
type: how-to
tags: [admin, teams, members, mail]
related: [admin/manage-members, admin/team-membership]
order: 30
updated: 2026-12-13
---

A team groups members, so people can share files, folders, and calendars with all of them at once. You manage teams on the [**Teams**](/admin/teams) page in Admin. What members get from a team is in [How team membership and shared content work](/support/admin/team-membership).

## Create a team

1. On the [**Teams**](/admin/teams) page, click the **+** button (**Create team**) next to the search bar.
2. Type a name in **Team name**.
3. Click **Create**.

The new team appears in the list. Click it to open its detail panel.

## Add members to a team

1. On the **Teams** page, click the team.
2. In the **Members** section, click **Add**.
3. Search by name or email address, and click a person to add them. The dialog stays open for the next one.
4. Close the dialog when you are done.

To add several people at once, select them on the **Users** page, right-click the selection, and choose **Add to team…**.

## Remove a member from a team

1. On the **Teams** page, click the team.
2. In the **Members** section, click the **×** button to the right of the person's name.
3. Click **Remove** to confirm.

Everyone is in the team named after your organization, so it has no **×** button.

You can also change one person's teams from their detail panel on the [**Users**](/admin/users) page, in its **Teams** section.

## Edit team settings

1. On the **Teams** page, click the team, then click **Edit** at the top of the detail panel.
2. Change what you need:
   - **Team name**.
   - **Calendar**: turn the team calendar on or off, and choose what members can do: **Can edit**, **Can view**, or **Free/busy**.
   - **Email address**: give the team an address of its own, if your server hosts its own mail. See [Give a team a mail address](#give-a-team-a-mail-address).
   - **Notify members**: while it is on, every member gets a notification when someone asks for access to a file on the team's Drive.
   - **Quota overrides**: raise the storage limits of this team's members. Leave the fields empty to use the server defaults. See [Set storage quotas](/support/admin/storage-quotas).
3. Click **Save**.

## Give a team a mail address

A team can have its own address on your mail domain, such as `support@`. Mail to it reaches every member with a mailbox on this server, each in their own inbox. The option shows when your server hosts its own mail.

1. On the **Teams** page, click the team, then click **Edit**.
2. Turn on **Email address**.
3. In **Address**, type the part before the @.
4. To accept mail only from people with a mailbox on this server, turn on **Internal only**.
5. Click **Save**.

Each member gets one copy. When no member has a mailbox on this server, mail goes to your organization's admins instead, and the detail panel says so.

A team may take names like `support`, `info`, or `help`. To hand a shared account such as `sales@` to a team, move its mail out with a mail app first, then delete the account and give its address to the team.

## Delete a team

<div class="eigen-callout">

Deleting a team also deletes its drives with every file on them, and its calendar. It cannot be undone.

</div>

1. On the **Teams** page, click the team.
2. Under **Danger zone**, click **Delete team**.
3. Read the confirmation and click **Delete**.

The team named after your organization stays: its detail panel has no **Danger zone**.
