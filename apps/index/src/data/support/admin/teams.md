---
title: "Create and manage teams"
description: "Create a team in Admin, add and remove members, set up its email, and delete a team you no longer need."
type: how-to
tags: [admin, teams, members, mail]
related: [admin/manage-members, admin/team-membership, mail/team-mailbox]
order: 30
updated: 2026-12-17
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
   - **Calendar**: turn the team calendar on or off. Once it is on and saved, **Edit** also lets you choose what members can do: **Can edit**, **Can view**, or **Free/busy**.
   - **Team mail**: choose what happens with mail to the team, if your server hosts its own mail. See [Give a team a mail address](#give-a-team-a-mail-address).
   - **Notify members**: while it is on, every member gets a notification when someone asks for access to a file on the team's Drive.
   - **Quota overrides**: raise the storage limits of this team's members. Leave the fields empty to use the server defaults. See [Set storage quotas](/support/admin/storage-quotas).
3. Click **Save**.

## Give a team a mail address

A team can have its own address on your mail domain, such as `support@`. The option shows when your server hosts its own mail, and you choose what happens with the mail:

| **Team mail** | What happens | Good for |
|---|---|---|
| **Off** | The team has no address. | Teams that need no mail |
| **Copy to every member** | Each member gets a copy in their own inbox, and answers from their own address. | News everyone should see, such as `board@` |
| **Team mailbox** | Mail lands in one mailbox that every member opens in Mail and answers from as the team. | Questions one person picks up, such as `support@` |

1. On the **Teams** page, click the team, then click **Edit**.
2. Under **Team mail**, choose **Copy to every member** or **Team mailbox**.
3. In **Address**, type the part before the @.
4. With **Copy to every member**, turn on **Internal only** to accept mail only from people with a mailbox on this server.
5. Click **Save**.

With **Copy to every member**, mail goes to your organization's admins while no active member has a mailbox on this server, and the detail panel says so.

With **Team mailbox**, every member reads all its mail, also what came in before they joined. To read it yourself, add yourself to the team. Members find out how it works in [Work from a team mailbox](/support/mail/team-mailbox).

### Add email aliases

An email alias is one more address for the team, such as `contact@` or `press@` beside `support@`. Mail sent to an alias arrives just like mail sent to the team's main address: in the team mailbox, or as a copy to every member.

The **Email aliases** section shows once the team has a saved address. If it has none yet, choose a **Team mail** other than **Off**, type the address, and click **Save** first.

1. On the **Teams** page, click the team.
2. In the **Email aliases** section, click **Add**.
3. Type the part before the @ and click **Add**. A team can have up to 30.

To take one away, click the **×** button to the right of it, then click **Remove**. Mail to it is refused from then on, nobody can write from it any more, and someone else can get the address.

An address that a person or another team already uses can't be added, and neither can names reserved for the server, such as `admin` or `postmaster`.

Members of a team mailbox can also [write from an alias](/support/mail/team-mailbox#answer-as-the-team), and a reply starts from the alias the message was sent to, unless it also went to the main address or a second alias. A mail app always signs in with the team's main address.

### Change it later

You can switch at any time, and Admin tells you what changes before you save. When you turn a team mailbox off or switch it to copies, its mail stays on the server out of sight, and comes back when you choose **Team mailbox** again. Choosing **Off** removes the email aliases for good.

When you change the address, the old one stays under **Email aliases**, so its mail still arrives. Remove it there when you no longer need it. Members who open the team mailbox in a mail app sign in again with the new address.

### Use an address that is an account now

A team may take names like `support`, `info`, or `help`. To hand a shared account such as `sales@` to a team, move its mail out with a mail app first, then delete the account and give its address to the team.

## Delete a team

<div class="eigen-callout">

Deleting a team also deletes its drives with every file on them, its calendar, and its mailbox. It cannot be undone.

</div>

1. On the **Teams** page, click the team.
2. Under **Danger zone**, click **Delete team**.
3. Read the confirmation and click **Delete**.

The team named after your organization stays: its detail panel has no **Danger zone**.
