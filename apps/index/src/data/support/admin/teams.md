---
title: "Create and manage teams"
description: "Create a team in Admin, add and remove members, give it a mail address, and delete a team you no longer need."
type: how-to
tags: [admin, teams, members, mail]
related: [admin/manage-members, admin/team-membership]
order: 30
updated: 2026-12-11
---

Teams let you group members together so you can share files, folders, and calendars with everyone in the group at once. You manage teams from the [Admin app](/admin/teams).

## Create a team

1. Open the [Admin app](/admin/teams).
2. The **Teams** page lists every team in your organization. From another Admin page, click **Teams** in the sidebar to get there.
3. Click the **+** button (**Create team**) next to the search bar at the top of the list.
4. In the **Create team** dialog, type a name for the team in **Team name**.
5. Click **Create**, or press Enter. A team needs a name: without one, **Add a name** shows under the field and nothing is created.

The new team appears in the list. Click it to open its detail panel on the right. To go back to the full list, click **Close** (the **X**) in the toolbar above the detail panel, or press **Esc**.

## Add members to a team

1. On the **Teams** page, click the team in the list.
2. In the **Members** section of the detail panel, click **Add**.
3. In the **Add member to team** dialog, search by name or email address.
4. Click a person to add them. The dialog stays open, so you can add the next one.
5. Close the dialog when you are done.

## Add several people at once

1. Open the **Users** page from the sidebar.
2. Select the people. Hold Shift and click to select a range, or hold Ctrl (Command on a Mac) and click to add people one by one.
3. Right-click the selection and choose **Add to team…**. On a phone or tablet, press and hold a person's row to add that one person.
4. In the **Add to team** dialog, search for the team and click it.

Everyone you selected joins that team. An account marked **no organization** can't be selected, because only members of your organization can join a team.

## Remove a member from a team

1. On the **Teams** page, click the team in the list.
2. In the **Members** section, find the person you want to remove.
3. Click the **×** button to the right of their name.
4. Click **Remove** to confirm.

The team named after your organization has no **×** button, because every user is in it.

## Change one person's teams

1. On the [**Users**](/admin/users) page, click the person's name to open their detail panel.
2. The **Teams** section, under **Role**, lists the teams the person is in, the team named after your organization included, since everyone joins it.
3. To add them to a team, click **Add to team**, then click the team in the **Add to team** dialog. Teams the person is already in are not listed, and neither is the team named after your organization.
4. To take them out of a team, click the **×** button to the right of the team's name, then click **Remove** to confirm. The team named after your organization has no **×** button.

An account marked **no organization** has no **Teams** section.

## Edit team settings

1. On the **Teams** page, click the team in the list.
2. Click **Edit** at the top of the detail panel.
3. Change the **Team name** if needed. A team needs a name: an empty one shows **Add a name** under the field, and nothing is saved.
4. Under **Calendar**, turn the team calendar on or off, and set how much access members have: **Can edit**, **Can view**, or **Free/busy**.
5. If your server hosts its own mail, **Email address** gives the team an address of its own. See [Give a team a mail address](#give-a-team-a-mail-address).
6. **Notify members** is on for a new team. While it is on, every member gets a notification, and an email if your server sends them, when someone asks for access to a file on the team's Drive. Turn it off and nobody is told. Every new user joins the team named after your organization, so a request on its Drive reaches everyone.
7. Under **Quota overrides**, you can raise the storage limits of this team's members: **Mail, Contacts & Calendar (MB)** (**Contacts & Calendar (MB)** on a server without mailboxes), and **Default mount (MB)** for each member's own Drive. The team's own Drive keeps its own limit. Leave the fields empty to use the server defaults.
8. Click **Save**, or press Enter. A message says the team settings are saved. If the server refuses a change, the form stays open with your changes, so you can click **Save** again. **Cancel** closes the form without saving, and if you leave the page with unsaved changes, Eigen asks first.

## Give a team a mail address

A team can have its own address on your organization's mail domain, such as `support@`. Mail to it reaches every member with a mailbox on this server, each in their own inbox. The option shows only when your server hosts its own mail.

1. On the **Teams** page, click the team in the list.
2. Click **Edit** at the top of the detail panel.
3. Turn on **Email address**.
4. In **Address**, type the part before the @. Your mail domain shows after the field.
5. To keep out mail from other servers, turn on **Internal only**. Only people with a mailbox on this server can then send to the address, in the team or not. Mail from outside is refused, and the sender's mail server tells them so.
6. Click **Save**.

The detail panel shows the address next to **Email address**, with **(Internal only)** when that is on. To give the address up, edit the team and turn **Email address** off. Mail sent to it is then refused.

Each member gets one copy, even when a message also went to them directly or to another of their teams. Members whose address isn't on your mail domain get no copy. When no member has a mailbox on this server, the mail goes to your organization's admins instead, so it still reaches someone. The detail panel then says **No member has a mailbox on this server, so mail to this address goes to the organization's admins.**

When the team's calendar is on and its address takes mail from outside, the team is the organizer of each new event on its calendar that has guests. Invitations go out from the team's address, and a reply from a guest outside your server shows on the team's event and lands in every member's inbox too. With **Internal only** on, or with no address, the member who first adds guests to an event is its organizer.

Before you save, the form says what a change to a saved address does. Turning **Email address** off stops the team's events from sending updates to guests outside this server. Turning on **Internal only** means those guests can't reply any more. A new address frees the old one at once, and replies to the old one bounce.

A team may take names a person can't, such as `support`, `info` or `help`. A few, such as `admin` and `postmaster`, are reserved for everyone and show **This address is reserved**. An address a person's account already uses shows **This address is already in use**. To hand a shared account such as `sales@` to a team, move its mail out with a mail app first, then delete the account and give its address to the team.

## Delete a team

1. On the **Teams** page, click the team in the list.
2. Click the delete icon (a bin) in the toolbar at the top right of the detail panel.
3. Read the confirmation message and click **Delete**.

Deleting a team also deletes its drives with every file on them, and its calendar. It cannot be undone.

The team named after your organization, which everyone joins, can't be deleted. Its detail panel has no delete icon and says it is your organization's default team.

<div class="eigen-callout">

If you want to understand what access members gain or lose when a team is created or deleted, see [How team membership and shared content work](/support/admin/team-membership).

</div>
