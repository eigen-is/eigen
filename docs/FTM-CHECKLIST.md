# Eigen against the Follow the Money checklist

> **TLDR:** Follow the Money published a checklist of 228 requirements for an organisation that wants to leave Google Workspace. Eigen is scored against every row, honestly, and each gap names the proposal or roadmap row that would close it, or says there is none. Eigen is strong on documents, Drive, calendar, contacts and the open protocols. It is weak on admin and security controls and on mail rules, and it has no video meetings, no AI and no desktop or mobile apps. As a supplier it fails most of the organisation rows: it is a young, pre-1.0 project with one maintainer.

The checklist is the public sheet [Checklist Google Workspace-alternatieven](https://docs.google.com/spreadsheets/d/1J4jPJWUT8hyIvvoR8Qvuv2nEQOTDX1mJsSNM5ZBdw6w/edit?gid=0#gid=0), first published 14 October 2026 and updated 21 October 2026. Follow the Money wrote it from their own needs, for an organisation of about 80 people. It holds no scores and no priorities, so the score says only whether Eigen does a thing, not how much it matters. The requirements in the tables are short English renderings of the Dutch rows. The numbers count from the first requirement, so number 1 is row 7 of the sheet.

Every row was checked in the code, not only in the docs, on 15 November 2026, and a row is updated when what it asks for ships. A status means:

| Status | Meaning |
|---|---|
| Yes | Built, and a user or admin can reach it today |
| Partly | Some of it is built; the notes say what is missing |
| No | Not built |
| Operator | Up to whoever runs the server, not to Eigen's code; the notes say what Eigen offers toward it |
| n/a | Does not apply to software you host yourself |

The plan column names a proposal in `docs/proposals/` or a row in a backlog. A proposal is a design, not a promise: most are not built, and some are shelved on purpose. "None" means no proposal or roadmap row covers the gap today.

## The score per section

| Section | Rows | Yes | Partly | No | Operator or n/a |
|---|---|---|---|---|---|
| Security | 13 | 5 | 1 | 5 | 2 |
| Admin | 26 | 12 | 6 | 8 | 0 |
| Supplier | 19 | 3 | 3 | 11 | 2 |
| Webmail | 19 | 12 | 3 | 4 | 0 |
| Calendar | 17 | 7 | 2 | 8 | 0 |
| Contacts and tasks | 4 | 3 | 1 | 0 | 0 |
| Documents | 22 | 14 | 6 | 2 | 0 |
| Word processing | 10 | 8 | 0 | 2 | 0 |
| Spreadsheets | 16 | 12 | 0 | 4 | 0 |
| Presentations | 11 | 6 | 2 | 3 | 0 |
| Video meetings | 18 | 0 | 0 | 18 | 0 |
| Chat | 24 | 10 | 5 | 9 | 0 |
| AI | 4 | 0 | 0 | 4 | 0 |
| Platforms | 15 | 5 | 4 | 6 | 0 |
| Migration | 5 | 1 | 3 | 1 | 0 |
| Integrations | 5 | 1 | 0 | 4 | 0 |
| **Total** | **228** | **99** | **36** | **89** | **4** |

## Where the gaps are, and which ones have a plan

Nearly half of the gaps have no plan. The proposals that do exist cover a handful of rows each, and several cover a row only in part. Read this list before quoting a proposal as the answer to a row.

| Proposal or backlog row | Status | Rows it would close | What it would not close |
|---|---|---|---|
| Single sign-on ([SSO.md](SSO.md)) | Built (issue #16). What is left, such as SAML and mapping groups to teams, is in [SSO.md § What we could add next](SSO.md#what-we-could-add-next) | Sign-in to Eigen with the organisation's own identity provider over OIDC, and accounts made on first sign-in or over SCIM, which also deactivates the people who leave, so rows 22 and 219 in part | Row 224 asks the opposite: Eigen as the identity provider for other services. Eigen's SSO makes Eigen a client of another provider. It builds on the identity change of 0.5.0, which names a member by id |
| [PROPOSAL_SCRIPTING_PLATFORM.md](proposals/PROPOSAL_SCRIPTING_PLATFORM.md) | Not started, size L; [ROADMAP-POST-1.md](ROADMAP-POST-1.md) | Scripts in JavaScript over a list of actions that checks permissions. Phase 2 lets an outside assistant such as Claude write and run scripts over MCP, so it can read and change a user's files, mail and calendar with that user's rights: rows 201 and 202, in part. Its tokens give rows 226 and 227 an API, and its admin switch is a central off switch, row 203. Phase 4 is an assistant inside Eigen, a chat sidebar with a model the admin or the user connects (row 200) | The actions leave out Chat, so row 228 stays open. Its OAuth server serves MCP clients only, not sign-in elsewhere (row 224) |
| Team mail ([MAIL.md](MAIL.md#a-team-mailbox-is-one-mailbox-its-members-share)) | Built. A team's mail goes to every member as a copy, or to a mailbox the members share, and a team can have aliases whose mail goes the same way and which a team mailbox writes from | Distribution lists (rows 18 and 60) and shared mailboxes (rows 19 and 61), and a team calendar that invites outside guests as the team | Personal aliases (rows 20 and 59), which [PROPOSAL_MAIL_ALIASES.md](proposals/PROPOSAL_MAIL_ALIASES.md) plans |
| [MAIL.md § What we could add next](MAIL.md#what-we-could-add-next) | Not built, not planned. The spam filter itself is built (rows 7 and 9) | Rejection of the worst spam at the door, and training from mail clients over IMAP (row 9, in part) | Malware scanning (row 10) |
| Public links ([ACL.md](ACL.md#a-public-link-opens-a-path-to-anyone-without-a-login)) | Built, raised by the owner because users ask for it again and again | A view-only link that needs no account (row 106) | Edit links are a possible phase 2 |
| [PROPOSAL_CALENDAR_IMPORT.md](proposals/PROPOSAL_CALENDAR_IMPORT.md) | File import built, subscriptions not; ROADMAP.md row "Calendar subscriptions" | Subscribing to an outside calendar feed (row 82) | Sharing a calendar with outside people (row 81) |
| [PROPOSAL_PORTABLE_DOCUMENTS.md](proposals/PROPOSAL_PORTABLE_DOCUMENTS.md) | Not built; ROADMAP.md row | A document downloaded as one file and uploaded on any Eigen server (row 55, in part) | Chat rooms have no export |
| [PROPOSAL_EXTERNAL_MAIL_PROVIDER.md](proposals/PROPOSAL_EXTERNAL_MAIL_PROVIDER.md) | Not built, waits for SSO's Microsoft and Google sign-in; a [ROADMAP.md](ROADMAP.md#p1-high-value-per-effort-start-next) P1 row | Eigen's Mail on a mailbox at another provider, which eases a migration | A one-shot IMAP import (row 220), which it calls separate, smaller work |
| [PROPOSAL_VIDEO_CALLS.md](proposals/PROPOSAL_VIDEO_CALLS.md) | Not built, and recommended for after 1.0 | Calls in a document, a chat or a team, and meetings by link: rows 158 to 164, 166, 169, 173 to 175 and 196, and row 168 in part, as people can be removed and not muted | Recording and transcription (rows 170 and 171), more than 25 people (row 172), a blurred background and reactions (rows 165 and 167) |
| [DOCS-TODO.md](DOCS-TODO.md) "Suggesting mode (track changes)" | Not built, size XL | Suggested changes in Docs (row 128), and part of who changed what (row 112) | |
| ROADMAP.md "Search: full chat history", "Search: calendar events", "Comments: a mention sends no mail" | Not built, each small | Rows 187, 92 and 127 | |

On 15 November 2026 the owner turned the gaps an organisation meets first into roadmap rows: a view-and-comment role and CSV in Sheets in P1, and four packs between P1 and P2 ([ROADMAP.md § Packs from the Follow the Money checklist](ROADMAP.md#packs-from-the-follow-the-money-checklist)):

| Pack | What it brings | Checklist rows |
|---|---|---|
| [Security pack](ROADMAP.md#security-pack) | Password rules, passkeys and hardware keys, a recovery address with forgot password, malware scanning | 2, 8, 10, 31, 34 to 37 |
| [Mail pack](ROADMAP.md#mail-pack) | Aliases for a person, forwarding and rules, conversation view | 20, 59, 62, 63, 67, 74, 75 |
| [Admin pack](ROADMAP.md#admin-pack) | Bulk import, a quota per user, handing a leaver's files to someone else | 22, 25, 39, 113, 114, 219 |
| [Calendar pack](ROADMAP.md#calendar-pack) | Reminders, a video link to an outside meeting server, colleagues' free time, working hours, week start, subscriptions, a read-only feed, search | 81, 82, 84, 85, 89, 90, 92, 93, 174 |

These gaps still have no proposal and no roadmap row:

- **Security and admin:** an Advanced Protection mode, encryption at rest (an operator can encrypt the disk or bucket), end-to-end encryption, more than one mail domain, an org-wide mail log, and alerts on a possible break-in.
- **Mail:** labels.
- **Calendar:** rooms and booking pages.
- **Sheets and slides:** pivot tables, protected ranges, slide layouts.
- **Video meetings:** recording, transcription, more than 25 people, a blurred background and reactions.
- **Chat:** threads (the `replyTo` column exists, with no interface), pinning, mute, presence, formatting, code blocks, reactions, custom emoji and retention.
- **Platforms and integrations:** desktop and mobile apps, Eigen as an identity provider, and webhooks into Chat.

## What to work on, and what to leave

Not every gap is worth closing. The checklist measures Google Workspace parity, and part of it is not what Eigen is for. The gaps fall in four groups.

- **Small fixes every organisation expects.** Each is a small unit, and most build on what exists: reminders in Calendar, forgot password by mail, and CSV in Sheets. They are spread over the packs and P1 so each lands with its domain.
- **What blocks an organisation of 80 people.** Aliases for a person, forwarding, a view-and-comment role, and handing over a leaver's files. These are the larger rows of the packs and P1.
- **Connect, don't build.** Video is a link to a Jitsi or BigBlueButton server the admin names (calendar pack). AI is phase 2 of [PROPOSAL_SCRIPTING_PLATFORM.md](proposals/PROPOSAL_SCRIPTING_PLATFORM.md): the user's own assistant works on their data over MCP, under their rights, and Eigen sends nothing to a provider it chose. Notifications on desktop and phone come from a service worker with web push, not from native apps.
- **Say no out loud.** Native desktop and mobile apps, ISO certification, failover, end-to-end encryption, booking pages, custom emoji, live transcription and password expiry. The supplier rows are not a code question: who stands behind Eigen, a hosting partner or funding, decides them.

For a newsroom like Follow the Money the security rows weigh most, which is why the security pack comes first.

## Security

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 1 | 2FA with an authenticator app | Yes | better-auth's `twoFactor` plugin, set up in Space under Security, with recovery codes and "Trust this device" | |
| 2 | Hardware security keys | No | No passkey or WebAuthn plugin | [Security pack](ROADMAP.md#security-pack) |
| 3 | An equivalent of Advanced Protection for high-risk accounts | No | No stricter mode per account | None |
| 4 | Encryption in transit | Yes | Caddy serves HTTPS with Let's Encrypt. Mail submission and IMAP require TLS; server-to-server mail on port 25 uses TLS when the other side offers it | |
| 5 | Encryption at rest | No | Eigen encrypts nothing it stores: files are plain on disk, S3 gets no server-side encryption setting, and backup archives are not encrypted. Disk or bucket encryption is left to the operator | None |
| 6 | End-to-end encryption | No | None in mail, files or chat; no S/MIME or PGP | None |
| 7 | SPF, DKIM and DMARC for the mail domains | Yes | Outgoing mail is DKIM-signed by OpenDKIM, and the help center lists the SPF, DKIM and DMARC records. With the spam filter on, which setup adds with mail unless the operator answers no, rspamd checks SPF, DKIM and DMARC on mail that arrives and scores a failure; nothing is rejected for one. Behind Docker Desktop's or rootless Docker's gateway the SPF check is off ([MAIL.md](MAIL.md#the-docker-gateway-is-scored-without-its-address)) | |
| 8 | A process for account recovery | Partly | Recovery codes for 2FA, an admin or `./eigen reset-2fa` can remove 2FA, and an admin or `./eigen reset-password` can set a new password. There is no "forgot password" mail a user can request themselves | [Security pack](ROADMAP.md#security-pack), through a recovery address |
| 9 | Spam filtering of incoming mail | Yes | With the spam filter on, rspamd scores mail from other servers and delivery files spam in Junk; Report spam and Not spam in the web app teach it ([MAIL.md](MAIL.md#rspamd-scores-only-what-other-servers-send-on-port-25)). Nothing is rejected at the door, and a move to Junk in a mail client over IMAP teaches nothing | None, see [MAIL.md § What we could add next](MAIL.md#what-we-could-add-next) |
| 10 | Malware scanning of mail and stored files | No | No ClamAV or similar | [Security pack](ROADMAP.md#security-pack) |
| 11 | Backups in more than one physically separate place | Operator | One server backup per day, with retention, which can go to an S3 bucket of its own ([BACKUP.md](BACKUP.md)). Where that bucket lives is up to the operator | |
| 12 | Failover to another location when a data center fails | Operator | No replication or failover. A server archive can be restored onto another machine by hand | None |
| 13 | Regular (security) updates | Yes | Frequent releases, installed with `./eigen update`, which backs up first, and undone with `./eigen rollback`. The operator runs it; nothing updates itself | |

## Admin

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 14 | A central admin console | Yes | The Admin app: users, guests, teams, server settings, waitlist and backups | |
| 15 | Create and delete users | Yes | | |
| 16 | (Temporarily) deactivate users | Yes | Admin's Deactivate closes every way in, browser, SSO, mail, calendar and file apps, and keeps the account and its data; Reactivate lets the person in as before ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#deactivate-closes-every-way-in-and-keeps-everything)) | |
| 17 | Groups to share files and folders with | Yes | Teams, which a file or folder can be shared with | |
| 18 | Distribution lists | Yes | An org admin gives a team an address, and mail to it reaches each member with a mailbox here as their own copy, and the org admins while no active member has one ([MAIL.md](MAIL.md#copy-to-every-member-is-a-rewrite-in-postfixs-lookup)). Only the team's members are on the list | |
| 19 | Shared mailboxes | Yes | An org admin gives a team a mailbox, which every member opens in Mail or a mail app and answers from as the team ([MAIL.md](MAIL.md#a-team-mailbox-is-one-mailbox-its-members-share)). Who may open it is who is in the team | |
| 20 | Mail aliases for users | No | One address per user, with no aliases and no sending as another address from your own mailbox | [Mail pack](ROADMAP.md#mail-pack) |
| 21 | Set other users' rights centrally | Partly | An admin sets a member's role (admin or member) and their teams, which decide team-drive access. Nothing finer | None |
| 22 | Manage users in bulk | Partly | Admin selects several users to add them to a team at once, and has no import and no other bulk edit. A login system can add people and deactivate the ones who leave, over SCIM ([SSO.md](SSO.md#a-login-system-deactivates-the-people-it-removes-over-scim)) | [Admin pack](ROADMAP.md#admin-pack) |
| 23 | Add more than one domain | No | One mail domain, fixed at setup (`MAIL_DOMAIN`) | None |
| 24 | Storage use per user | Yes | A disk column in the users table and usage bars per user | |
| 25 | A storage quota per user | Partly | A server-wide default and per-team overrides ([QUOTA.md](QUOTA.md)); no quota per user | [Admin pack](ROADMAP.md#admin-pack) |
| 26 | Manage access to shared team folders centrally | Yes | Admins add team drives and team members | |
| 27 | End a user's sessions remotely | Yes | An admin's **Sign out everywhere** ends a person's sessions, app passwords and trusted browsers and closes their open mail connections, without a new password. A user sees their signed-in browsers in Space and signs out one or all the others | |
| 28 | Help a user back in who lost their sign-in | Yes | An admin can set a new password, and can remove 2FA for a member who lost both authenticator and recovery codes, never an admin's or the owner's; `./eigen reset-2fa` removes a locked-out admin's or owner's | |
| 29 | Audit or admin logs | Yes | Admin's Security log shows what admins, the owner, `./eigen` and a login system changed, a day at a time, kept 30 to 365 days ([SECURITY-LOG.md](SECURITY-LOG.md)) | |
| 30 | Suspicious or failed sign-ins | Partly | The Security log shows failed sign-ins with their IP address, on the web and in mail, calendar, contacts and file apps. Nothing marks one as suspicious. Rate limits and the optional fail2ban block attempts | None, see [SECURITY-LOG.md § What we could add next](SECURITY-LOG.md#what-we-could-add-next) |
| 31 | Accounts with weak security, such as no 2FA | Partly | The users table has a 2FA column that sorts everyone without 2FA together. Nothing else about an account's security shows | [Security pack](ROADMAP.md#security-pack) |
| 32 | Alerts on possible incidents or compromised accounts | No | The owner is alerted only about backups, the mail queue and a drive that can't open. A Prometheus monitor of the operator's own can warn when failed sign-ins jump | None, see [SECURITY-LOG.md § What we could add next](SECURITY-LOG.md#what-we-could-add-next) |
| 33 | Require 2FA for everyone or for some groups | Yes | One switch in Admin for everyone who signs in with a password ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#required-2fa-leaves-a-session-only-the-setup)). There is no choice per group | |
| 34 | Require hardware keys for some users | No | Hardware keys are not supported (row 2) | [Security pack](ROADMAP.md#security-pack) |
| 35 | A central password policy | No | Only a fixed minimum of 8 characters | [Security pack](ROADMAP.md#security-pack) |
| 36 | Password expiry | No | Left out on purpose: NIST SP 800-63B advises against forced periodic changes | [Security pack](ROADMAP.md#security-pack) |
| 37 | Force a user to change their password | No | An admin can only set a new password for them | [Security pack](ROADMAP.md#security-pack) |
| 38 | An org-wide view of sent and received mail with delivery status | No | Only the Postfix logs (`./eigen logs postfix`) and the queue monitor | None |
| 39 | Keep a leaver's mail, calendars and files and hand them to someone | Partly | An admin can download a leaver's home as an archive before deleting them. Nothing hands that data to another user, and deleting a user deletes their home | [Admin pack](ROADMAP.md#admin-pack) |

## Supplier

Eigen is open-source software, MIT licensed, that an organisation hosts itself or has a hosting partner run. Most of these rows ask about a supplier, and the Eigen project is not one: there is no hosted offering, no paid support and no contract. The first commit is from 7 March 2025, the latest release is 0.5.2, and nearly every commit is by one maintainer, who builds it in their spare time. A hosting partner could take on the SLA, support, DPA and certification rows; the project rows 40 to 42 stay as they are.

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 40 | Continuity doesn't depend on individual people | No | One maintainer. The MIT license lets anyone fork and carry on | None |
| 41 | Offered for at least 5 years | No | Under two years, and before 1.0 | |
| 42 | At least one customer with 80 or more users | No | No reference customer. The only instance the project runs is the demo, which resets every hour | |
| 43 | An SLA | No | The software comes with no warranty | |
| 44 | At least 99.9% availability in the SLA | No | Depends on whoever runs it | |
| 45 | ISO 27001 or an equal certification | No | `SECURITY.md` gives a private channel for reporting vulnerabilities, nothing more | |
| 46 | Support by mail or tickets | No | GitHub issues and the maintainer's address, best effort | |
| 47 | Support during Dutch office hours | No | | |
| 48 | A set response time for critical incidents | No | `SECURITY.md` aims to reply to a vulnerability report within a week | |
| 49 | Help with onboarding and migration | Partly | No service, but help-center guides for self-hosting and for moving an Eigen server | |
| 50 | A public status page | No | An admin can link the landing page to a status page of their own, and `./eigen status` shows the server's state | |
| 51 | Customers told about major incidents | No | The changelog, release notes and GitHub security advisories | |
| 52 | Price per user known in advance | Yes | Free: the license costs nothing | |
| 53 | Extra costs such as storage or onboarding known in advance | Yes | The project charges nothing. Servers, storage and a mail relay cost what the host charges | |
| 54 | Monthly or yearly notice, no multi-year contract | Yes | There is no contract | |
| 55 | Export in common formats so moving away is possible | Partly | Documents export to docx, xlsx, pptx, PDF and HTML, calendars to .ics, contacts to .vcf, mail to .eml and over IMAP, files over WebDAV or a folder at a time as a zip, and the stored formats are open. Stickies boards and chat rooms have no export | [PROPOSAL_PORTABLE_DOCUMENTS.md](proposals/PROPOSAL_PORTABLE_DOCUMENTS.md) |
| 56 | A data processing agreement | n/a | An organisation that hosts Eigen itself is its own processor; a hosting partner would sign one | |
| 57 | An up-to-date list of subprocessors | n/a | The software sends nothing anywhere of its own accord: no telemetry. S3 and a mail relay are the operator's choice | |
| 58 | A set process for reporting data breaches and incidents | Partly | `SECURITY.md` covers reporting a vulnerability, not telling customers of a breach | |

## Webmail

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 59 | Send and receive with an alias on your account | No | One address per user | [Mail pack](ROADMAP.md#mail-pack) |
| 60 | Send to and receive through a distribution list | Yes | Mail to a team's address reaches each member with a mailbox here as their own copy, and the org admins while no active member has one. A member answers from their own address; answering as the team takes a team mailbox | |
| 61 | Open a shared mailbox and read and send from it | Yes | Members switch to the team's mailbox at the top of Mail's sidebar, and what they send there goes out from the team's address | |
| 62 | Forward mail automatically | No | Forward is a button only | [Mail pack](ROADMAP.md#mail-pack) |
| 63 | Rules to tag or forward mail | No | No Sieve and no rules | [Mail pack](ROADMAP.md#mail-pack) |
| 64 | Folders and/or labels | Partly | Folders show and take messages by move or drag, and the web app makes, renames and deletes folders. No labels | None |
| 65 | An automatic away reply | Yes | Set in Space under Mail, with a first and an optional last day. Each sender gets it once, while the spam filter runs | |
| 66 | A mail signature | Yes | Set in Space under Mail | |
| 67 | Conversation view | No | The list is flat, one row per message | [Mail pack](ROADMAP.md#mail-pack) |
| 68 | Full-text search of the mailbox | Yes | SQLite full-text search, from the folder's search box and ⌘K | |
| 69 | Filter search results by sender and recipient | Yes | `from:` and `to:` | |
| 70 | Filter search results by date and attachments | Yes | `after:`, `before:` and `has:attachment` | |
| 71 | Add attachments | Yes | From the device, from Drive or by paste | |
| 72 | Preview received attachments | Yes | Images, PDF, video, audio, text, .vcf, .eml and .ics | |
| 73 | Download received attachments | Yes | Download, Save to Drive and Save all | |
| 74 | See and use a sender's or recipient's contact details from the mail | Partly | Addresses open a new mail and the composer suggests contacts. No contact card and no "add to contacts" | [Mail pack](ROADMAP.md#mail-pack) |
| 75 | View and accept or decline an invitation from the mail | Partly | The mail shows the invitation with "View in Calendar"; accepting happens in Calendar | [Mail pack](ROADMAP.md#mail-pack) |
| 76 | Drag attachments into the mail | Yes | | |
| 77 | Stop senders seeing through images and tracking pixels whether a mail was opened | Yes | Remote images wait until the reader clicks Load images ([MAIL.md](MAIL.md)) | |

## Calendar

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 78 | Several calendars | Yes | | |
| 79 | Share a calendar with colleagues | Yes | With people or a team | |
| 80 | Calendars shared with the whole organisation | Yes | An admin turns on a team calendar, and the default team holds every user | |
| 81 | Share a calendar with outside people | No | Shares reach only Eigen users; guests have no calendar, and there is no public feed | [Calendar pack](ROADMAP.md#calendar-pack) "A read-only feed of one calendar", in part |
| 82 | Subscribe to outside calendars by iCal link | No | Only a one-off .ics import | [PROPOSAL_CALENDAR_IMPORT.md](proposals/PROPOSAL_CALENDAR_IMPORT.md); ROADMAP.md "Calendar subscriptions"; [Calendar pack](ROADMAP.md#calendar-pack) |
| 83 | Who may view or edit, per calendar | Yes | Free/busy, read or write, per person or team | |
| 84 | Working hours and work location | No | | [Calendar pack](ROADMAP.md#calendar-pack) |
| 85 | See colleagues' availability when planning | Partly | Only when a colleague has shared their calendar with you, at least as free/busy. The guest picker shows no availability | [Calendar pack](ROADMAP.md#calendar-pack) |
| 86 | Visibility per event | Yes | Private hides the details from people who can only view the calendar. An event marked free in another app leaves the time open | |
| 87 | Repeating events: daily, weekly, monthly, every other week | Yes | Every so many days, weeks, months or years, on the weekdays or the day of the month you pick, with an end date or a number of times | |
| 88 | Accept or decline invitations in the calendar | Yes | Accept, Maybe or Decline, for one date or the series | |
| 89 | Reminders | Partly | The API and CalDAV keep reminders, so a phone's calendar shows them, but the web form has no reminder field | [Calendar pack](ROADMAP.md#calendar-pack) |
| 90 | A video meeting link on an event | No | A link typed into Location or Description opens with a click, but Eigen adds none itself | [Calendar pack](ROADMAP.md#calendar-pack) |
| 91 | Pick a meeting room | No | Location is free text; no rooms or resources | None |
| 92 | Search events by address and title | No | Calendars are not searchable | ROADMAP.md "Search: calendar events"; [Calendar pack](ROADMAP.md#calendar-pack) |
| 93 | Choose the date and time format and the first day of the week | No | Fixed: every time reads on a 24-hour clock, by the owner's ruling, and weeks start on Monday | [Calendar pack](ROADMAP.md#calendar-pack) |
| 94 | A booking page where others pick a time | No | | None |

## Contacts and tasks

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 95 | Find and use colleagues' contact details | Yes | Contacts lists each team's members, and the default team holds everyone | |
| 96 | Personal contacts | Yes | With import, export and CardDAV | |
| 97 | Contact groups and lists | Yes | Coloured labels act as groups; a selection can be mailed or messaged at once | |
| 98 | Personal tasks, for example tied to the calendar | Partly | Stickies cards can be assigned and resolved. They have no due date and no tie to the calendar, and CalDAV carries no tasks | [ROADMAP-POST-1.md](ROADMAP-POST-1.md#deferred-large-net-new-builds-or-low-value-per-effort-today) "Calendar: tasks (`VTODO`)" |

## Documents

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 99 | Store documents centrally | Yes | Drive, on local disk or S3 ([STORAGE.md](STORAGE.md)) | |
| 100 | Folders | Yes | | |
| 101 | Share with colleagues | Yes | | |
| 102 | Share with outside people | Yes | An outside address becomes a guest, who signs in with a code by mail ([GUEST-ACCESS.md](GUEST-ACCESS.md)) | |
| 103 | Share with groups | Yes | With a team | |
| 104 | Rights per document: view, comment, edit | Partly | View and edit only. Commenting needs write access, so nobody can comment without being able to edit | [ROADMAP.md P1](ROADMAP.md#p1-high-value-per-effort-start-next) "A view-and-comment role" |
| 105 | Rights per folder: view, comment, edit | Partly | Folder rights pass to everything inside, with the same two levels | [ROADMAP.md P1](ROADMAP.md#p1-high-value-per-effort-start-next) "A view-and-comment role" |
| 106 | Share through a public link | Yes | "Anyone with the link" opens a file, folder or document view-only without an account, unless an admin turns public links off ([ACL.md](ACL.md#a-public-link-opens-a-path-to-anyone-without-a-login)). The link can get an end date ([ACL.md](ACL.md#an-end-date-closes-general-access-as-the-row-is-read)) | |
| 107 | Download documents | Yes | Uploaded files as they are; Eigen documents as docx, xlsx, pptx, PDF or HTML | |
| 108 | Team folders the organisation owns | Yes | Team drives, owned by the team | |
| 109 | Edit together at the same time | Yes | Docs, sheets, slides, boards and drawings, with live cursors ([COLLAB.md](COLLAB.md)) | |
| 110 | View earlier versions | Partly | Version history lists versions by time, and picking one asks to restore it. An old version can't be looked at first, and uploaded files have no versions | ROADMAP.md "Look at an old version before you restore it" |
| 111 | Restore earlier versions | Yes | A restore saves the current state as a version first | |
| 112 | See who made which change | Partly | The Activity panel shows who edited and when. Nothing shows who wrote which text, and versions can't be compared | [DOCS-TODO.md](DOCS-TODO.md) "Suggesting mode (track changes)" |
| 113 | Transfer ownership of documents | No | A move never leaves its drive; a copy to another drive is a new file with new sharing | [Admin pack](ROADMAP.md#admin-pack) |
| 114 | Transfer ownership of folders | No | Same as row 113 | [Admin pack](ROADMAP.md#admin-pack) |
| 115 | A trash for deleted documents | Yes | Kept 30 days by default ([SOFT-DELETE.md](SOFT-DELETE.md)) | |
| 116 | Find documents by name | Yes | | |
| 117 | Find documents by the text inside | Partly | ⌘K searches the text of your own drives and your teams' drives, up to about 100 KB per file. Files others shared with you are not searched ([SEARCH.md](SEARCH.md)) | [ROADMAP.md P2](ROADMAP.md#documents-and-drive) "Search: items shared into the home" |
| 118 | Recently opened or edited documents | Yes | Recent files in Drive | |
| 119 | Store and share files of at least 1 GB | Partly | The default upload limit is 35 MB; an admin can raise it to 1023 MiB, a hair over 1 GB. An upload can't resume after a break | None |
| 120 | Preview PDF files | Yes | | |

## Word processing

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 121 | Create and edit text documents | Yes | The Docs app ([DOCS.md](DOCS.md)) | |
| 122 | Import, edit and export .odt | No | Only docx, PDF and HTML | [ROADMAP.md P2](ROADMAP.md#documents-and-drive) "OpenDocument import and export" |
| 123 | Import, edit and export .docx | Yes | Comments are not carried either way | [DOCS-TODO.md](DOCS-TODO.md) "Docx: comments in export and import" |
| 124 | Export to PDF | Yes | Through WeasyPrint, from the same HTML as the editor ([EXPORT.md](EXPORT.md)) | |
| 125 | Font, size, colour, alignment, lists, headings, tables | Yes | Four fonts to choose from | |
| 126 | Comments | Yes | Needs write access | [ROADMAP.md P1](ROADMAP.md#p1-high-value-per-effort-start-next) "A view-and-comment role" |
| 127 | Mention people in comments to notify them | Yes | An in-app notification. No mail is sent, so someone who isn't signed in hears nothing | ROADMAP.md "Comments: a mention sends no mail" |
| 128 | Suggest changes for another user to accept or reject | No | A docx import accepts tracked changes outright | [DOCS-TODO.md](DOCS-TODO.md) "Suggesting mode (track changes)", size XL |
| 129 | Word count | Yes | No page count | [DOCS-TODO.md](DOCS-TODO.md) "A page count in Word count" |
| 130 | Find and replace | Yes | | |

## Spreadsheets

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 131 | Create and edit spreadsheets | Yes | [SHEETS.md](SHEETS.md) | |
| 132 | Import, edit and export .xlsx | Yes | | |
| 133 | Import, edit and export .ods | No | | [ROADMAP.md P2](ROADMAP.md#documents-and-drive) "OpenDocument import and export" |
| 134 | Import, edit and export .csv | No | A .csv previews as text only. Copy and paste carry cells as tab-separated text | [ROADMAP.md P1](ROADMAP.md#p1-high-value-per-effort-start-next) "CSV import and export in Sheets" |
| 135 | Export to PDF | Yes | | |
| 136 | Font, colour, borders, alignment, number formats | Yes | | |
| 137 | Formulas and functions | Yes | [FORMULA.md](FORMULA.md) | |
| 138 | Pivot tables | No | | None |
| 139 | Charts | Yes | Column, bar, line, area and pie, and combos of columns, lines and areas | [CHARTS-TODO.md](CHARTS-TODO.md) |
| 140 | Conditional formatting | Yes | | |
| 141 | Data validation, such as dropdowns | Yes | Dropdowns and tick boxes | |
| 142 | Filter and sort | Yes | | |
| 143 | Freeze rows and columns | Yes | | |
| 144 | Several sheets in one spreadsheet | Yes | On a phone the tab strip is hidden | ROADMAP.md "Mobile: next round" |
| 145 | Protect cells and ranges against editing | No | Editing is on or off for the whole workbook, by role | None |
| 146 | Comments | Yes | | |

## Presentations

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 147 | Create and edit presentations | Yes | [SLIDES.md](SLIDES.md) | |
| 148 | Import, edit and export .pptx | Yes | A pptx table comes in as a placeholder box | |
| 149 | Import, edit and export .odp | No | | [ROADMAP.md P2](ROADMAP.md#documents-and-drive) "OpenDocument import and export" |
| 150 | Export to PDF | Yes | | |
| 151 | Text, images, shapes, tables and charts on slides | Partly | All but tables: slides have no table element | [CANVAS-TODO.md](CANVAS-TODO.md) "Slides: tables on a slide" |
| 152 | Slide layouts | No | A new slide is blank; a pptx import flattens its layouts onto each slide | None |
| 153 | Speaker notes | Yes | In the panel with nothing selected, and in pptx both ways | |
| 154 | Present mode | Yes | Full screen, with click, keyboard and clicker | |
| 155 | Comments | Yes | | |
| 156 | A presenter view on a second screen | No | Present mode is one full-screen view | [CANVAS-TODO.md](CANVAS-TODO.md) "Slides: a presenter view" |
| 157 | Import and reuse slides from other presentations | Partly | Import inserts the slides of a .pptx; slides can't be copied between Eigen decks | [CANVAS-TODO.md](CANVAS-TODO.md) "Slides: select, copy and paste slides in the rail" |

## Video meetings

Eigen has no video meetings and no code toward them: no WebRTC, no screen sharing, and no tie to Jitsi, BigBlueButton or similar. The [Calendar pack](ROADMAP.md#calendar-pack) gives events a video link to a Jitsi or BigBlueButton server the admin names, which answers rows 158, 159 and 174 in part. Calls in Eigen itself are a proposal, not built: [PROPOSAL_VIDEO_CALLS.md](proposals/PROPOSAL_VIDEO_CALLS.md).

| # | Requirement | Eigen |
|---|---|---|
| 158 | Start video meetings | No |
| 159 | Plan video meetings ahead | No |
| 160 | Invite outside people by link | No |
| 161 | Outside people join without an account | No |
| 162 | Share the whole screen | No |
| 163 | Share one window or tab | No |
| 164 | Turn camera and microphone on and off | No |
| 165 | Blur or replace the background | No |
| 166 | Chat during a meeting | No |
| 167 | Reactions and raising a hand | No |
| 168 | Hosts mute or remove people | No |
| 169 | Hosts decide who is let in | No |
| 170 | Record meetings | No |
| 171 | Live transcription | No |
| 172 | Meetings with at least 80 people | No |
| 173 | Check camera, microphone and audio before joining | No |
| 174 | Join the meeting straight from the calendar event | No |
| 175 | Share files or links in a meeting | No |

## Chat

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 176 | One-on-one chats | Yes | | |
| 177 | Group chats | Yes | | |
| 178 | Lasting rooms | Yes | A room is a file in Drive; team rooms act as channels ([CHAT.md](CHAT.md)) | |
| 179 | Rooms open to the whole organisation or invite-only | Yes | Share sets a room to Restricted or Anyone signed in with the link. There is no list of open rooms to browse | |
| 180 | Invite outside people to chats and rooms | Yes | As guests | |
| 181 | Reply in threads | No | The database has a `replyTo` column and the API takes it, but no interface sets or shows it | None |
| 182 | @mentions | Yes | | |
| 183 | Share files in chats and rooms | Yes | | |
| 184 | View images in the chat | Yes | As a thumbnail that opens in a preview | |
| 185 | Edit and delete your own messages | Yes | | |
| 186 | Pin messages | No | | None |
| 187 | Search messages and chat history | Partly | Rooms are found through Drive search, over about the newest 100 KB. No search inside a chat | ROADMAP.md "Search: full chat history" |
| 188 | Find the files of one chat or room | Yes | The Attachments button at the top of a chat lists the files posted in it | |
| 189 | Notifications per chat or room | Partly | Watch adds file events; message and mention notifications can't be turned off per room | None |
| 190 | Mute a chat without leaving | No | | None |
| 191 | Set your availability and see colleagues' | No | Presence is only in an open document: who is in it, and their cursors | None |
| 192 | Formatting: bold, lists, links | Partly | Links only | None |
| 193 | Share code with its formatting | No | Whitespace is kept; no code blocks | None |
| 194 | See which messages and @mentions are unread | Partly | A dot per room in the sidebar. No count, no line in the room, no separate mention marker | None |
| 195 | Emoji reactions | No | The built-in emotes such as `/wave` are messages, not reactions | None |
| 196 | Start an audio or video call from a chat | No | | [PROPOSAL_VIDEO_CALLS.md](proposals/PROPOSAL_VIDEO_CALLS.md) |
| 197 | Custom emoji | No | | None |
| 198 | Admins manage users and their access to rooms | Partly | Admins manage teams, which decide who is in team rooms; personal rooms are out of their reach | None |
| 199 | Admins set retention for chat messages | No | | None |

## AI

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 200 | A built-in AI assistant | No | No AI code | The user brings their own assistant, over MCP ([PROPOSAL_SCRIPTING_PLATFORM.md](proposals/PROPOSAL_SCRIPTING_PLATFORM.md) phase 2). A chat sidebar with a model the admin or the user connects is phase 4 |
| 201 | AI to write, rewrite, summarise and analyse | No | | [PROPOSAL_SCRIPTING_PLATFORM.md](proposals/PROPOSAL_SCRIPTING_PLATFORM.md) phase 2, for an assistant the user brings |
| 202 | Ask AI about your own files and data | No | | [PROPOSAL_SCRIPTING_PLATFORM.md](proposals/PROPOSAL_SCRIPTING_PLATFORM.md) phase 2 lets an outside assistant read a user's data over MCP, with that user's rights |
| 203 | Admins turn AI on and off centrally | No | | [PROPOSAL_SCRIPTING_PLATFORM.md](proposals/PROPOSAL_SCRIPTING_PLATFORM.md)'s admin switch covers MCP |

## Platforms

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 204 | Works in current Edge, Chrome, Firefox and Safari | Partly | A web app, with fixes for Safari and Firefox quirks ([MOBILE.md](MOBILE.md)), but no stated browser list and no cross-browser test; browser checks run in Chrome | None |
| 205 | A Windows desktop app | No | Only a web-app manifest, with no service worker | None |
| 206 | A macOS desktop app | No | | None |
| 207 | A Linux desktop app | No | | None |
| 208 | An iOS app | No | The web app works on phones, and the phone's own mail, calendar and contacts apps connect over IMAP, CalDAV and CardDAV | ROADMAP.md "Mobile: next round", web only |
| 209 | An Android app | No | Same as row 208; the help center points to DAVx5 | ROADMAP.md "Mobile: next round", web only |
| 210 | Notifications on desktop and phone | Partly | The bell and toasts while a tab is open, and notifications by mail. No push and no system notifications | ROADMAP.md "Push notifications on a phone and a desktop" |
| 211 | Mail over IMAP and SMTP | Yes | When Eigen hosts the mail ([IMAP.md](IMAP.md)), with app passwords | |
| 212 | Calendar over CalDAV | Yes | [CALDAV.md](CALDAV.md) | |
| 213 | Contacts over CardDAV | Yes | [CARDDAV.md](CARDDAV.md) | |
| 214 | Mail in Outlook, Apple Mail and Thunderbird | Yes | Standard IMAP and SMTP. The help center covers Thunderbird and Apple Mail; Outlook is untested | |
| 215 | Calendar in Outlook, Apple Calendar and Thunderbird | Partly | Apple Calendar and Thunderbird. Outlook has no CalDAV, so only .ics files work there | None |
| 216 | Contacts in Outlook, Apple Contacts and Thunderbird | Partly | Apple Contacts and DAVx5 are documented; Thunderbird works without a guide. Outlook has no CardDAV, so only .vcf files | None |
| 217 | Automatic mail setup through Autoconfig | Yes | Caddy serves the settings on the web address and on `autoconfig.` before the mail domain | |
| 218 | Automatic setup in Outlook through Autodiscover | No | Left out on purpose: hosting guides report that current Outlook ignores Autodiscover for an IMAP account, which Microsoft has not confirmed | None |

## Migration

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 219 | Migrate user accounts in bulk | Partly | With SCIM a login system makes an account for each of its people ([SSO.md](SSO.md#a-login-system-deactivates-the-people-it-removes-over-scim)). Without one, admins add members one at a time. A restore of a whole Eigen server moves every account | [Admin pack](ROADMAP.md#admin-pack) |
| 220 | Migrate mail with its folders or labels | Partly | The web app imports single .eml files. Folders move over IMAP with a client or `imapsync`, with no guide | [PROPOSAL_EXTERNAL_MAIL_PROVIDER.md](proposals/PROPOSAL_EXTERNAL_MAIL_PROVIDER.md) names a one-shot IMAP import as separate work |
| 221 | Migrate calendars and contacts | Yes | .ics and .vcf import per user, and CalDAV and CardDAV. No bulk tool | |
| 222 | Migrate files and folder trees | Partly | No Google Drive import and no folder upload in the browser; folder trees copy over WebDAV or rclone ([WEBDAV.md](WEBDAV.md)). Office files convert one at a time | [DRIVE-TODO.md](DRIVE-TODO.md) "Upload a whole folder" |
| 223 | Move shared folders and their rights | No | | None |

## Integrations

| # | Requirement | Eigen | What is there, what is missing | Plan |
|---|---|---|---|---|
| 224 | Eigen as identity provider for SSO into other services | No | | None: Eigen's single sign-on ([SSO.md](SSO.md)) makes Eigen a client of another provider |
| 225 | See which outside services users reach through SSO | No | | None |
| 226 | An API to create, read, change, move and delete files and folders | Yes | Over WebDAV with app passwords, under the user's rights. The REST API needs a browser session and has no documentation | [PROPOSAL_SCRIPTING_PLATFORM.md](proposals/PROPOSAL_SCRIPTING_PLATFORM.md) adds actions and tokens |
| 227 | An API to manage access rights | No | WebDAV can't change sharing, and the sharing routes need a browser session | [PROPOSAL_SCRIPTING_PLATFORM.md](proposals/PROPOSAL_SCRIPTING_PLATFORM.md) |
| 228 | Post messages to rooms by API or webhook | No | | None: the scripting proposal leaves out Chat |

## See also

- [ROADMAP.md](ROADMAP.md) and [ROADMAP-POST-1.md](ROADMAP-POST-1.md): the backlog the plan column points into
- [ARCHITECTURE.md](ARCHITECTURE.md): where each part lives in the code
