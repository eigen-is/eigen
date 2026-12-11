---
title: "How invitations work with people outside Eigen"
description: "Invite external guests to your events and receive invitations from other calendar apps via email."
type: faq
tags: [calendar, invitations, external, imip, rsvp]
related: [calendar/invite-people, calendar/respond-to-invitation, calendar/create-event]
order: 70
updated: 2026-12-11
---

Eigen can exchange calendar invitations with people who use other calendar apps, such as Google Calendar, Apple Calendar, or Outlook. This works through standard invitation emails: when you invite an external guest, they receive an email they can accept or decline in their own app. When someone outside Eigen invites you, the invitation arrives in Mail and the event is added to your calendar automatically, as long as your Eigen hosts your email.

## How do I invite someone who doesn't use Eigen?

When creating or editing an event, type the person's email address into the **Add guests** field and press **+**. You can add any email address, whether or not the person has an Eigen account.

When you save the event, Eigen sends a calendar invitation email to your external guests. The email includes the event details and a standard calendar invitation their calendar app can read. They can accept, decline, or mark themselves as maybe directly from their own calendar app or email client.

If you later update the event, Eigen sends an updated invitation email automatically. If you delete the event, Eigen sends a cancellation email.

## Who gets an email, and who gets the event in Eigen?

- **People with an account on your Eigen** get the event in their own calendar straight away. They never get an invitation email with a calendar file, though your admin can have Eigen send them a short notice that they were invited.
- **Everyone else** gets the invitation email, and later the update and cancellation emails. They answer from their own calendar app.
- **A guest whose Eigen account was deleted** gets nothing, not even when someone new now has their old address.

If your Eigen hosts your organization's email, an address on your organization's email domain is someone on your Eigen, or a team's address. A team's address can't be a guest: Calendar says "This is a team's address. Invite its members instead." When nobody ever had an account for such an address, Calendar won't save the event with it and tells you why. For a person, ask an admin to create the account. An address like postmaster@ is for mail only and can't be a guest. If your organization's email lives somewhere else, such an address gets the invitation email like any other guest.

## What does an external guest see?

External guests receive a plain invitation email with the event title, date and time with its time zone, how often it repeats (if it does), location (if any), and description. Their calendar app handles the rest: most will show an **Accept / Decline** prompt and, if accepted, add the event to their calendar.

Their response comes back to you as a reply email. When that email arrives in Eigen Mail, Eigen reads the reply and updates the attendee's status on your event. If your Eigen doesn't host your email, the reply lands in your usual mailbox instead, and your event doesn't show the answer.

Eigen only trusts a reply whose email domain signs its own mail, so nobody can answer for someone else. Some organizations on Microsoft 365 haven't set that up. Their reply then stays in your inbox as a plain email, and your event doesn't show the answer. Their IT admin can fix it by turning on DKIM for their domain. The same happens when you invite someone at a second address of theirs, an alias: Outlook answers from their main address, which isn't on your guest list.

## Who is the organizer of an event on a team calendar?

The member who first adds guests to it: invitations go out from their address, and a reply from outside reaches only them. When your admin has given the team an email address that takes mail from outside, the team is the organizer of its new events with guests instead. Invitations then go out from the team's address, and a guest's reply shows on the team's event and lands in every member's inbox. If the admin later turns the address off, those events stop sending updates to guests outside your Eigen.

## What happens when someone outside Eigen invites me?

When an invitation email arrives in your Eigen mailbox, Mail shows a calendar card inside the message instead of a bare attachment. This needs an Eigen that hosts your email: otherwise the invitation arrives in your usual mail app. The card displays the event title, date and time, location, and the organizer's name. Click **View in Calendar** to open Calendar on that event.

Eigen adds the event to your default calendar automatically, as long as your server can verify the sender of the email and the invitation lists you as a guest. If it cannot verify the sender, the card still appears in Mail but nothing is added to your calendar. An invitation that doesn't list you, such as one forwarded to you or sent to a mailing list you're on, stays a plain email: its card has no **View in Calendar**, since you can't answer it. If you want it in your calendar anyway, open the `.ics` attachment and choose **Import to Calendar**.

## How do I respond to an externally-organized event?

Open the event in Calendar. Because you are an attendee and not the organizer, the event shows an **RSVP** section at the bottom of the event detail. Click **Accept**, **Maybe**, or **Decline**.

Eigen sends a reply email to the organizer so their calendar app can update their attendee list.

## Can I edit an event that someone outside Eigen organized?

No. On events organized by someone else, the title, time, location, and description are read-only. To suggest a different time, contact the organizer directly.

## What if I receive a cancellation email?

When the organizer cancels the event, a new email arrives in Mail. The calendar card in that email shows "This event has been canceled". Eigen removes the event from your calendar automatically.

## Why did my invited guest not receive anything?

Your Eigen server has to be set up to send email. If it is not, the invitation is not delivered, and Calendar doesn't tell you. Contact your Eigen administrator if you are unsure whether it is.

A guest whose Eigen account was deleted gets nothing either. They show in the guest list as their name followed by **(deleted)**.

<div class="eigen-callout">

Most modern calendar apps and email clients handle these invitation emails automatically, including Google Calendar, Apple Calendar, and Outlook.

</div>
