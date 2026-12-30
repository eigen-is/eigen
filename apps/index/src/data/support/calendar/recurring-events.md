---
title: "Create a recurring event"
description: "Set an event to repeat daily, weekly, monthly, yearly, or on a schedule of your own, and control what changes when you edit or delete one occurrence."
type: how-to
tags: [calendar, events, recurring, repeat]
related: [calendar/create-event]
order: 80
updated: 2026-12-30
---

Set up an event once and Calendar repeats it on a schedule. Later you can change or delete one occurrence, all of them from a given date, or the whole series.

## Make an event repeat

1. Open the **New event** dialog with **Create event** in the sidebar. For an event you already have, click it and then **Edit event** (the pencil icon).
2. Fill in the title, date and time.
3. Open the recurrence dropdown below the time pickers. It shows **Does not repeat** at first.
4. Choose how often:
   - **Daily**: every day.
   - **Weekly on [day]**: every week on the same day.
   - **Monthly on the [ordinal] [day]**: for example, "Monthly on the second Tuesday".
   - **Annually on [day] [month]**: the same date each year, for example "Annually on 8 June".
   - **Every weekday (Monday to Friday)**: each working day.
   - **Custom…**: a schedule of your own, such as every two weeks on Monday and Thursday.
5. Click **Create**. On an existing event, click **Save**. If it already repeats, choose which occurrences to update, as below.

The options name the day and month of the start date you set.

## Set a custom schedule

1. In the recurrence dropdown, choose **Custom…**.
2. Under **Repeat every**, fill in a number and pick **day**, **week**, **month**, or **year**.
3. For weeks, pick the days under **Repeat on**. For months, choose the day of the month, or a day such as "Monthly on the fourth Thursday". An event from another app also offers the days it came with, such as the 1st and the 15th.
4. Under **Ends**, choose **Never**, **On** with a last date, or **After** with a number of occurrences.
5. Click **Done**, and save the event as usual.

The first occurrence falls on the first day your schedule names. When you pick only Mondays for an event that starts on a Thursday, it begins the Monday after.

## Change one occurrence or several

1. Click the occurrence you want to change.
2. Click **Edit event**, make your changes, and click **Save**.
3. Calendar asks which occurrences to update:
   - **This event**: this occurrence only. The others stay as they are.
   - **This and following events**: this occurrence and all that come after it. They become a series of their own.
   - **All events in series**: every occurrence.
4. Click **OK**. If the event has guests who will hear of the change, Calendar then asks **Send update emails to guests?**. Click **Send** to save and tell them, or **Cancel** to change nothing.

You get all three choices on every occurrence, also on one you already changed on its own. When you change how the event repeats or change whether it is private, **This event** is left out, since the choice is for the series. Only the changes you make are copied to the other occurrences, so an occurrence you gave its own title or time before keeps it.

To move a repeating event to another day, change the date of one occurrence and choose **This and following events** or **All events in series**. The series then repeats on the new day, and occurrences you changed or deleted on their own move along with it. A month without the new day, such as April for the 31st, has no occurrence, and one you changed there is deleted.

A schedule with several fixed days, such as Monday to Friday, can't move that way, except by whole weeks. Calendar doesn't save it and says "This event repeats on fixed days. To move them, change how it repeats." To move only that occurrence, choose **This event**. Calendar does move an occurrence you changed before, and by less than a week it goes alone. To change the days, choose **Custom…** in the dropdown again.

To change how the event repeats, open an occurrence, pick another schedule and choose **This and following events** or **All events in series**. The new schedule counts from the occurrence you opened. Occurrences you changed or deleted stay as they are on days the new schedule still has, and the changes on other days are dropped. When an event repeats weekly on one day, you can also move it to a Tuesday and pick **Weekly on Tuesday**. That is a move, and they all move along.

If the new schedule stops too early, Calendar doesn't save it and says "This schedule ends before the date you opened. Choose a later end."

To stop a series from a given date, open an occurrence after the first one, set the dropdown to **Does not repeat** and choose **This and following events**. That occurrence becomes a single event, and the ones after it are deleted.

To stop a series altogether, open the occurrence you want to keep, set the dropdown to **Does not repeat** and choose **All events in series**. That occurrence stays as a single event, and every other occurrence is deleted. Guests get an update of the same invitation.

## Delete an occurrence or the whole series

1. Click the occurrence you want to delete.
2. Click **Delete event** (the trash icon) at the top of the details panel.
3. Choose **This event**, **This and following events** or **All events in series**, and click **OK**.
