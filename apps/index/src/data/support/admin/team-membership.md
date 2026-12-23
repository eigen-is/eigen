---
title: "How team membership and shared content work"
description: "Understand what a team is, what members can see and do, and how content is shared across the whole team."
type: overview
tags: [admin, teams, sharing, drive, calendar]
related: [admin/teams, admin/manage-members]
order: 40
updated: 2026-12-23
---

A team is a named group of members on your Eigen server. When someone shares something with a team, every member gets access straight away. Adding someone to the team gives them that access too, and removing them takes it away. To create and edit teams, see [Create and manage teams](/support/admin/teams).

## What a team gets

- **A team calendar**, which appears in Calendar for every member once an admin turns it on. The admin chooses what members can do: **Can edit** (add and edit events, and see private ones), **Can view** (see all events, with a private one only as "Busy", and not at all if it is also free), or **Free/busy** (see only when the team is busy).
- **A team Drive**, storage the team owns. It appears in the sidebar of Drive under **Team drives**, and every member can work in it.
- **An email address**, if an admin sets one up. Mail to it reaches each member as a copy, or lands in a [team mailbox](/support/mail/team-mailbox) the members share.
- **Quota overrides**, higher storage limits for its members than the server defaults. A member of several teams gets the highest.

## Roles

Every member has one of three roles. The role decides what they can do in Admin.

| Role | Can use Admin |
|---|---|
| Member | No |
| Admin | Yes: manage members, teams, and guests |
| Owner | Yes: everything, including server settings, onboarding, guest access, and single sign-on |

There is one owner: the person who completed the first-run setup.

## Share with a team

In the **Share** dialog of a file or folder in Drive, click **Share with team** and pick the team. Give it **Editor** or **Viewer**, the same as for one person. Anyone in at least one team sees the button.

Members can also share their own calendar with the team from Calendar.

## When a member leaves a team

They lose access to the files and folders shared with the team, the team Drive, the team calendar, and the team mailbox, also in their mail app. Their own files and calendars, and anything shared with them directly, stay as they are.

Guests are not members, so they are in no team. They see only what is shared with their email address. See [Enable and configure guest access](/support/admin/guests).
