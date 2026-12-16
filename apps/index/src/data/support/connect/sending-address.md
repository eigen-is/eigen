---
title: "Send as your own address"
description: "Fix a mail app that receives but can't send: it has to send from the exact address you sign in with."
type: troubleshooting
category: Email
tags: [mail, smtp, sending, aliases, redirect, integrations, "553", "550"]
related: [connect/mail-client, connect/auth-failures]
crossSections: [mail]
order: 210
updated: 2026-12-16
---

Your mail app has to send from the exact address you sign in with, or for a team mailbox from one of the team's email aliases. If it uses any other address, your mail still comes in, but every message you send is refused.

## Mail arrives, but nothing sends

**The address your mail app sends from doesn't match the address you sign in with.** Eigen sends mail only from the address that signed in, or from an alias of the team mailbox that signed in, so nobody can send mail in your name. The app shows an error, often with the code `553 5.7.1` or `550 5.7.1`. Some apps blame the recipient's address, but the address to fix is yours.

## Fix it

1. Open the [**Integrations**](/space/services) page in Space and copy your address from the **Username** field. For a team mailbox, copy the one with the team's name.
2. In your mail app, open the settings of your Eigen account and find the address it sends from. Apps call it the identity, the sender address, or the account's email address.
3. Paste your address in. Capitals don't matter, spelling does.
4. Send a test message to yourself.

Some apps keep an earlier address as a second identity. Remove or correct that one too, or the app may go back to it. In a team mailbox's account, an identity with one of the team's aliases can stay.

## Redirecting a colleague's email fails

**A redirected email keeps its first sender, so it would go out in your colleague's name.** Forward the email instead. Redirecting an email from outside your organization works.

## Sending many messages at once stalls

**Eigen accepts up to 20 sign-ins a minute from one network**, and most mail apps sign in once for every message. Wait a minute, and most apps send the rest on their own. This applies only to mail apps: [Mail](/mail) in the browser sends as usual.
