---
title: About Eigen
description: A self-hosted alternative to Google Workspace. Ten apps on your own server, open source under the MIT license.
rows:
  mail: Email on your own domain, also in the mail app you already use.
  drive: Your files and your team's, shared when you want.
  docs: Documents you write together, saved as you type.
  sheets: A budget you fill in together, with formulas and charts.
  slides: Decks you build together and present from the browser.
  vector: A whiteboard for sketches, plans and diagrams.
  calendar: Meetings, guests and shifts, synced to your phone.
  contacts: Your address book and your team's, synced to your phone.
  chat: A room for every team, to talk the work over.
  stickies: A board that shows who does what.
  admin: People, teams, storage and backups, for whoever runs the server.
---

Eigen is a self-hosted alternative to Google Workspace. Your mail, files and calendar live on your own server. It syncs with the apps you already use over IMAP, SMTP, CalDAV, CardDAV and WebDAV, and it opens and saves Word, Excel, PowerPoint and OpenDocument files.

You can try it without installing anything at [demo.eigen.is](https://demo.eigen.is). It is a shared workspace that resets every hour.

Eigen is pre-1.0, so do not trust it yet with data you cannot afford to lose. To run it you need one Linux server with Docker and 2 GB of RAM.

## The apps

Write a plan, work out the budget and draw a map of the festival grounds. Turn it into slides and talk it through with your team. Everyone can work in the same file at the same time, and you see what others type while they type it.

These pages follow one team: the volunteers who organize the Tuimel Festival, a small arts and music festival. The festival is not real, and it is always three weeks away. The files you see are the team's plan, budget and map, and you find the same files in the [demo](https://demo.eigen.is).

All the apps use one login and look alike, so once you know one, you know them all. A chart you copy from the budget pastes into the plan or onto a slide, and it stays a chart you can edit.

::: apps
:::

## Keep your mail and your login

Host your mailboxes on Eigen, or [leave them at the provider you have](/support/self-hosting/keep-your-mail) and use the other apps. Either way Eigen can send through [a mail relay](/support/self-hosting/mail-relay), a service whose servers other providers already know, which helps to keep your mail out of spam.

If your organization has a login system, such as Keycloak, authentik or Authelia, people sign in to Eigen with [the login they already have](/support/admin/single-sign-on). Single sign-on is part of Eigen, like everything else: there is no paid edition.

## Support the project

Eigen is independent, and sponsorship goes straight into building it. You can sponsor through [GitHub Sponsors](https://github.com/sponsors/eigen-is) or [Open Collective](https://opencollective.com/eigen). Choose Open Collective if your organization needs an invoice.

You can also help by running Eigen and telling me what you find: open an issue on [GitHub](https://github.com/eigen-is/eigen/issues) or mail me at [reinder@eigen.is](mailto:reinder@eigen.is).
