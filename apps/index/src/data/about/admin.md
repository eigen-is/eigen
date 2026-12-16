---
title: Admin
description: People, teams, sign-in and backups, for the people who run the server.
---

eigen|admin⟩ is where you [run the server](/support/admin/get-started). Only admins see it. The owner is the admin who installed Eigen, and makes others admin to share the work. Admins look after people and teams. The owner also looks after the server itself: who may sign in and how, its settings and its backups.

::: video src="/data/about/media/admin-hero" caption="Saar's account beside the list of users, then the crew's team with its drive and its members."
:::

## Admins look after people

[Adding someone](/support/admin/manage-members) takes a name, a username and a first password, and the username is also their email address on your domain. When someone is locked out, you give them a new password, and they are signed out everywhere, so a lost laptop is locked out too.

Most of the work is in [teams](/support/admin/teams). A team has its own drive and can have its own calendar, so the shared files don't live in one person's folder. Everyone starts in the team named after your organization, so a new member finds the shared files at their first login. And when someone leaves and you delete their account, the team's files stay.

At the festival the whole crew is one team, and the three people who do stage and tech are a second, small one. Saar shares her notes on site access with that team rather than with three names, so whoever does stage and tech next year finds them too.

An admin can also [back up one person or one team](/support/admin/back-up-home) and [put just that account back](/support/admin/restore-home). The account as it was stays beside it as a safety copy, so even a restore can be undone.

::: video src="/data/about/media/admin-backup" caption="An admin backs up Saar's account, sees it verified, and deletes the backup again."
:::

When an account looks misused, admins read [the security log](/support/admin/security-log): who signed in, who failed to and what changed about accounts, one day at a time. The owner chooses how many days it is kept.

## The owner decides who signs in

If your organization already has a login system, the owner can connect it with [single sign-on](/support/admin/single-sign-on). Any login system that speaks OpenID Connect works, such as [Keycloak](https://www.keycloak.org) or [authentik](https://goauthentik.io). People with an address on your domain then sign in with the login they already have, and someone new gets an Eigen account at their first sign-in. The owner proves the domain is yours with a DNS record first. Admins and the owner keep a password of their own, so a broken login system never locks them out.

People from outside don't need an account at all. Share a file with an email address, and that person [signs in with a code](/support/admin/guests) Eigen mails them and sees only what you shared. Hein from the fencing hire needs the site plan to know where the fences go, so Saar shares it with him, and that is all he sees. The owner decides whether anyone may ask for a code, and how long a guest who stops coming is kept.

![Guests: Hein from the fencing hire, the one person from outside, with his email address](/data/about/media/admin-still-guests.webp)

For people who would like an account, the owner can turn on [a waitlist](/support/admin/waitlist). The landing page then shows Join waitlist next to Log in, and you invite the people you want.

## The owner keeps the server running

Turn on the nightly backup once, and Eigen [backs up the whole server](/support/self-hosting/back-up-and-restore) every night while people keep working. Each backup is checked after it is made, and a copy can go to an S3 bucket, so a dead disk doesn't take the backups with it. Putting one back is `./eigen restore`, on the same machine or a new one.

An [update](/support/self-hosting/update) is `./eigen update`. It makes a backup first and warns everyone who has Eigen open, and Eigen is down only for the switch. If the new version misbehaves, `./eigen rollback` goes back to the one before.

The [Settings page](/support/admin/server-settings) shows how the server is doing: its version, the free disk and when the HTTPS certificate runs out. It is also where you set [how much each person may store](/support/admin/storage-quotas).

::: carousel
![The top of Settings: the organization's name, how the server is doing and who Eigen's mail comes from](/data/about/media/admin-still-settings.webp)
![Backups: seven nightly backups kept, a bucket for copies, and a backup of the whole server made by hand, verified](/data/about/media/admin-still-backups.webp)
:::
