---
title: "Create a recurring event"
description: "Set an event to repeat daily, weekly, monthly, yearly or every weekday, and control what changes when you edit or delete one occurrence."
type: how-to
tags: [calendar, events, recurring, repeat]
related: [calendar/create-event]
order: 80
updated: 2026-11-30
---

A recurring event is one that repeats on a schedule. You set it up once and Calendar generates all the occurrences automatically. You can later edit or delete a single occurrence, all future ones from a given date, or the whole series.

## Set a recurrence when creating an event

1. Open the **New event** form by clicking **Create event** in the sidebar, or by clicking any day in the calendar view.
2. Fill in the title, date, and time as normal.
3. In the row below the time pickers, open the recurrence dropdown. It shows **Does not repeat** by default.
4. Choose how often you want the event to repeat:

   - **Daily**: every day from the start date.
   - **Weekly on [day]**: every week on the same day as the start date.
   - **Monthly on the [ordinal] [day]**: for example, "monthly on the second Tuesday". A start date in the fifth week of the month repeats on the last one, such as "Monthly on the last Friday", so the event comes back every month.
   - **Annually on [day] [month]**: the same date each year, for example "Annually on 8 June".
   - **Every weekday (Monday to Friday)**: each working day.

   The day and month labels in the options come from the start date you set. If you change the start date, open the dropdown again to see the updated options.

5. Click **Create**.

## Change the recurrence on an existing event

1. Click the recurring event in the calendar.
2. Click **Edit event** (the pencil icon) in the bar at the top of the details panel.
3. In the **Edit event** dialog, open the recurrence dropdown and choose a different option.
4. Click **Save**. Calendar asks which occurrences to update:

   - **This event**: changes the recurrence for this occurrence only.
   - **This and following events**: updates this occurrence and all future ones.
   - **All events in series**: changes the whole series.

5. Click **OK**.

## Edit one occurrence without changing the others

1. Click the specific occurrence you want to change.
2. Click **Edit event** (the pencil icon) and make your changes (you can adjust the time, title, location, or any other field).
3. Click **Save**, then choose **This event** when Calendar asks which occurrences to update.
4. Click **OK**.

That occurrence is now separate from the rest of the series. All other occurrences are unchanged.

When you edit an occurrence you have already changed, Calendar offers only **This event** and **All events in series**.

If you remove every guest from that one occurrence, it has no guests, and the guests you removed get a cancellation for that date. A guest you later add to or remove from the whole series joins or leaves that occurrence too.

## Move a repeating event to another day

1. Click an occurrence on the day you want to move from.
2. Click **Edit event** (the pencil icon) and change the date, for example from a Monday to a Wednesday.
3. Click **Save**, then choose **This and following events** or **All events in series**.
4. Click **OK**.

The series then repeats on the new day: a weekly event on the new weekday, a monthly one on that weekday in the new date's week of the month, and a yearly one on the new date. An event that repeats every weekday stays on Monday to Friday. If you also pick a new option in the recurrence dropdown, Calendar uses the one you picked.

## Remove an occurrence or cancel the whole series

1. Click the occurrence you want to delete.
2. Click **Delete event** (the trash icon) in the bar at the top of the details panel.
3. Confirm the deletion scope:

   - **This event**: removes this occurrence only.
   - **This and following events**: removes this occurrence and all that come after it.
   - **All events in series**: deletes every occurrence of the recurring event.

   An occurrence you changed on its own offers only **This event** and **All events in series**.

4. Click **OK**.
