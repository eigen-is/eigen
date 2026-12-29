# Calendar

> **TLDR:** Each user, and each team that turns it on, has calendars of events in one SQLite database per Home. An event is kept as the iCalendar text that was written for it, plus Eigen's own `X-EIGEN-*` lines, and that text is the truth. Beside it the database keeps extracted fields such as title, start and end, so the app can query fast, and those can be rebuilt from the text at any time. The store is `apps/api/src/lib/calendar/`, the iCalendar reading and writing is `apps/api/src/lib/ical/`, the web app is `apps/calendar/`, and the CalDAV server has [CALDAV.md](CALDAV.md).

A user has one or more calendars, and each calendar holds events. A calendar can be shared with other users and with teams. A team can have calendars too, once an admin turns that on. Guests have no calendar.

An event gets in and out in four ways. The web app talks to the REST routes in `apps/api/src/routes/calendar.ts`. A calendar client such as Apple Calendar or Thunderbird syncs over CalDAV. An invitation travels between Eigen users directly, and to and from everyone else by mail. That mail format is iMIP (RFC 6047): a mail that carries a small iCalendar file. And a whole `.ics` file can be imported or exported.

All of it lives in one file per Home, `eigen.calendar/calendar.db`. A Home is the data folder of one user or one team ([STORAGE.md](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle)), so there is one database per owner, not one per calendar. The calendars are rows in its `calendars` table.

The truth for an event is its iCalendar text (RFC 5545, the `.ics` format): a `VCALENDAR` wrapper with one `VEVENT` block per event inside. Eigen stores that text as it was written, plus its own `X-EIGEN-*` lines, in the `ics` column of a row in the `resources` table. A resource is one such stored file, the unit a CalDAV client reads and writes. It holds one series: an event with all its repeats. When someone changes a single date of a series, iCalendar writes the changed date as an extra `VEVENT`, called an override, and it lives in the same resource. Keeping the text as written means nothing a client sent is lost. A reminder setting or a property Eigen has never heard of goes back to that client unchanged on its next sync.

The text sits in a database column and not in `.ics` files on disk, for two reasons. One transaction writes the text together with everything derived from it, so a crash can't leave the two disagreeing. And only the API process opens the database, so there are no watchers and nothing to reconcile, unlike mail, where Dovecot changes the files too ([IMAP.md](IMAP.md)).

Parsing iCalendar text for every "what happens this week" would be slow. So each write also fills the `events` table: one row per `VEVENT` and one per cancelled date, with the title, the start and end, the repeat rule and the guests as columns. The resource row has a few derived columns of its own. Together these are the projection. None of it is truth, because all of it can be thrown away and computed again from the stored text.

Three more terms come back in every section. A stamp is an `X-EIGEN-*` line or parameter Eigen adds to the text for a fact iCalendar has no field for, such as who created the event. A linked copy is the event an invitation puts in a guest's own calendar: an ordinary resource with a stamp that names the organizer's event. A date's key is the `YYYY-MM-DD` day it falls on in its series' zone, which names that date of the series on the wire and in the browser.

The sections run in this order: how an event is stored and written, time zones, repeats and the recurring edit, the web app's views and drag, sharing and quota, invitations between Eigen users, moves, invitations by mail, import and export. Four things in them surprise people:

- No client can write a stamp, and an invitation's link to its organizer is a stamp, never the `ORGANIZER` address ([§ Eigen's own facts ride as X-EIGEN- lines](#eigens-own-facts-ride-as-x-eigen--lines-no-client-can-write)).
- A web save sends only what the user changed, and the server applies it at a scope, while a CalDAV PUT replaces the file ([§ The server does a recurring edit in one write](#the-server-does-a-recurring-edit-in-one-write)).
- A repeat is expanded on every read and never stored, and the edited dates of a series move when the series moves ([§ Edited and cancelled dates follow their series](#edited-and-cancelled-dates-follow-their-series)).
- An invitation by mail acts only for a sender our own mail server verified ([§ Inbound iMIP](#inbound-imip-acts-only-on-a-sender-our-own-mta-verified)).

## The stored bytes are the event, and every column is a projection

A resource row holds the bytes a client wrote, `VALARM` details and unknown properties included, and the SHA-256 of those bytes is its etag. A CalDAV GET serves them back verbatim ([CALDAV.md](CALDAV.md#get-serves-the-stored-bytes-and-put-answers-an-etag-only-for-bytes-it-kept)). How a resource and a calendar are named is in [CALDAV.md](CALDAV.md#eigen-names-what-it-creates-and-keeps-a-clients-name-as-written). The `events` rows, `uid`, `etag` and `hasUnindexedRecurrence` are projected from the bytes each time a resource is written.

`visibility` (`public` or `private`) and `availability` (`busy` or `free`) hold only what Eigen acts on. They are columns because every read of a shared calendar asks for them and must not search the stored text, and text enums like `status`, not booleans, so another value needs no new column. Every `CLASS` but `PUBLIC` reads as private, and only `TRANSP:TRANSPARENT` as free ([§ Private is for a series](#private-is-for-a-series-and-free-comes-from-another-app)). The file keeps the client's own spelling, such as `CONFIDENTIAL`.

Some facts no VCALENDAR can hold live only in the database: a calendar's name, color, visibility, default flag, `shares`, `ctag` and `syncGen`, the `resource_tombstones` a sync delta reports as removals, and the recipient-side `shared_calendars` (`schema.ts`, [DATABASE.md](DATABASE.md)). Because the events themselves live in these rows, the database runs synchronous FULL ([DATABASE.md § Every database names its durability class](DATABASE.md#every-database-names-its-durability-class)).

## One resource holds one series

A resource holds one UID, the id iCalendar gives a series. Under it sit the master VEVENT, which carries the repeat rule, one override per edited date, and a VTIMEZONE, the definition of a time zone, for every TZID they name. A PUT carrying two UIDs is refused, or a second UID's overrides would hang off the first master.

Eigen cancels one date with an `EXDATE` on the master, never with a `STATUS:CANCELLED` override. Thunderbird omits such an override from its next PUT, and the full replace would read that as "the client removed the exception" and bring the date back. Cancelling a moved date replaces its override with an `EXDATE` too, and the cancelled row keeps the override's id. Deleting a date that is already cancelled changes nothing, since a guest who could delete the organizer's cancellation would get the date back on their copy.

## Eigen's own facts ride as `X-EIGEN-*` lines no client can write

iCalendar has no place for a row id, a creator, a color, an invitation link or the person behind an address, so they ride inside the VEVENT as `X-EIGEN-*` properties and parameters, spelled once in `EIGEN` (`lib/ical/ical-parse.ts`):

| Line | Carries |
|---|---|
| `X-EIGEN-EVENT-ID` | the `events` row id, so an id survives each time the file is projected again |
| `X-EIGEN-CREATED-BY` | the user who first wrote the resource |
| `X-EIGEN-ORGANIZER-EVENT`, `-USER` | the invitation link on an attendee's copy ([§ A linked copy is an ordinary resource](#a-linked-copy-is-an-ordinary-resource-with-the-organizers-stamp)) |
| `X-EIGEN-COLOR` | the per-event color, the owner's own display choice, which no message carries |
| `X-EIGEN-IMPORTED-ORGANIZER` | the organizer an imported file named |
| `X-EIGEN-EXDATE` | beside each `EXDATE`: the exclusion's row id, SEQUENCE and message stamp |
| `X-EIGEN-GUEST-CUT` | on a guest's copy: the first date their "delete this and following" removed ([§ A guest answers and deletes at a scope](#a-guest-answers-and-deletes-at-a-scope)) |
| `X-EIGEN-USER` | a parameter on an `ATTENDEE` or `ORGANIZER` line: the member behind its `mailto:` address, or on an `ORGANIZER` line the team ([§ A person stamp belongs to its address](#a-person-stamp-belongs-to-its-address-in-the-whole-event)) |

**An incoming stamp is never trusted.** `parseIcs` is the reader for bytes a stranger wrote, and it keeps no Eigen fact, so a forged one goes nowhere. On a PUT, `restampResource` strips every Eigen property and parameter at every level, then copies the stamps back from the stored resource. It matches on UID plus date key, never on the raw `RECURRENCE-ID` or `EXDATE` text, which clients rewrite between TZID, UTC and comma-joined forms. Only a resource nobody wrote before takes the caller's own stamps. Nothing that leaves the Home carries a stamp, except a CalDAV GET to the owner's own clients: an iMIP body is stripped like a PUT, and the `.ics` export drops Eigen's lines by name and re-emits only a line that carries an Eigen parameter, without it.

## A person stamp belongs to its address in the whole event

An attendee or organizer line stays `mailto:<address>`, because every client and every mail reader needs the address. The person behind it is the parameter `X-EIGEN-USER=<id>` on that line, and the trusted projection gives it as `ref` on each `Attendee` and on the `Organizer`. On an attendee line a value that names no person, such as a team id or an address, reads as no stamp. An organizer line may also name a team ([§ A team with a mailbox organizes its events](#a-team-with-a-mailbox-organizes-its-events)). An organizer's `userId` is something else: the organizer's Home, from the invitation link a copy carries.

A stamp is kept, never looked up again, so a guest already on the event stays who they were even after the address passes to someone else. It belongs to the address in the whole event, not to one VEVENT: a moved date is a new block with no stamps of its own, and a phone sends the event back with every stamp stripped. So `inheritStamps` (`ical-component.ts`) gives every line the stamp its address carries anywhere in the stored event, once per write, after `restampResource`, `applyEdits` or `keepOrganizers` made its changes. A row's `ref` writes the stamp, over the stored one, and the new stamp reaches every block of the event in that write. An address the event already lists without a stamp stays without one. `apps/api/src/test/ical/user-stamps.test.ts` pins the bytes.

## Only an address a write adds is looked up

A stamp is written once, when its address first comes onto the event, by a lookup (`stampForAddress` in `lib/user/references.ts`): the member who holds the address now, else the member who held it last before their account was deleted. An address no member ever held gets no stamp. A member deleted before 0.5.0 left no former-member row, so their address names the next holder; that is accepted, since `calendar.db` version 3 (`db-config.ts`) emptied every calendar of the events and shares that named people by address.

A web save looks the added addresses up before it takes the write lock, against the stamps the stored series holds (`stampPeople` in `event-input.ts`), and `stampForGuest` refuses a hosted address no member ever held ([rule 3](#an-invitation-reaches-a-member-as-a-copy-and-a-mailbox-as-mail)). A `ref` the guest field sends must equal the stamp the event holds for that address, or name the member who holds it today or a deleted member who held it (`acceptStamp`), or the save is a 400. So a save that sends the guest list back always works, and a split or a move to another owner, which copy the stored file, keep their people. No route takes an organizer: the server writes the saver's line, stamped (`organizerOf`). A CalDAV PUT looks its added addresses up inside the lock and hands them to `restampResource`, the one writer of the stamp; an added address keeps a stamp the body carries when `acceptStamp` passes it, and on an address the stored event lists the stored stamp wins. `apps/api/src/test/calendar/calendar-person-stamps.test.ts` pins both paths.

Accepted: a phone that strips `X-EIGEN-USER` while it moves an event gets its addresses looked up again, so the next holder of a deleted guest's address is stamped on that one event. Carrying the stamps across the move means trusting that a PUT to another calendar is the same event. Reopen if a share reaches the wrong person this way.

## A line keeps its spelling, and people compare by mailbox

A phone or an outside calendar may write `Zoe@xn--mnchen-3ya.de` where the app says `zoe@münchen.de`. Every comparison of the people on lines cleans both sides ([IDENTITY.md](IDENTITY.md#every-spelling-of-an-address-is-one-person)), so another spelling of a guest is no new guest, no removed one and no news to mail about. The file and the projection keep what was written, and a save that leaves a guest alone leaves their line alone. A guest line's one key is its stamp, else its cleaned address (`guestKey`), and every comparison between guest lines, `isAttendee` included, goes through it. Two lines can share one mailbox and each keeps its own facts, so a key can occur twice; such a guest hears once.

A line Eigen writes itself, a new guest's or the organizer's, has its domain in the `xn--` form, because the address on it is a URI. Screens show the domain in the letters people read. A date that lists no attendee keeps the guests the copy holds for it, or takes the series' for a new date, since Outlook leaves them out when only the date changed.

Accepted: when a file lists one mailbox twice, in two spellings, a web save that sends the guest list gives both lines the answer, role and name of one row. The two lines are one guest, so no row is more right than the other. Reopen if a calendar app is found that lists a guest twice on purpose.

## Every write takes one lock and one function

bun:sqlite already makes a transaction atomic and serial. `Calendar.writeLock` exists for the async gaps between a check and its commit, such as the quota lookup, so a racing `If-Match` PUT loses inside the lock. Reads take no lock.

Every resource write ends in `Calendar.writeResource`. It takes a `PreparedResource` computed once (`resource-store.ts`), so the bytes the checks judged are the bytes that land. It checks `EVENT_MAX_BYTES` (5 MiB), then the Home's storage budget, then commits the ctag bump, the blob, a delete-and-reinsert of the resource's `events` rows, and the clearing of any tombstone at that uri in one transaction. It takes several files in that transaction, so a split's two files land together or not at all. `purgeResource` is the same in reverse. `Calendar` holds what must be one per Home, the database, the lock and the byte counter, and is the one entry point: the domain logic is plain functions over it in the sibling modules.

That check needs the finished file, and a short message can ask for a huge one. Every date repeats what its series holds, so 49 new dates in a 10 KB mail can stand for hundreds of thousands of guest lines, and a mail reminder repeats the title of its event. So the code that writes them, `applyEdits` and an invitation's first `buildResource`, adds up that text piece by piece as it builds (`sizeCap`, `ical-component.ts`) and throws the same 413 once it alone passes `EVENT_MAX_BYTES`. The sum counts only text that ends up in the file, never an estimate, so an event that fits is not refused. For the same reason one write cleans each spelling of an address once, since cleaning a long domain is slow, and the step that hands on person stamps cleans none when no line holds one.

`deleteCalendar` deletes the calendar's tombstones itself, since no cascade reaches them and a calendar recreated at that id would inherit them.

## A web save writes only what changed, and a CalDAV PUT replaces the file

A web save edits the stored file in place through `applyEdits` (`lib/ical/ical-component.ts`), which writes only the properties that really changed. It compares what a property says, never how it is spelled, so the first web save of a client's event rewrites none of its lines: `LANGUAGE` on a title, `ROLE=CHAIR`, `CN` equal to the address, `INTERVAL=1` and an empty `LOCATION` all stay, and a title edit leaves a client's `DTSTART` spelling, its `DURATION` and its VTIMEZONE alone. Each `ATTENDEE` line is patched one parameter at a time, so `CUTYPE`, `RSVP` and every `X-` parameter a client set survive. A save that patches nothing writes nothing: no ctag moves, nothing is announced and no guest is mailed.

A save only its owner sees, such as a color, a reminder or the same instants in another zone, writes and announces but mails no guest and moves no `SEQUENCE`. A repeating event's zone counts, because its rule steps in that zone's wall clock. Every VEVENT an edit changes gets its revision from `touch` ([§ A revision rises by one rule](#a-revision-rises-by-one-rule)).

A CalDAV PUT replaces the whole resource, under the preconditions and the linked-copy rule in [CALDAV.md](CALDAV.md#a-put-is-judged-inside-the-write-lock), and tells no guest.

## A web write carries the etag its form holds

Two clients editing one event don't last-write-win. Every web write sends an etag: an update and a move in the body, a delete as a query parameter. A series and its overrides are one resource and so one etag, which is why one guest's reply stales every date of the series. `assertEtag` (`events.ts`) judges inside `writeLock`, against the etag the write replaces, and a mismatch is a 412. The field is optional, so a script that loaded none writes unconditionally. CalDAV never reaches these routes: it goes through `dav-store`. A plain move within one Home changes no bytes and so no etag.

A 412 reloads the events and tells the user (`onEtagWriteError`). The detail column shows the current list's copy of the event its URL names ([§ An opened event is a column the URL names](#an-opened-event-is-a-column-the-url-names)), so a retry sends the reloaded etag. A date that left the list during a save stays on screen as last found, and its writes stay refused until it is reopened, which is accepted as rare.

Edit event keeps what was typed and follows the rest. Its one state, `typed`, holds only what the user changed, and a field reads that, else the event as the list has it now, so a refetch moves the untouched fields. The times and the repeat are one entry, because a preset rule names the start's weekday: changing one holds them all. A guest list the user edited says who is on it, while each guest's reply stays the server's, so a second Save can't revert an RSVP.

The form's etag (`useHeldEtag`) is the event's when typing began, not the live one, so a Save over a change the user wasn't told about is refused even though the untouched fields already show it. A refusal brings back the form, however deep the Save was behind a question, and lets the etag move on once, to the event the toast says to check. That next Save overwrites a field typed here that also changed elsewhere: the form can't show both values, and typing is what a refused Save must not lose.

## Every save is one write after at most two questions

Edit event's Save and a drop in a view share one step, `useEventSaveSteps` (`apps/calendar/src/components/hooks/`), bound to one owner like the dialog or drop that mounts it, with that host's `useHeldEtag`. A save of a repeating event first asks which dates it changes, "Edit recurring event", offering every scope on every date, an edited one included, but for a new rule or a changed Private ([§ Private is for a series](#private-is-for-a-series-and-free-comes-from-another-app)). Private on an invitation asks nothing and is for all of them ([§ A guest changes only their own marks](#a-guest-changes-only-their-own-marks-on-a-copy)). Then, when guests of those dates will hear of it, it asks "Send update emails to guests?". Cancel at either writes nothing, and so does a Save with nothing changed, which only closes the dialog. Then it sends one write on the series, with the scope, the opened date's key and only the fields the user changed ([§ The server does a recurring edit in one write](#the-server-does-a-recurring-edit-in-one-write)). A delete is one `DELETE` with the scope and key, for an invitation too. It asks no send question: its own confirm says who is told, by the same rule (`useMailsGuests`), the guests that it was cancelled or an invitation's organizer that the user declined, and for a series it says so for the widest scope.

The question asks whether the server will tell anyone, so it judges as the server does ([§ The organizer's writes fan out](#the-organizers-writes-fan-out-and-only-the-organizers)): the guests of the opened date, for every scope, and the series' own guests for the others, less the calendar's owner, or on a team's calendar the organizer, matched by `isAttendee`. So a member saving on someone else's calendar is asked even when they are its only guest. The browser holds a series' own list only on its row, which it loads for an edited date, and while that row is missing it asks. It never holds the lists of the series' other edited dates, so "All events in series" where only single dates have guests sends without asking.

A move to another calendar is one call for the whole series, so it asks no scope. Within one owner it asks the send question when it carries changes guests will hear of. Before a move to another owner that reaches guests or is an invitation, the step's first question warns, "Move to another calendar owner?", with what each side hears, reading the series' guests as the send question does ([§ A move to another owner is a copy, then a delete](#a-move-to-another-owner-is-a-copy-then-a-delete)), and before a move of a series date with changes it warns that they apply to every date. An event write settles only once the shown list has refetched (`invalidateEventList`), and a move refetches both owners' lists.

## ical.js is the one serializer, and an edit touches only what it changes

`ICAL.Component.toString()` writes every resource, so folding, escaping and parameter quoting are ical.js's problem. It runs with one `bun patch` (`patches/`) holding two fixes that belong upstream, and each goes when a release carries it. `parse._parseParameters` looks for the `:` that ends the parameters only up to the next `;`, since a search to the end of the line per parameter grows with the square of the line. `Component.getTimeZoneByID` scans the root's VTIMEZONEs once and keeps the answer until the root's subcomponents change in number, since a scan per value costs values × siblings when a file names a zone it never defines.

Removing some of a list goes through `keepProperties` or `keepSubcomponents`, one rebuild of the list, because ical.js scans and splices the whole list per item it removes, and adding a component to a new parent removes it from the old one the same way. A rebuild needs a dense cache, so `parseCalendarStream` hydrates every component in order: ical.js caches by index, and a cache first written far along stays a sparse array, where each splice is slow. `buildResource` assembles a new VCALENDAR from rows, for a REST create and for an iMIP message about a whole series. Every other write edits the stored component in place, so every property Eigen didn't touch stays as the client wrote it. A property it does change is rewritten whole, so a retitled `SUMMARY` loses its `LANGUAGE`. Edit event compares trimmed text, so spaces around a client's title, description or location are no edit and stay as stored.

A written `DTEND` removes the `DURATION` that stated the length before it, since RFC 5545 §3.6.1 allows one or the other. An end instant in the second pass of a repeated hour can't be named in the stored zone's wall clock, so it is written as a UTC `DTEND` beside the TZID `DTSTART`, which RFC 5545 allows.

## Eigen writes a VTIMEZONE for every zone it names

Without a VTIMEZONE, strict parsers (ical.js included) read a TZID's wall times as floating (RFC 5545 §3.6.5). `vtimezone.ts` builds one from `Intl` offset data: a zone with a regular DST rule compresses to two open-ended RRULE observances, and an irregular one gets one observance per transition.

A definition a property still names is the client's own and is never rewritten, and one nothing references any more is dropped. A TZID that is no IANA name, such as Outlook's `W. Europe Standard Time`, gets no block when the file defines none: the parser already maps it, and a block under the client's name would state Eigen's rules as theirs. New blocks go in front of the VEVENTs, because a client reads the file top to bottom and a TZID met before its definition is floating to it. `apps/api/src/test/ical/vtimezone.test.ts` checks the generator against `Intl`.

## Two readers, one trust rule

`parseIcs(text)` reads bytes a stranger wrote and keeps no stamp. `projectResource(component)` reads a resource the store wrote and adds the stamps on top of the same projection.

`parseCalendarStream` is the one place a `.ics` becomes a component tree, and `parseResource` is the same for a text that must hold one object. Before it builds a component it refuses a calendar nested past `MAX_NESTING` (8 levels, where RFC 5545 needs 3) with ical.js's own `ParserError`, so each caller's usual refusal answers: a PUT 403, an import 400, a preview 422, an invite card `null`. A resource stored past the limit by an older build still serves its bytes to GET, REPORT, the range read and export, which don't parse it, while a write to it is a 500.

A VEVENT the parser can't read is skipped and counted rather than failing the file: a PUT refuses the payload, the quick look counts it in `dropped`, an import in `failed`. Each VEVENT is wrapped in an `ICAL.Event` built with `{ exceptions: [] }`, which skips ical.js's scan for sibling exceptions. That scan is quadratic over a whole file: 20,000 events took 17 s.

## A time resolves through Intl before the file's own VTIMEZONE

A valid IANA TZID resolves through `Intl` even when the file defines a VTIMEZONE for it. That is the path the builder computes its wall times with, so identical bytes name one instant, and a repeated hour resolves to its first pass. `normalizeTimezone` answers with `Intl`'s own spelling, so the stored `timezone` holds one spelling per zone and the formatters kept per zone stop at the zone count. The bytes keep what the client wrote.

A TZID `Intl` doesn't know goes through `propTzid` (`ical-parse.ts`). It tries the Windows zone table first, because Outlook writes names like `W. Europe Standard Time` (`packages/lib/src/core/calendar/windows-zones.ts`, which leaves out CLDR's `UTC` row, since the Windows name `UTC` is also Intl's). Then it tries the `X-LIC-LOCATION` of the file's VTIMEZONE, where libical writes the IANA name. When neither resolves, the stored `timezone` is `null`, and the file's own VTIMEZONE gives the parser its instants.

Eigen reads that VTIMEZONE itself (`vtimezoneOffset`, `vtimezone.ts`), never through ical.js, because ical.js walks each observance's rule from its DTSTART, Outlook's 1601 included, so its cost follows whatever the file states. It reads only the shape Outlook and zone databases write: per observance a yearly rule of one `BYMONTH` and one `BYDAY`, with or without `BYMONTHDAY` and a `BYHOUR`, `BYMINUTE` or `BYSECOND` that repeats the start time, or no rule at all, and the latest onset the time has passed gives the offset. A rule in any other shape, an `RDATE`, or more than 16 observances, and the whole zone reads as its first STANDARD's `TZOFFSETTO` all year. A floating time maps its wall components through `Date.UTC`, never through the server's zone.

## Recurrence is expanded per read, never stored

An `RRULE` is stored as written and expanded in memory per query. An override is a VEVENT in the same resource, projected with `parentEventId` and `recurrenceDate`, its key. An override keeps its key after it moved, because the browser sends that key back as the date the user opened.

A `UNTIL` ending in `Z` beside a zoned start is an instant (RFC 5545 §3.3.10), so `wallClockRule` (lib's `calendar-utils.ts`) moves it into the series' wall clock before the walk, and a cut writes one: `truncateRRule` ends a timed series one second before the cut day starts in its zone, which every client reads as the same day. Beside an all-day `DTSTART` RFC 5545 requires a `DATE` `UNTIL`, which strict clients insist on, so an all-day series ends on the day before the cut as a date.

An edit asks which dates a rule yields (`ruleYields`, `wall-clock.ts`), and the answer is the expansion a range read makes, over the span of the dates it asks about and with a higher limit. A rule the expansion refuses (`isExpandableRrule`) yields nothing, and neither does a date past 2200. A date past the most one expansion gives counts as yielded, because the expansion stopped before it.

A range read (`occurrences.ts`) asks each calendar of the Home in turn, because every index on `events` leads with the calendar and SQLite scans the whole table for a list of them. Per calendar it loads the single events overlapping the window, the masters that start before its end, the overrides of those masters whose keys can fall in the window, and every override whose own times fall in it, moved there from anywhere. An edited date answers with its series' rule, though its own row holds none, because the browser shows that rule and compares a save against it; every read of a stored event keeps the `null`, which the write path compares on. The masters come through `idx_events_calendar_series`, a partial index on `(calendarId, startTime)` of the rows with a rule and no parent; a query uses it only while its WHERE says `rrule IS NOT NULL AND parentEventId IS NULL` itself. A master that ended long before the window is still read and expanded to nothing, since no end of a series is stored. `apps/api/src/test/calendar/range-read.test.ts` pins that these bounds change no month view.

A range read answers each event once, with the list of its dates in the window (`EventInRange`), and the browser makes the occurrences from it (`occurrencesOf`); an event the caller may not see whole is one block of time per date. Anyone can mail an event with a description of 900 KB or a guest list of thousands that repeats 24 times a day, and an answer that repeats the event per date grows to hundreds of megabytes, which holds up the server for everyone. An override needs its series' rule and organizer, and the organizer is stored in one JSON with the guest list, so `joinedEvents` reads each series once per call, not once per override. An override is an event of its own in the answer, with its own text and guests, which the size limit of a stored event bounds.

Accepted: the repeat line and the Repeat field read a timed `UNTIL` in the edited date's own zone, so on a date made all-day or set in another zone than its series, and on an imported series in UTC or all-day with a timed `UNTIL`, the last day can read one day off. Only a change made in Custom recurrence there saves the day it reads; reading it right takes the series' zone as another field on every occurrence. Reopen if users report a wrong last day.

## The web app reads a shortened invitation

Anyone can mail an invitation with a title of 900 KB or 15,000 guests. A view draws the title on every date and looks for the viewer among the guests of each, and an unfolded guest list of that size freezes the tab for minutes. So the routes that read events pass each through `shownEvent` (`mappers.ts`), which cuts an invitation's title and location where Google Calendar cuts them and its guests to a number no real meeting reaches, with the lines of the viewer and the organizer first and `remainingAttendees` for the others. Only those routes shorten: the file and its rows stay whole, because CalDAV and every write are built from them.

A cut never reaches the file, since a save of an invitation keeps only the reminders, the color and the Private mark of the guest. A save of an event the Home organizes writes back each field that was edited, and an edited guest list whole, where a missing guest reads as removed, so such an event is never cut. `apps/api/src/test/calendar/calendar-route-bounds.test.ts` pins both.

Accepted: a giant title or guest list on an event that is no invitation arrives whole and opens slowly. Only a member's own device, script or import can store one, or a phone that saves a stranger's file on a team's calendar. Reopen if people organize events of that size.

Accepted: a mail whose guests all carry the viewer's or the organizer's own name before the @, on thousands of international domains, costs the server about 0.2 s per read, since only folding a domain tells such a guest is someone else. Reopen if such a mail arrives.

## The server does a recurring edit in one write

`PUT` and `DELETE …/events/:id` take `scope` (`this`, `this-and-following`, or `all`, the default) and `occurrence`, the key of the date the user opened, and `:id` names the series: an edited date's own id answers 400, for a save, a delete and a move alike. `editSeries` (`series-edit.ts`) turns the write into edits for `applyEdits` inside the write lock, against the etag of the file the user opened, and `writeSeries` (`events.ts`) commits them and returns the series before and after for the fan-out. The browser decides no date of a series: it sends only the fields the user changed on the opened date, because `all` gives the series the text it is sent, so an edited date's own title sent back would rename the series. A date the series neither holds nor yields is a 404. A save that names no field writes nothing at any scope and answers the event as it is.

Accepted: a tab from before an update still sends the shapes the server no longer reads, and the server drops a field it doesn't know, so an old create that names `parentEventId` makes an event of its own, an old answer with `remove: true` only answers, and a series shows only at its first date. The data epoch holds the build's commit, so every tab reloads on the first stream it opens after the update ([SSE.md § A restore reloads every tab of the home](SSE.md#a-restore-reloads-every-tab-of-the-home)), and only a tab whose user stays on its leave prompt keeps the old code. Reopen if users report a stray event or a date that stayed after an update.

| Scope | What the write does |
|---|---|
| `this` | Patches the date's own VEVENT, or adds one from the date as its series yields it. A delete is an `EXDATE`. A date already cancelled stays so unless the save confirms it. |
| `all` | Gives the master what the user changed on the opened date, part by part, as the next paragraph says. Every guest the save lists joins the series, and one the user dropped from that date leaves it, and the date takes what was typed. With no `occurrence` the series itself is the opened date. |
| `this-and-following` | Ends the old series before the date and copies the file under a new UID and ids (`copyResource`), without its `RDATE`s, which stay with the old series so no client shows them twice. The copy starts at the date's slot, keeps the later edited and cancelled dates and what is left of a `COUNT`, then takes `all`. Both files commit in one transaction. From the first date it is `all`. An imported file can hold edited dates after the rule's own end, and from one of those the old series keeps its rule as it is: a delete takes that date and every later edited one, each as an `EXDATE`, a rule the user picked starts the new series there, and any other edit is `this`. |

`all` takes each part the user changed, read in the series' own zone, where its rule steps (UTC for an all-day side): as many days as they moved the date, and the clock time, zone, all-day and length only where they changed that date's. So a typed 16:00 is the series' 16:00, a date opened across a clock change moves no clock, and a date with its own time or zone gives the series neither. A date moved by hand before hands on only the days typed now, so a move counts from the day the series gave it. A guest the series already lists keeps the series' answer, since the opened date's answer may be theirs for that date alone. An empty `rrule` means no change.

A rule the user kept goes along with the date (`movedRule`, `recurrence.ts`), and which way depends on what it names:

| The rule | Goes along |
|---|---|
| One day a month: a monthly or yearly rule with a day number, a weekday counted in its month (`+2MO`, or `BYDAY=MO;BYSETPOS=2`; a yearly rule needs a `BYMONTH` for it) or none, which is the start's day | By whole months, when the rule names the date the user moved. The rule takes the new day, its `BYMONTH` and its start go as many months on as the opened date went, and every date is the new rule's day in its own month. Counting days instead would lose dates, because months differ in length |
| A daily rule, or one plain weekday of a daily or weekly one | By as many days: `BYDAY=MO` moved two days is `BYDAY=WE` |
| Several days, such as Monday to Friday, the 1st and the 15th or every Monday of a month, a day number counted from the end of the month or in the year, or a weekday counted in the year (`FREQ=YEARLY;BYDAY=1MO`) | Stays, but for the whole weeks of a weekly rule, whichever date the user moves, the first one included. An edited date then goes where the user puts it, alone, and dragging an unedited one less than a week moves no date for all events, while "This and following events" still splits the series there |

The interval of a kept rule counts from the start as it moved, not from the date the user opened. An `UNTIL` goes along too. In a rule that goes by months it only has to say whether its month's date is in, so it becomes the last day of its month, as many months on, or of the month before when it left that month's date out. A `COUNT` stays, or goes up when the date the user moved would else fall after the end. A counted weekday that counted from the end of the month still does while it stays in its month and at most four weeks are left, because many months lack a fifth weekday from either end. A kept rule's last day also survives a switch to all-day or back, a new zone and a later clock: it is read from the `UNTIL` as the series read it before and written as it reads it after. `apps/api/src/test/calendar/series-move-law.test.ts` holds random moves of rules from the first two rows to this, and random moves of a set of days to its whole weeks, where an edited date goes only when an extra date holds its place. A date the rule doesn't give, such as an `RDATE`'s or one after its end, moves alone.

A month without the day has no date: a series on the 31st skips April, as RFC 5545 says, so one moved to the 31st has fewer dates until its `UNTIL` and one moved from it has more. Accepted: from a 31st, a `COUNT` can end earlier in the year than it did, and an edited date past that end goes, since the user asked for a number of times and not for an end. Accepted: a yearly rule with several months and an interval, moved over the end of a year, comes back in the wrong year for some of them. Eigen writes no such rules.

A rule the user picked, on a create or in a save, is made to fit its event (`settleRule`, `recurrence.ts`), because the form can't know the zone and the all-day of a series whose date it shows. The start goes to the first day the rule names, since Eigen would hide a start the rule leaves out and other clients show it. The form sends a last day as a date, `UNTIL=20270325`, which beside a timed start becomes the last second of that day in the series' zone. An `UNTIL` before the start is a 400, since the event would show on no day. A new title or clock leaves an imported start where it is. A timed series' last day past 2200, where every repeat stops, is stored as 1 January 2200. A `COUNT` picked at `this-and-following` is what the user typed, while a kept one goes on with what was left of it. A rule in a CalDAV PUT, an import or an invitation is stored as written.

An event may end no later than the start of 31 December 9999 (`LAST_END`, `event-input.ts`), because a file states a year in four digits and a time zone needs a day of room. Accepted: only a web write checks this, so a CalDAV PUT or an import stores an event that ends on that last day, and a web save of the whole event then refuses even a new title. Reopen if someone has such an event.

A picked rule that only says what moving the date already gives is that move, with the end the user picked: the two rules name the same parts once `COUNT` and `UNTIL` are left out (`withoutEnd`). The form's presets name the weekday of the form's own date, so changing the date to a Tuesday and then picking "Weekly on Tuesday" is how a person moves a Monday series, and it has to keep the edits as a move does. A new end alone moves nothing.

Accepted: a date moved by hand in an earlier save, and opened later to pick "Weekly on" the day it shows, is no move, since nothing was typed now, so the edits on the old weekday go. Reading it as a move would guess that the earlier save, for one date, was meant for them all. Reopen if people lose edits this way.

Any other picked rule is another rule, and first it needs a day for the date the user opened. That is the date's own day, the one the series gave it moved as far as this save types, when the rule names it. Else it is the day the form shows, when the rule names that one, and else the date has no day in the new series. The two differ only for a date moved by hand in an earlier save: it stays the moved copy of its own day while the rule has that day, and a Thursday moved to Friday becomes the Friday when the user picks "Weekly on Friday".

The rule counts from its anchor: the opened date's day, or without one the first day the rule names from the day the form shows on. So "every two weeks" picked on 12 January keeps 12 January wherever the series started. The series itself still begins where it began, on the first day the rule has from the old start on, or from the anchor when that is earlier. Only when the user opened the first date does that date's own day, moved as typed, take the place of the old start, so moving the first date moves the start.

Accepted: the old first date goes when the new rule has no day there. Keeping it would leave a start the rule doesn't name, which Eigen hides and other clients show. Reopen if users miss a first date.

Accepted: when the first dates of a series were deleted, another rule picked for all events can show dates before the first one the user could see, since the series begins where it began and a deletion takes only its own day. Reopen if users report dates that are too early.

Accepted: a date moved by hand far ahead and opened for "This and following events" starts the new series on its own day, so a picked rule also has the days between that day and the one the date shows on, and a `COUNT` spends itself on them: Monday 11 January moved to Friday 29, then "Weekly on Friday, 2 times", is refused, since the two times are 15 and 22 January. Starting where the date shows would drop the real dates between the two days. Reopen if users report a count that ends too early.

A picked end may not take away the date the user opened, which would vanish without a word. When that date has a day in the new series, in a move the day it goes to, and only the `COUNT` or `UNTIL` leaves that day out, the save writes nothing and answers 400: "This schedule ends before the date you opened. Choose a later end, or This and following events." The day the form shows is not what is judged, so a date moved by hand past the end stays where it shows. An `UNTIL` before the start gets the 400 of `settleRule` first, "The event can't stop repeating before it starts".

Accepted: a rule another app wrote can name the same days in other words than the form, such as a bare `FREQ=WEEKLY` or one with `WKST=SU`. "Weekly on Tuesday" picked for its moved date then counts as another rule, so the edited Mondays go. Comparing the text keeps the test for a move to one line. Reopen if people lose edits of an imported series this way.

Accepted: the form names the weekday the viewer sees and the rule steps in the series' zone, so a weekday picked on a series of another zone can land a day off when the two zones are on different days at that hour. Reopen if users report it.

"Does not repeat", a `null` `rrule`, leaves the opened date as one event, as it shows (an edited date as edited) with what the save typed (`dateAlone`): at `this-and-following` that is the later half, and at `all`, or from the first date, the series itself, under its id, UID and file, so guests see an update of the same invitation. Its rule, `RDATE`s, `EXDATE`s and every other edited date go, and a guest who was only on a date that went hears it cancelled. From an edited date after the rule's own end, `this-and-following` is the `this` edit instead, and the later edited dates stay. With no `occurrence` the first date stays. A guest's copy ends its repeat when the organizer's message names no rule and the copy's own rule is one the index expands (`requestedEdit`, `invitations.ts`). An event that doesn't repeat, an invitation and a rule the index can't expand, which it reads as `null`, take a `null` `rrule` as no change. A date holds no rule of its own, so when a save changes the rule the scope question leaves out **This event**. The event that stays keeps the marks of the opened date.

On an invitation a guest changes only their own marks, at `this` or `all`, and a split is a 400 ([§ A guest changes only their own marks](#a-guest-changes-only-their-own-marks-on-a-copy)).

## Edited and cancelled dates follow their series

A series moves when its master's start, zone, all-day, length or rule changes, and its edited and cancelled dates are then filed again. Otherwise a series moved from Monday to Wednesday shows both the new date and the edited old one, and its `RECURRENCE-ID` and `EXDATE` lines name slots the series no longer has. `applyEdits` files each override's `RECURRENCE-ID` and each `EXDATE` again from the new master, under the key its `moves` gives, and drops a date whose key there is null. A date `moves` doesn't name stays as it is. `applyEdits` decides none of this; its callers do.

For the organizer's save `recurrence.ts` decides, and each edited date's new times travel as ordinary patches in the same write. In a move every date goes along (`seriesMoves`):

- A date goes along also when its old day is still a date, or a series moved by a week would leave its edits a week behind. When the rule names one day a month it goes to the new day as many months on, so the second Monday of June becomes its second Wednesday, and otherwise as many days on as the rule goes.
- Without such a date it goes, and its guests hear it cancelled, such as an edit of a month that lacks the new day. An edit never jumps to a neighbour, or a deleted week would delete another one.
- The opened date goes first, to the day the user put it on when the series has a date there. An edited date the old rule didn't yield keeps such a day. An opened date with an edit of its own then keeps its key and shows there beside it, and one without shows only the extra date there.
- One day holds one edited date: after the opened one, one that stays, else one that goes along, and an edited date before a cancelled one. The others go.

Under another rule nothing goes along (`pickedMoves`). An edited or cancelled date stays under its key while the new series, its start and end included, has that day, and else it goes. So one moved by hand stays where it shows as long as the day the series gave it is a date. Taking edits along would mean searching for the date nearest to each, and a deleted Monday could then delete the Tuesday a new rule keeps.

Only the opened date can take another key: its day in the new series, when that is another than its old one and the series has it ([§ The server does a recurring edit in one write](#the-server-does-a-recurring-edit-in-one-write)). A cancelled date there makes way, since the user put a date on that day. An edited one stays, and the opened date is then a date like the others, whose own edit stays by its key or goes. A guest's answer alone makes an edited date, so who wins can't depend on whether the opened date is one.

In both, a date the old rule didn't yield, such as an `RDATE`'s, stays, though a cancelled one makes way for the opened date. A date at its old slot takes the new slot, one with its own time keeps that clock time, and a date as long as the series follows the series' new length. `apps/api/src/test/calendar/series-rule-law.test.ts` holds random picks on random series to this and to the anchor, the start and the refusal, as `series-move-law.test.ts` does for moves.

Accepted: a renamed or deleted Monday is lost when the user makes the series a Tuesday one by a pick that is no move, such as "Tuesday and Thursday", because the new rule has no Monday to hang it on. Reopen if users lose edits they expected to keep.

Accepted: a Monday moved by hand to Wednesday shows beside the series' own Wednesday when a picked rule has both days, also when it is the opened date. Both are dates of the new series, and dropping either would lose something the user didn't touch. Reopen if users report doubled dates.

A guest's copy walks no rule: an inbound update that moves the series is the truth, so each held date it names keeps its key and the others go. A move is what it is for the organizer's save, a new start, all-day, zone, rule or length (`isSeriesMove`, `recurrence.ts`), so a date the guest set apart alone, such as with a reminder of its own, goes back to the series. A date the copy doesn't hold is ordered by its own revision, as RFC 5546 orders per UID and `RECURRENCE-ID`, unless the message's master is older than the copy's, so an older message brings back nothing a move dropped. Such a date takes the guest's answer for the series, unless the message moves the series and gives the date an answer of its own. So does a held date once the series starts on another day, since its key may then name another date than the one the guest answered. A guest's own cut drops its dates through the same write, and its `X-EIGEN-GUEST-CUT` stays a date, so a series that moves earlier shows dates before the cut again, which is accepted.

Accepted: an outside organizer who moves a series without sending its edited dates resets them in the guest's copy, since the copy follows the message rather than guessing a shift. A guessed shift would disagree with the organizer whenever their app moves dates another way. Reopen if a calendar app is found that sends a moved series without its exceptions.

## A RECURRENCE-ID names the original date

An override's `RECURRENCE-ID` and an `EXDATE` both name the date the series would have had, computed from the master in its own DTSTART form, value type included. It is never the override's moved start, and never `VALUE=DATE` because the override was toggled to all day. Either would match no date and orphan the override (RFC 5545 §3.8.4.4). The master is read from the file after its own patch, so an override that arrives in the message that moves the series names the new time.

A copy of one date holds no master to compute that instant from, so it keeps the organizer's own `RECURRENCE-ID`, in its file only, written back in the zone the organizer wrote it in. A floating `RECURRENCE-ID` names no instant, so a copy keeps only its date. Every answer a guest gives names its date as the guest saw it: the edited date if there is one, else the date as the series yields it (`dateOf`, `series.ts`), with the `RECURRENCE-ID` the stored file holds (`storedRecurrenceIds`), read before a delete erases it, since Google and Outlook match an answer to their date by that instant. The relay gives a guest invited to one date the series' original slot in the series' zone, as a mailed REQUEST does.

That key is provisional until the series arrives, because the copy's own file may not state the series' zone. A lone `RECURRENCE-ID` that reaches a copy holding a timed master is keyed again in that master's zone (`occurrenceKey` in `invitations.ts`), and so is each date of a copy of single dates when a timed series replaces it.

## A date is keyed by its wall-clock day in the series' zone

Expansion runs in wall-clock space, so an override must key to the same day to attach to its date. **A timed `RECURRENCE-ID` or `EXDATE` names an instant (RFC 5545), and it keys on the day that instant falls on in the series' zone, whatever zone it is written in.** So an override an organizer names at 17:00 New York replaces the Auckland series' date at 09:00 the next day, the one the guest would otherwise see twice. `recurrenceKeyOf` is that one rule for the projection and for every edit of the file, and `apps/api/src/test/calendar/calendar-timezone.test.ts` pins it.

The series zone is the TZID of each UID's master DTSTART, and a timed master with none keeps its series in UTC. A `DATE` value keeps its date, and a floating one reads in the series' zone. An all-day series has no clock, so a timed value on it keys on the date it is written on. A date a file holds without its master keys in the zone its `RECURRENCE-ID` is written in, and a zone only the file defines keys in UTC.

Accepted, each rare and each from a file written outside Eigen: a series whose zone changes keys its overrides in the new zone, so one near midnight can land a day off; a lone `RECURRENCE-ID` the organizer writes malformed is written back with a time Eigen picks, so its date may re-file a day off when the series arrives; and one organizer who writes two lone dates on one key, one in UTC and one in a TZID, leaves the guest one of them. Reopen if guests report dates a day off.

Each `EXDATE` becomes a synthetic cancelled row. Its id and SEQUENCE come from the `X-EIGEN-EXDATE` stamp beside it, or the master's SEQUENCE when a client wrote the `EXDATE` itself. The row holds the date's times and no title, guests or other text of the series, because a few bytes of `EXDATE` make a whole row and the storage budget counts the file alone. Every row does repeat the UID, so one over 255 characters is stored by no PUT and no invitation (`isStorableUid`). Rows from before this rule keep their title until their file is next written.

An event ends at its `DTEND`, or at its `DURATION`, as Apple and Outlook both write. A timed VEVENT with neither is drawn as one hour, an all-day one as one day. A `DURATION` is added as plain seconds, because ical.js's own `endDate` steps month by month and takes as long as the number says, so a timed `P1D` across a clock change is 24 hours.

## Expansion is bounded because it walks from DTSTART

`rrule.between` steps from DTSTART to the window on the shared event loop, so a range read first moves DTSTART near the window by whole intervals (`startNear`, `wall-clock.ts`), and a series from 1900 costs what a new one does. A rule with a positive `COUNT` can't move, because its end follows from its first date, so it still walks the whole way, and its limit is below. A negative `COUNT` never ends a rule, because rrule counts it down for ever, so a series stored with one moves like any other. A rule with no date in the window stops at the window's end, because our `bun patch` of rrule ([CONTRIBUTING.md § Dependency patches](CONTRIBUTING.md#dependency-patches)) checks that end at every step. Unpatched it looks only at a date it finds, and walks on to its last year, 9999. rrule takes no step limit, so the cost follows the numbers a rule states, and `recurrence-limits.ts` bounds them before anything walks:

- A sub-daily rule, or one with more than 31 values in a list such as `BYDAY` or `BYSETPOS`, is a 400 at the REST boundary. In a parsed `.ics` it is stripped from the projection, because refusing a whole file or invite over it is worse. rrule goes through a list for every day, month or year it steps over, and the longest a person writes out is the days of a month. The REST schema caps the text at 2,048 characters before anything reads it, and a rule within these limits stays under 1,200.
- A rule that holds a `DTSTART`, or an `INTERVAL` other than 1 or a higher whole number (`stepsAhead`), is refused the same way: that `DTSTART` can bring a zone, with which rrule walks on to 9999, and on such an `INTERVAL` it can walk for ever. ical.js drops a `DTSTART` and reads `1.5` and `-1` as 1, so in a `.ics` only an `INTERVAL` of 21 digits or more, which it prints as `1e+25` or `Infinity`, falls under it. Accepted: a series an older version stored with one shows on no day, because `expandWallClock` gives it no dates.
- A recurring DTSTART must fall between 1900 and 2200, and a window starting past 2200 has no repeats.
- A rule is tried once when its resource is stored (`isExpandableRrule`): rrule looks for one date from the series' own start, for 40 years times its interval, the longest a 29 February on a given weekday stays away, and never past 2200. A rule with none, or one rrule refuses, is stripped like a sub-daily one. The verdict is the stored row, so a range read tries nothing.
- A rule whose `COUNT` is negative or over 3,650, or takes more than 3,650 steps to reach, ten years of a daily rule or 70 of a weekly one, is stripped too (`endsInReach`), and the Custom recurrence dialog takes no higher number (`MAX_RECURRENCE_COUNT`). Accepted: a series stored before the limits on lists and counts still shows its dates, but one of them can't be edited alone, and the next save of the series drops its repeats, or is a 400 if a list is too long.
- A range read takes at most the first 500 dates of an event in its window (`MAX_DATES_IN_RANGE`), a few less for an event in a time zone, whose window is widened by a day on each side, and covers at most five years from the query's start or the series' own, whichever is later. So in a wider window, a series whose only dates lie past those five years is not found. Every reader of a range gets the same dates: a view, a shared or team calendar and the blocks of a Free/busy share or a private event.
- An edit works out up to 10,000 dates of a rule (`MAX_OCCURRENCES`), because it counts the dates before the one the user opened and asks which edited dates the rule still names. A cut there would lose dates, not leave them out of a view.

Converting each date to its time zone costs far more than finding it, and an event that starts 24 times a day and lasts for years overlaps every view with all its dates, so the limit on dates bounds a read. A `COUNT` rule still walks from its first date. At the most dates it may have, a series from 1900 takes 5 to 30 ms of CPU a read, whatever its lists, or up to 50 ms in a view near 2200.

Accepted: every read pays that for every such series, so fifty invitations with these rules hold the server for one to two seconds each time the calendar opens. A limit under 3,650 dates would take the repeats off real long series, and storing where each series ends is a migration. Reopen if a real calendar is slow to open.

Accepted: an event with more than 500 dates in a view misses the last of them, and nothing says so. A short event gets there only with 12 dates a day on every day of a six-week month, or 18 in Schedule, and Eigen's own form makes one a day at most, so only a file, a device or a script brings such an event, and a week or a day view shows all its dates. Dates that each last for weeks or years overlap in every view, and the ones that stay cover the same days. Schedule lists each of them on each day, so one such event is 14,000 rows and takes 0.7 s to draw. Reopen if someone misses a date.

A stripped rule stays in the stored bytes, except in a mailed invitation, because that copy is written from the parsed event. There only a rule that is stripped when it is tried or counted stays. The event draws as one date, and `hasUnindexedRecurrence` makes a CalDAV time-range query return it for every window, so a client that expands the rule itself misses nothing. An `RDATE` takes the same flag, and a `RANGE=THISANDFUTURE` override degrades to a single-date edit.

## An all-day event is midnight UTC with an exclusive end

An all-day event's bounds are midnight UTC, and `endTime` is the day after the last day. The frontend reads the UTC date and never converts it. With an exclusive end, one invariant covers both kinds: `endTime < startTime` is a 400 over REST and a 403 on a PUT, and a zero-length event is legal. Inbound iMIP clamps a reversed interval to zero instead, because dropping an emailed invite is worse than showing it short.

The web dialogs hold a timed event as a date and an `hh:mm` per end, so a default end is computed from the start as a `Date` (`endAfter`), never by adding minutes to the time string, which wraps at midnight onto the start's date. `bun test` runs in UTC, so a test of the New Event default pins the clock with `setSystemTime`.

`timezone` is nullable: only the web dialogs always set one. So `formatEventWhen` takes the fallback zone as a required argument. The browser passes `viewerTimeZone()`, the zone the grid draws in. Invitation mail has no viewer and must not borrow the server's zone, so it renders a zone-less event in UTC and says so.

## A view's URL names its mode and a local day

The web app's page is `/view/$mode/$date`: a mode (`day`, `3day`, `week`, `month`, `schedule`) and the focused local day as `YYYY-MM-DD`. Every range the grid draws or fetches is derived from the two in `calendar-view.ts`. The URL holds a day and not the range, so switching mode keeps the day; a range would send Month to Week from November to the week of 26 October, since a month's range starts on the Monday before its 1st. Days step through the `Date` constructor, never by adding 24 hours, so a DST week keeps seven calendar days.

A link from another app, such as Mail's View in Calendar or a notification, goes to `/?date=…&eventId=…` through `calendarEventLink` and names no view, so the start page opens the view the user last picked on this kind of device. `useCalendarViewPreference` keeps one per layout in the user's settings, since a phone shows fewer days, with a browser copy that opens the view before the settings load. A pick saves only where the user picks a view, so the arrows, Today and a deep link save nothing, and a day's date in the grid opens Day without saving it: drilling into a day is a look, not a pick.

Accepted: an invitation's notification stores only its start instant in its tag (`parseCalendarInviteTag`), and `calendarEventLink` turns that into the viewer's local day, so west of UTC an all-day invitation's link lands on the day before. The fix changes the stored tag for a rare case. Reopen if users report it.

The sidebar's mini month (`MiniMonth`) stands over the calendar lists, right under **Create event** and on a phone under the view links. The month navigates and a calendar's row only switches it on or off, so navigation comes first, though it leaves the lists less room. Only the lists scroll, so the month stays in view, and on a low phone screen they get little room. It browses months in its own state and never touches the URL, and the sidebar keys it by the focused day, so a view that moves brings it back to the focus without an effect that syncs the two. The sidebar sits in the root route, so it reads the mode and day from the view route's match (`useMatch` with `shouldThrow: false`), and the URL is parsed in one place.

## An opened event is a column the URL names

A click on an event opens it in a detail column at the right of the grid ([LAYOUT.md](LAYOUT.md#a-columns-width-is-its-role-on-the-page)); edit and create stay dialogs. The URL is the open state: `?eventId=` names the event by its series' id, and `?occurrence=` names a date of a series by its key. So a reload, a link and the browser's back all agree with the screen, and `useDetailHistory` gives it the history rule every detail shares.

`useEventDetailState` reads the event from the list the route loaded, so what the column shows and the etag it writes with follow every refetch. While the URL names it, the column keeps the last copy it found when the list lacks it, during a save or a refetch. A link with no date on a series, which is what `calendarEventLink` writes, opens the date on the view's day, else the one nearest it, and replaces the URL with its key. An event the view never found shows "This event isn't in this view". The column stays open then, as shared calendars load separately and the event may still arrive.

A view reads the user's own events, their calendars, the list of calendars shared with them and each shared calendar's events apart, and any of them can fail. Without the user's own calendars or events there is nothing to show, so the page says why in place of the grid. Then an open event that was not loaded yet has no column either. When only shared ones fail, the grid shows what did load under a line that names the calendars it lacks, as Drive's Trash names a drive. One the server refuses, such as a share that was taken back, is not named: its answer stays the same, so the line would never go. The open event's column never says that an event isn't in the view while one of them failed.

A save can give the open date another key: a split makes a new series, "All events in series" with a move to another day changes the date's key, and a move to another owner's calendar gives a new id. So Edit event and a drop hand the route an `EventSave` through `onSaved`: the date the save started from, the event the server stored, and where the user put that date. Once the list refetched, `useEventDetailState` reads the saved event's date at that start, else the open key while the list still names it, and the URL takes that key by replace, or the column closes, such as after a new rule that leaves the open day out. Every view navigation keeps `?eventId=` and `?occurrence=`, so the column stays open while the user checks another week.

## The time grid draws what pure layout functions decide

Day, 3 days and Week are one `TimeGrid`. Where everything goes is decided in `calendar-layout.ts` and tested there, because happy-dom has no layout; the component only turns minutes into pixels. An event goes to the all-day lane when it is all-day or lasts 24 hours or more (`inAllDayLane`), so a long trip is one bar. Bars take lanes through `allocateLanes`, the function month rows use too. Timed events split per local day, and overlapping ones share the width (`layoutTimedEvents`). Positions are wall-clock minutes from the day's local midnight, so 09:00 sits at 09:00 on a DST day, and a block is drawn at least `MIN_BLOCK_MINUTES` long; that drawn length is also what collides, so the event right after a short one sits beside it rather than under it.

## An event on the grid is drawn as a card is, and opened it has no block

An event on a view is the same tile as a card on a Stickies board, so the two apps read as one: every block, bar and drag ghost reads the shared `.eigen-block` class and `colorSurface` ([LAYOUT.md](LAYOUT.md#an-item-is-one-square-block-and-an-opened-item-reads-block-meta-sections)), with state such as a pending outline merged over it (`eventSurfaceClasses`).

Opened, an event takes the meta line and captioned sections every opened item has, but not the colored block a card puts on top (the owner's ruling): a card's color is one a person picked to mean something, while an event's only says which calendar it is on, and the grid already shows that. `EventDetailCard` (`packages/ui/src/components/calendar/`), which the detail column and the `.ics` quick look share, draws it. A web address in the location or description is a link cut to one line, with the whole address in its tooltip (the owner's ruling).

## A month row fits as many lanes as its height

Month is a column of week rows with events in lanes under the dates. `monthWeekLayout` gives each week row its bars, so a three-day trip is one bar per row. The view measures the first row with `useElementSize` and passes the lanes that fit, so a tall window shows more events and a phone fewer. The per-day rule is Google's: a day keeps every lane while its events fit and gives its last lane to "N more" only when they overflow. A bar that any of its days can't hold is hidden on all of them and counted on each. "N more" opens a modal popover listing the whole day by `dayEvents`: modal, so the click that closes it never reaches the day below to open New event.

## Clicking or dragging an empty slot opens New event

The grid owns no dialog: it hands the route a `NewEventTimes` (start, end, all day), and the route opens `CreateEventDialog` with it. While an event is open the grid is the column's list (the owner's ruling): a click on an empty slot only closes the column, so a click to dismiss it never makes an event, while a drawn range closes it and opens New event, because a drag can only mean create. A mouse or pen press goes through `useViewDrag` over `usePointerDrag` and past `DRAG_THRESHOLD_PX` draws a draft. Touch is filtered out before the hook, since the hook prevents the press and a finger must keep scrolling the grid. The browser sends a click after a drag's release, and after Escape too, because the pointer stays captured, so `useViewDrag` sets a flag on release and on cancel that the view's `onClickCapture` spends.

## An event keeps its length when its start date moves

In New event and Edit event a new start date moves the end by as many days, so an event past midnight or over several days keeps its length, where an end left on the old day could fall before the start, which the server refuses. A new start time leaves the end where it is while that is at least 15 minutes later, and otherwise puts it an hour after the start. Both dialogs draw these fields with `EventFormFields`.

A date input reads as empty while any part of its date is missing, so `DateField` keeps an emptied box to itself and hands the form only whole dates: an empty date would give the repeat picker an invalid start to read a weekday from.

The Repeat select offers presets, some named after the start date, and as its last row **Custom…**, which opens a Custom recurrence dialog like Google Calendar's over the event form (`custom-recurrence-dialog.tsx`). `recurrence-rule.ts` turns a rule into that dialog's fields and back, and writes it exactly as a preset is written, so a custom pick that equals a preset shows as the preset. Accepted: the dialog has no field for some parts a file can bring, such as a list of month days or `BYSETPOS`. Done with nothing changed keeps the rule as it was, and any change writes a rule of what the fields show, since a field for each part would make the dialog more than Google's. Reopen if users lose such a rule by editing it.

Accepted: the dialog has no field for the day of a yearly rule either, and keeps the rule's own month and day. A user who changes the start date and then the interval in one edit gets the rule's old day back, weekly and monthly ones too, which the dialog and the Repeat line name; a preset in the select takes the new one. Taking the start date's day instead would move the whole series when the opened date is one that was moved. Reopen if users report an event on its old day.

Accepted: Enter in an emptied date box saves the event with the date from before the box was emptied. Reopen if it surprises people.

## Dragging an event saves through a host bound to its owner

A mouse or pen drags an event through the same `usePointerDrag`, so a press below `DRAG_THRESHOLD_PX` stays the click that opens the detail. In the time grid a block's body moves by days and minutes (`movedTimes`), its bottom edge resizes the end (`resizedTimes`), and a bar moves by days. While it drags, a ghost draws the event at its target and the event itself stays put, so the element that holds the pointer capture never unmounts. A drag never turns an all-day event into a timed one or back.

Only an event `useCanReschedule` allows starts a drag: one on a calendar the user may write, unless the server calls it an invitation. A drop mounts one `EventDropHost`, bound to the event's owner as Edit event is, and saves through the same `useEventSaveSteps`, with its questions ([§ Every save is one write after at most two questions](#every-save-is-one-write-after-at-most-two-questions)). From the drop until the host goes, the view draws the event at its new place (`useEventDrop`), and the host goes once the save resolves, after the list refetched, so the list stays the one truth and no cache is edited. A refused drop reloads, toasts and snaps back. One drop runs at a time.

## Google's keys are on by default and off under a dialog, a menu or a focused column

`useCalendarShortcuts` binds Google Calendar's keys on the whole page: `t` today, `j` / `k` and the arrows step, `d`, `x`, `w`, `m` and `a` switch the view, and `c` opens New event. Unlike Mail's Gmail set, which waits for a setting, they are on from the start, as in Google. The toolbar calls the hook with `enabled: !useDialogOpen() && !useMenuOpen() && !useFocusInDetail()`, since the keys listen on the document and would otherwise act behind a dialog, an open menu or beside the event column, which has no focus trap. The hook lives in lib because lib already depends on `@tanstack/react-hotkeys` and Calendar's `package.json` does not.

## Sharing is pushed, and team calendars are off by default

A share grants `free-busy`, `read` or `write` ([§ One rule decides what each permission sees](#one-rule-decides-what-each-permission-sees)), which the apps call **Free/busy**, **Viewer** and **Editor**, the last two as in Drive (`CALENDAR_PERMISSION_LABELS`), and names its person by a reference in `targetId`: a member's id or `team_<id>`, as a Drive share does ([ACL.md](ACL.md)). A guest has no calendar, so a share with an address outside the server is refused (`PERSON_REFUSALS.calendarOutside`). Edit calendar sends the shares only when they were edited, so a rename never gives access back to someone another window removed. It then sends the whole list, so `acceptShares` (`shares.ts`) keeps a share already on it as stored, a former member's included, and checks only an added one. So a calendar shared with someone deleted can still be shared with others, and their share reaches nobody, never the next holder of their address (`calendar-share-references.test.ts`). When a save sends the shares or changes the name, as a rename from a phone does, `share-propagation.ts` writes the calendar into each named recipient's `shared_calendars` ([ACL.md § Share Propagation](ACL.md#share-propagation)).
Deleting a shared calendar propagates after the row is gone, outside the write lock, so every reader then reads as having none, and their Home drops the entry and tells them their access was removed, as an unshare does.

A `TeamHome` starts with its calendar off, and a team whose calendar is off has no calendar until an admin enables it from the Admin app: `TeamHome.hasCalendar` is false and its `calendar` getter throws 404. So a member's event write answers 404 and a calendar message to the team is dropped; switching it on again shows what was stored before, and nothing sent while it was off. Members get the team calendars in their `shared_calendars` at `read` on each `GET /calendar/:ownerId/shared`, and a share on a team calendar upgrades them ([§ The team sync removes an entry only on an answer](#the-team-sync-removes-an-entry-only-on-an-answer)).

Creating, changing and deleting a team calendar takes an org admin or the owner (`requireTeamAdmin`, since teams have no roles), because the admin sets its shares; any member may list them. Every event route takes the calendar share instead (`checkCalendarAccess`), so a member's `write` share is event-level. REST bounds are never tighter than what a PUT may store, or an event a CalDAV client stored would be uneditable in the web app.

## One rule decides what each permission sees

`lib/calendar/event-visibility.ts` holds the one rule, and the range, the single event and the export all ask it:

| Permission | A public event | A private event |
|---|---|---|
| The owner, or `write` | Whole | Whole |
| `read` | Whole | One block per date, or nothing when it is free or cancelled |
| `free-busy` | The same blocks | The same blocks |

A block (`FreeBusyBlock`) is a start, an end, all-day and a status, and names no event. The browser draws it as "Busy". Who may write sees everything, so nobody moves or overwrites an event they can't read. A free event takes up no time, so it is no block, and neither is a cancelled one, so its existence doesn't leak.

A single event is a 403 for a `free-busy` caller, and a private one is the 404 of a missing event for a `read` caller. An export hands out whole files, so for a `read` caller it leaves out each file with a private date, the public dates of that series included, and such a file asked for by id is the same 404.

`GET /calendar/:ownerId/event-range` reads every calendar of a Home at once, whatever each one's shares say, so it answers its owner alone. A team's calendars are read one by one, each under its own permission. CalDAV serves only the owner ([CALDAV.md](CALDAV.md#caldav-serves-the-owners-own-calendars)), so it hides nothing.

Accepted: someone who made a private event on a calendar and later lost write access sees a block of it, because the rule asks the permission and never who created the event. Reopen if people miss their own events on a team's calendar.

## Private is for a series, and free comes from another app

A date is private by its own `CLASS` or its series', so no edited date of a private series shows because its own VEVENT lacks the line, and one private date hides itself alone. The web app sets Private for a series, as Google does: a changed Private leaves **This event** out of the scope question, as a changed rule does. A date that another app marked private apart keeps its mark until someone changes Private on that date.

A save sends Private only when the user changed it, so `CONFIDENTIAL` survives an edit of the title. Private changed for a series reaches its edited dates by the rule a title follows (`followMaster`, `ical-component.ts`): only the dates that held the series' old value take the new one. Guests hear the change. A private message hides their copies; a public one leaves them as they are.

The event form has no Busy or Free: beside Private a second choice about what others see confuses, and it matters only on a shared calendar. So an event made in Eigen is busy, an all-day one too, and the routes drop an `availability`. Free comes from another app, such as Outlook or a phone, and is read from each VEVENT alone. Every web write keeps it: another title, All day, a move, a split, and "Does not repeat" on a date with a mark of its own (`dateAlone`, `series-edit.ts`).

Accepted: a series made private and later public opens a date that was private apart, since both then hold the same value and nothing tells them apart. Remembering it would take a stamp for each date. Reopen if someone loses a private date this way.

## The team sync removes an entry only on an answer

`syncTeamCalendars` (`get-calendar.ts`) asks each of the user's teams for its calendars and for its shares with the user through the home relay ([SCALABILITY.md § Reads across many homes go through getFromHomes](SCALABILITY.md#reads-across-many-homes-go-through-getfromhomes)). A read leaves out a team that fails or is slow, so the sync tells the answers apart:

| A team's answer | Its entries |
|---|---|
| Null: it has no calendar | Removed |
| None: it failed or did not open in time | Kept, so a slow or restoring team never empties the list |
| Its calendars, but no answer for its shares | Kept as they are, since a default of `read` would lower a `write` share |
| Its calendars and its shares | Each listed calendar at the permission its shares give, else `read`, and an entry for a calendar it no longer lists removed |

Joining or leaving a team runs no share propagation, and a push can be lost, so the same sync resolves every entry of an owner outside the user's teams again, from the shares that owner still has for the user. An owner that answers without an entry removes it, so an unshare whose push never arrived still leaves the list. An entry whose owner gave no answer stays until one does.

Accepted: an owner who unshares a calendar and shares it again while the sync runs can lose the new entry from the user's list, until that share changes again. It takes both changes between two reads of one sync. Reopen if a shared calendar goes missing.

## Asking about another owner's calendar never opens a home it would create

Some reads take another owner's id before any permission exists: the share check behind every event route (`checkCalendarAccess`), `shared-with-me`, the team sync, the teams list and the reconciliation when someone joins a team. Each checks that the owner's home folder exists before it opens the home (`homeFolderExists` in `apps/api/src/lib/config/paths.ts`). All answer as a calendar the caller may not see: 403 for an event or the access list, and `[]` for `shared-with-me`. So a caller can't tell which ids exist, and asking never creates a home folder that the backup would then pick up. An id that is no user's or team's id, such as an address, answers the same without reaching the folder check, since its text could name any path on the disk.

## Calendar shares the home data budget

Calendar counts against the home data quota with mail and contacts ([QUOTA.md](QUOTA.md)). `Calendar.size()` answers from the in-memory `eventsBytes`, so a device sync costs no query per resource. Each commit reads its delta inside its transaction and applies it after, so a rolled-back write moves nothing. A rewrite is credited the bytes it replaces, so a shrinking edit is never refused. A delete and a move within one Home are not metered, and nor is a message that cancels dates of a series, though each date adds an `EXDATE` and its stamp to the file. A move to another owner stores a new copy in the target Home, which counts against that Home's budget and can refuse the move with a 507. An inbound invitation over budget is dropped while its mail still lands, because a fire-and-forget receiver has nobody to answer a 507 to.

## Every write is announced to every Home that sees the calendar

A change broadcasts a `calendar:*` event ([SSE.md](SSE.md)) to the owner's tabs and to the loaded Homes of whoever may read the calendar (`Calendar.announce`). It names the owner and nothing more, and the tab refetches. Who hears it follows `checkCalendarAccess`: on a team's calendar the team's members, whatever its shares say, because someone outside the team gets a 403 there even when a share names them, and on a person's calendar everyone its shares name, by id or through a team.

A change to the list of calendars, such as a new or renamed one, also reaches a team's members, who list its calendars with no share. So does turning the team's calendar on or off (`TeamHome.announceCalendarSwitch`), which makes its calendars appear or go. Their tab then refetches their shared list, since that read is what brings a team's calendar and its name in ([§ The team sync removes an entry only on an answer](#the-team-sync-removes-an-entry-only-on-an-answer)). On a person's Home it reaches only their own tabs, because a changed share or name is pushed to each sharee, whose tab refetches its shared list and the owner's events, since a permission decides what those show. An unshare refetches the list and no events: the calendar leaves the list with its events, and reading them would be refused.

A write that changes nothing announces nothing. An import writes each series through the store, which announces nothing, and sends one `calendar:events-changed` when it ends if it wrote a series. The frontend hooks and the SSE handler that invalidates them are in `packages/lib/src/core/calendar/`.

## An invitation reaches a member as a copy and a mailbox as mail

A person on an event is a member, named by their id in the line's stamp, or a mailbox, a line with no stamp. Eigen gives a member a copy in their own calendar, and it sends a mailbox the invitation by mail. It never mails a mailbox it hosts itself, since a person there gets a copy or is nobody, and a deleted member's address never reaches the next person who gets that address.

1. A line with a stamp reaches that person: a living member gets a copy in their Home over the home relay, and a stamp whose account is gone reaches nobody, never whoever holds the address now.
2. A line with no stamp is a mailbox. It gets the invitation, the update and the cancellation by mail, and nothing else: no copy, no access and no stamp later ([§ iMIP mail](#imip-mail-carries-the-projected-event-never-the-stored-bytes)).
3. Eigen never mails an invitation, an update or a cancellation to a mailbox it hosts: hosted mail is on and the address is on the mail domain (`isHostedAddress`). Such a line is a member, a team's address, or nobody, so the event form refuses a hosted address no member ever held and a team's address, since a team is invited through its members (`stampForGuest`). On a server whose mail lives elsewhere, such an address is a mailbox under rule 2 ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#hosted-mail-and-the-relay-are-environment-not-settings)). Two mails reach a hosted mailbox on purpose: the notice mail a member gets beside their copy, and an answer to an invitation that came by mail.
4. A write looks an address up once, when it adds the address ([§ Only an address a write adds is looked up](#only-an-address-a-write-adds-is-looked-up)).
5. An answer goes the way the invitation came: over the relay to the organizer's Home, or by mail to the mailbox the invitation came from ([§ A linked copy is an ordinary resource](#a-linked-copy-is-an-ordinary-resource-with-the-organizers-stamp)).
6. Only a save in the web app tells guests anything. A save from a phone over CalDAV stamps the addresses it adds and sends nothing ([CALDAV.md § A PUT is judged inside the write lock](CALDAV.md#a-put-is-judged-inside-the-write-lock)).

Accepted: a CalDAV client that adds a team's address is not refused, as no address a PUT adds is, and the line gets no stamp, so on a server that hosts the team's address it reaches nobody. Reopen if teams are invited from phones.

Accepted: a deactivated member still gets the copy, and the organizer only sees that they have not answered. Skipping them would leave a wrong calendar after Reactivate. Reopen if organizers keep inviting people who left.

## A linked copy is an ordinary resource with the organizer's stamp

An invitation to a member puts a linked copy into their default calendar. Out is `invite-propagation.ts`, in is `invitations.ts`, mail is `imip.ts`. The copy is a resource whose VEVENTs carry `X-EIGEN-ORGANIZER-EVENT` and `X-EIGEN-ORGANIZER-USER`, projected to the indexed `organizerEventId` and `organizerUserId` columns. `findLinkedEvents` looks a copy up by that pair among its own VEVENTs only, a master or each date of a copy of single dates, because an override inherits the link and would otherwise answer for its series.

Only a trusted transport sets the link: the relay envelope, or a verified iMIP sender. The routes' event schema has no field for the organizer, so a web save keeps the stored one. The link says where the guest's answer goes: a Home, the organizer's id or `team_<id>`, or a mailbox, the sender's address as an email reference, which `getHome` refuses with 400. One function, `answerOrganizer` (`invite-propagation.ts`), sends every answer, an RSVP and a decline on delete alike: a mailbox by an iMIP REPLY, whose loss the guest hears in the bell, a Home over the relay, and a copy with no link, such as an invitation a phone stored, tells nobody, because its `ORGANIZER` is only text a client wrote. An invitation mailed from an own-domain address stays a mailbox: the server cannot prove which member sent a mail.

## A guest changes only their own marks on a copy

On a linked copy, a save keeps changes to reminders, color and Private and drops the rest (`guestPatch`, `events.ts`), on one date or on all, and a move to another owner's calendar keeps the same ones. The edit dialog disables the other fields (`detailsDisabled`), so a save never drops them silently. The calendar select stays live, because moving the copy to another calendar is allowed. The dialog saves Private for the whole copy without a question, and no guest or organizer hears of it. Free is the guest's own too, but only their device sets it ([CALDAV.md](CALDAV.md#a-put-is-judged-inside-the-write-lock)).

**A message can hide a copy and never opens one.** A new copy takes both marks from the invitation, by relay and by mail. After that a private message makes the copy private, one that isn't leaves the guest's mark alone, and no message changes Free. When a series replaces a copy of single dates, one private date hides the whole copy, because a date the series lists no exception for shows through its master, while Free stays on the dates that had it. One more single date is private when the guest hid another date of that copy, and free only when its own message says so.

**A split takes the guest's marks along.** The later half of a split has a new UID, so a guest's Home files a new copy, which would be open again. So the relayed message names the series it was split from (`splitFrom` on `InvitationLink`), and `fileNewInvitation` looks that copy up by event id and organizer, as every lookup by link does, and starts the new copy with its reminders, color, Private and Free. One private date of the old copy hides the whole new one. `tellAll` (`events.ts`) hands the new series over before the old one's change, and the Homes hear them in that order, because that change can cancel the last date a guest of single dates holds, and their copy with it.

A mailed answer leaves out `CLASS` and `TRANSP` (`shapeForImip`, `ical-component.ts`), since on a copy both are the guest's own.

Accepted: a redelivered private message, or the organizer's next one, hides a copy the guest opened. Keeping it open would take a stamp for the guest's choice, and hiding too much is the safe side. Reopen if guests report copies that keep turning private.

Accepted: a copy filed without the `CLASS` its organizer sent, as Eigen filed them before it read that line, stays open until the organizer's next private message, since nothing in the copy says it was private. Reopen if a colleague reads such an event.

Accepted: Free follows no later message, so a copy that started as Free stays Free when the organizer gives the all-day event a time, and a date the organizer cancels and later restores comes back with the series' Free. After a split a date the guest freed alone can read as Busy, when the new series lists no exception for it. Reopen if guests are booked over such a meeting.

Accepted: a guest's mark on one date goes with that date's override, when the organizer's new time, length or rule drops it or when they cancel the date. Reopen if such a date shows what a guest had hidden.

Accepted: a copy filed anew has none of the guest's marks, such as after the organizer moved the event to another owner's calendar, after the guest deleted the copy or was removed and added again, and after a split that reaches the guest by mail, whose file names no older series, or that a second save of the new series overtakes. Reopen if a colleague reads an event a guest had hidden.

Accepted: a guest's device that marks one date the copy holds no VEVENT for changes nothing, as with that date's alarms ([CALDAV.md](CALDAV.md#a-put-is-judged-inside-the-write-lock)). Reopen if guests mark single dates from a phone.

Whether an event is somebody else's invitation is decided once, on every read (`toEvent` in `mappers.ts`), and the REST event carries the answer as `invitation`. An event is the owner's own while its organizer's stamp is the owner's id, and one with no organizer is everyone's own. An organizer with no stamp is an outsider, so the event is an invitation. Apple Calendar and Thunderbird write the account's own address as `ORGANIZER` on every event they create with guests; the PUT stamps that address with the owner, so the event stays theirs. A team's own events name either the team or the member who first gave them guests, so on a team Home the invitation link (`organizerEventId`) decides. An override is judged by its series. Every write, `rsvp()` and the inbound REPLY lookup read this one answer, and the browser asks no rule of its own. A CalDAV PUT reads the link stamp instead ([CALDAV.md](CALDAV.md#a-put-is-judged-inside-the-write-lock)). `calendar-whose-event.test.ts` pins it.

The user's own line on an event is the one their stamp names, or by address on a line with no stamp, such as on a mailed invitation (`isAttendee` and `getInviteStatus` in `calendar-utils.ts`). A stamped line matches only its stamp's person, never someone who brings only the address.

**The guest list shows the person a stamp names, never the holder of the address.** A stamped guest is shown through `usePerson`, so one whose account was deleted reads "Anna Jansen (deleted)" and keeps a Remove button. **Copy emails** leaves such a guest out, since the old address may be someone else's now. A line with no stamp is shown by the viewer's card for it, else by its own name or its address (`AttendeeItem`). Edit event matches a guest in the edited list with the stored one by `ref`, else by address, so a save sends every stored guest back with the stamp the server holds; a member picked for the address of a listed guest whose stamp names someone else replaces that guest, since the other stamp can only be a former member's (`useGuestInput`).

## The organizer's writes fan out, and only the organizer's

After the organizer's own web write commits, `guestMessages` (`guest-messages.ts`) decides from the series before and after it who hears a REQUEST and who a CANCEL, as sabre/vobject's iTIP broker does, and `tellGuests` (`invite-propagation.ts`) delivers each by the rules of [§ An invitation reaches a member](#an-invitation-reaches-a-member-as-a-copy-and-a-mailbox-as-mail). The writes read the series before inside the write lock and send after the commit. An inbound REQUEST or REPLY, an RSVP, an import and a CalDAV PUT never call it: inside `writeResource` every recorded answer would mail all guests. Only the organizer fans out, because a guest's own SEQUENCE bump would outrank the organizer's next update.

- A guest of the series hears the whole series when it changed for them, and nothing more about its dates. Every other guest hears each date that changed for them, so a guest invited to one date hears a split, a rename or a cancellation that reaches it.
- Dates pair by their original instant, so after a series moved to another time its dates are new dates, not moved ones, and a guest hears the CANCEL before the REQUEST.
- What a guest compares is what they see: title, description, location, URL, times, rule, status, guests and whether it is private. A repeating event's zone counts, its revision and `ORGANIZER` don't, and addresses are cleaned only where the stored lines differ. A date recolored or re-alarmed is no message.
- A deleted or cancelled series sends one CANCEL to every guest it held, a guest of one date included, and a cancelled series' later delete sends nothing more.
- A line whose stamp changed, such as a former member's swapped for the new holder of the address, is a new guest though the mailed file is the same, and gets a new invitation. The former member's stamp needs no cancel, since it reaches nobody (`calendar-former-member.test.ts`).

The calendar's Home already holds the event, so on a person's calendar only its owner is left out, by stamp, or by address on a line with none, and on a team's calendar the organizer. A member who saves with a write share and is also a guest gets the change in their own copy, without a notice mail about what they just did.

The organizer and every guest are looked up in one read of the users database, and the members get their copies one at a time, because opening a Home blocks the event loop: in parallel, a 50-guest invitation took no less time and held the API for up to 270 ms at once, where one at a time holds it for about 40 ms. Beside a member's copy, the notice mail, when the settings send one, goes to the address they hold today, even if that push failed ([SCALABILITY.md](SCALABILITY.md#a-relay-message-in-flight-is-lost-on-a-crash)). Every message names the address the organizer's stamp holds today, and an organizer whose account is gone keeps the address the file stores (`withTodaysAddress`). No invitation waits for an account: a new account gets nothing addressed to its address before it existed.

**A mail that does not leave is told in the bell.** A relay that is down or refuses the guest means no mail server exists that could send the organizer a bounce, so without a notice the event would look sent. A mail did not leave when `sendMail` says false, when the mail could not be composed, or when the team that organizes has lost its mailbox and so its address. Each guest gets a mail of their own, so a false is exactly that guest. The mail beside a member's copy doesn't count, since the member has the event. One save gives one notice, a split included and a move to another owner's calendar not (`noticeUnsent`), to the member who saved and the calendar's owner, once when they are the same; a team has no bell, so on a team's calendar only the member who saved hears. The title names the event and the body the guests, three and then a count, since the bell cuts a title off after two short lines.

A guest's own answer to an invitation that came by mail gives the same notice when its mail does not leave, "Answer not sent" with the organizer's name, to the guest alone. It leaves through the same queue (`mailInTurn`), because a REPLY carries no revision and the organizer keeps the answer that arrives last. An answer that came from deleting the invitation, or one date of it, is about something that is gone, so its row has no tag and no click. An answer to a Home on this server needs no mail and gives none.

**An owner's invitation mails and answers leave one at a time**, through a queue on their `Calendar` (`mailQueue`), and each is composed when its turn comes. A guest can get two mails from one save, such as the cancellation of an old date and the invitation to the new one, and two at once arrive in either order, which can leave them without the meeting. One at a time also stays under a relay's limit on connections: Postfix takes 50 from one client by default, so 200 guests at once would lose 150 mails, and Microsoft 365 takes three. The queue is one owner's, so neither a long guest list nor a relay that hangs holds up anyone else's invitations. `tellGuests` takes all changes of a save at once, both halves of a split included, and queues their mails before it opens the first member's Home. So no Home waits for a mail, and the next save's mails come after them, for as long as the owner's Home stays open. nodemailer gets 30 s to connect, not its two minutes, for a server whose firewall drops packets (`createTransport`).

Accepted: a long guest list takes its time, about a minute for 60 guests at a second per mail, and with a relay whose firewall drops packets 30 s per guest, and ten minutes with one that goes silent after its greeting. The owner's own answers wait behind it. The notice comes after the last one. A relay that refuses the connection fails at once. Reopen if people send to hundreds of guests.

Accepted: a mail the relay takes and that bounces later gives no notice. The bounce goes to the envelope sender, which is the organizer only where Eigen may send as them ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#one-rule-decides-who-a-mail-is-from)). Reopen if organizers miss bounces.

Accepted: nothing sends a lost mail again. A next save that changes something for the guest mails them what it changed, the whole event or the one date, and removing and adding them again sends a new invitation. A lost cancellation is never repeated, so the notice is the only sign of it. Reopen if a relay that is down for a short while costs people guests.

Accepted: a crash, or a stop past the shutdown's 10 s, loses the mails still waiting and their notice. Storing them needs a durable queue ([SCALABILITY.md](SCALABILITY.md#a-relay-message-in-flight-is-lost-on-a-crash)). Reopen when that queue is built.

Accepted: an event moved to another owner's calendar is two writes in two Homes, so it can give two notices, a cancellation and an invitation. Reopen if people find it odd.

When an invitation is deleted or moved to another owner, it is a decline by the calendar's owner, whoever deletes it, as a collaborator with a write share may, sent where the copy's link says for exactly what went: one date, or the series. It goes only if a line there is the owner's.

Accepted: a member who takes themselves off a team's event, or deletes one they are a guest of, gets the bell's "canceled an invitation" like every other guest, since a removal doesn't say who made it. Reopen if members find it odd.

Accepted: two messages to one guest can land out of order. Each write fans out on its own, and a message to a closed Home waits in the relay's queue while one to a loaded Home goes straight in, so an invitation removal can land before an earlier invitation and the guest keeps a copy until they delete it. It takes an invite and its removal within the few seconds a closed Home waits to open.

Accepted: a guest's answers are applied in the order they arrive, because a REPLY carries no revision of its own. So an accept that arrives after the decline that replaced it, such as a delayed mail, marks the guest as coming again until they answer once more. Ordering them needs a stored stamp per guest. Reopen if an organizer reports a wrong answer.

## One ORGANIZER line, written once

The calendar's owner organizes its events, and an editor with a write share acts as the owner. A guest answers the `ORGANIZER`, and only that Home holds the event, so every message names the one organizer the file stores (`organizerOf`), and its mail goes out from that address. Each organizer's write ends in one pass over every VEVENT of the file (`keepOrganizers`, `ical-component.ts`), so a VEVENT names an `ORGANIZER` exactly while it has guests, since RFC 5546 clients expect one on a group-scheduled event and RFC 5545 gives an event on one person's calendar none. A VEVENT that gains guests takes a copy of the line the file holds, else the saver's, so the line is written once and no later save rewrites it. A file that names none, such as one a client stored with guests and no line, is organized by the calendar's owner, and its next save writes the line, which mails nobody.

An email reminder Eigen writes mails the `ORGANIZER` its VEVENT names at that moment, so one on a VEVENT without guests, or on a new event or date whose line the pass adds after, is stored as a display alarm.

A guest the web form adds is named by a name typed as `Name <address>`, else by the user's contact for that address. An address nobody knows is stored with no `CN`, since its local part is no name the person chose. The guest list counts the organizer as a guest, as Google Calendar does, and an organizer listed only as organizer reads as accepted (`AttendeeList`).

Accepted: an outside guest's answer to an event a deactivated person organizes is refused like any other mail to them ([MAIL.md](MAIL.md#an-address-nobody-holds-is-refused-at-rcpt)), so the event keeps showing that guest as not answered. Reopen if meetings of people who left go on often.

## A team with a mailbox organizes its events

When a team has a mailbox, an event on its calendar names the team as organizer once it gets guests: the address of the mailbox, the team's name and `team_<id>` as the stamp. Whoever saves it, an outside guest is invited by the team, and their answer comes back to the team mailbox and updates the event. `Home.mailAddress` gives `organizerOf` that address, the one the mailbox's From line uses, so a team never organizes from an address that keeps no mail.

A team without a mailbox has no Home an answer could reach, so the member who first gives the event guests organizes it, whoever saves or deletes it later, and its mail goes out from that member.

Accepted: an outside guest's answer to such an event lands in that member's own mailbox, whose calendar doesn't hold the event, so the event never shows it. An event that had guests before the team got its mailbox keeps its member too, since the line is written once and rewriting it would show each guest a second organizer. Reopen if teams ask for their old events to move over.

A message names the address the mailbox has now, while the file keeps what it was written with. Turning the mailbox off leaves the team as the organizer of its events with no address to write from: members who are guests still get every change in their copies, and an outside guest gets no update and no cancellation, which the member who saves hears in the bell (`withTodaysAddress`). Admin warns of it before the save. An answer that arrives while the team's calendar is off stays a mail in the mailbox and is not applied later.

Accepted: every member who reads the team's mailbox sees the guests' answers there, with the title of a private event in the subject. The mailbox has one reader list, and hiding an answer from it would hide it from those who act on it. Reopen if teams keep private events with outside guests.

Accepted: after the team's address changes, a guest's calendar app may show the next update as a new event, since it comes from an organizer it doesn't know. An answer to the old address still arrives, because that address stays with the team as an alias. Reopen if teams change addresses often.

Accepted: a team organizes as its main address only, so an invitation a mail app sends itself from an alias is plain mail to Eigen, and a guest's answer to that alias updates nothing. Reopen if teams invite from mail apps.

## Every date keeps its own guest list

A guest holds one linked series, and an override on it inherits the series' link. So every message about one date names the series' event id plus the date's key, never the override's own row id, and the receiver attaches it as an exception of the guest's series.

Every override stores its whole guest list, on the organizer's side as on a guest's copy, because RFC 5546 clients read an override's `ATTENDEE` lines as its whole guest list. So every reader takes a date's own list: "This event" sends the date's list as shown, a guest's answer for one date writes the series' list with that answer onto the date, and a date whose list is emptied has no guests, who get a CANCEL for it. A date still follows the series, as in Google and Outlook: a guest the organizer adds to or drops from the series joins or leaves every date's list in the same write (`followMaster`, `ical-component.ts`), and a guest's answer for the whole series is their answer on every date (`updateAttendeeStatus`, `invitations.ts`). A series-wide edit of the title, description or location reaches each override that still carried the old value, on the organizer's side and the guests'. What the same write settles on a date itself does not follow: a guest list or field the date's own edit states, or a date the write replaces, cancels or drops.

Every message about a series carries every override and every cancelled date, or a copy would show a moved date at its old slot. `invitationRequest` builds it per Eigen guest, so an override whose list leaves that guest out travels to them as cancelled. Mailed guests share one file, so such an override still reaches a mailed guest live, a private date's text included. That is accepted: it takes an outside guest taken off one date of a series they stay on, and only another app can make one date private.

## A guest answers and deletes at a scope

`PUT …/events/:id/rsvp` takes `status`, `scope` and `recurrenceDate`. `this` with a date writes the answer on that date and tells the organizer for that date, and any other scope is the guest's answer on the whole copy. A copy without a rule has one date, so `this` on it is `all`. The web app offers "This event" and "All events in series" for an answer.

A guest removes dates with `DELETE` at a scope, as the organizer does, and the organizer hears a decline for exactly what went: `this` is an exclusion and a decline for that date, `this-and-following` cuts the copy's rule and declines the series, and `all` deletes the copy as a decline. An answer the organizer's Home records is announced as an event update, so the organizer's open tabs show it.

A guest's cut records the first date it removed as `X-EIGEN-GUEST-CUT` on the copy's master (`cutGuestCopy`), so the organizer's next update can't bring those dates back. The line is what marks the cut as the guest's: an `UNTIL` on the copy may be the organizer's own, and an organizer who lengthens a series reaches every guest who never cut it. `constrainRRule` (`recurrence.ts`) holds an update to the cut by comparing days, never by walking the rule, which inside the write lock could take seconds: an organizer's `UNTIL` before the cut stands, and any other end is cut there by `truncateRRule`. A `COUNT` that ends before the cut is not walked to its last date, so the guest may see dates up to their cut that the organizer's series doesn't have, which is accepted.

A copy that is one date of a series the guest doesn't hold answers for that date: its RSVP names the organizer's `RECURRENCE-ID`, so it lands on the organizer's override that holds that date's guests.

## Every inbound REQUEST takes one locked decision

A REQUEST relayed from another Home ([SCALABILITY.md](SCALABILITY.md)) and one mailed over iMIP both go through `receiveRequest`, which takes one UID's events: a master and its exceptions, or one date alone. They take one decision, `decideInboundRequest`, inside one hold of the write lock, so the copy is written at most once and the guest told once. The decision looks the UID up Home-wide, so two concurrent deliveries can't file two masters for one UID.

The two transports differ only in what they hand it. A mail carries a file, and its link is the verified sender's address with the UID as the event. The relay message `calendar:request` carries the parsed events and the link its envelope vouches for, the organizer's Home and event, with no reminder and no stamp but each guest's and the organizer's `ref`. A guest who deleted their copy gets it back with the organizer's next update, faded as declined, since a delete leaves nothing behind but the declined answer the organizer holds.

1. **Update.** A stored copy takes the message only when the message names the link the copy holds, never just its address, so a co-attendee can't hijack it. Each event patches the stored file in place, and only a date the copy lacks is added whole, so the guest's reminders, color, Free, row ids, cut and answers survive. A REQUEST for one date attaches as an override. The decision turns each date key into at most one edit, the newest event winning where a message names a key twice, and `applyEdits` applies them in one pass.
2. **Adopt.** A stored master nobody linked is claimed by the organizer it names (`storedOrganizer`), `X-EIGEN-IMPORTED-ORGANIZER` over the `ORGANIZER` line. A line with a stamp is claimed only by that person as the relay envelope vouches for them, never by a stamp the message body carries, and a line with no stamp by the verified sender's address. So the next holder of a deleted member's address claims nothing (`calendar-imported-organizer.test.ts`). It takes the message's fields only where the message is newer, by the [ordering rule](#revisions-are-ordered-and-a-redelivery-is-applied-as-one).
3. **Create** in the default calendar, built whole in one write, only when the body's `ORGANIZER` is the sender. A REQUEST for one date of a series this Home doesn't hold files as a standalone event that keeps its `RECURRENCE-ID`, and a REQUEST for another date of that series joins the same copy: one VEVENT per date and no master, the shape RFC 6638 gives an attendee of some instances only.

A relayed message naming this Home as its own organizer is dropped, because adopting it would make an event a linked copy of itself.

**A copy of single dates gives way to the series.** When the organizer later invites the guest to the whole series, the series is written over the copy's file in one write, and each date the series lists as an exception keeps its row id and the guest's answer. A CANCEL for a date removes that date's VEVENT, since there is no series to exclude it from, and the last date takes the copy with it. Only an exception of a held series becomes an `EXDATE`.

## A revision rises by one rule

`touch` owns the revision fields, and `revisionAfter` (`ical-component.ts`) is their rule. `LAST-MODIFIED` is always now. An organizer's scheduling change to any item of a resource, its times, length, all-day, status, guests, or a master's rule, sets that item's `SEQUENCE` to the highest number the file holds plus one, a cancelled date's stamp included (RFC 5546 § 2.1.4). A title, a color or the same instants in another zone is none of it, and a new override is compared with what its guests held there, so a date recolored or retitled keeps its number. One write raises every item it reschedules to that one number. The file's highest number is the bar because guests hold a date differently: a mailed client holds an unmoved date at the series' number and drops a message below it, while Eigen's own receiver holds no revision for an unmoved date. A deleted series leaves no file to raise in, so `writeSeries` takes its CANCEL's number before the purge.

Who acts is stated in each write's `WriteContext`: the Home's user organizes a series when its organizer's stamp is theirs or it names none. A receiver never raises, because a number of its own would outrank the organizer's next update: it takes the `SEQUENCE` and `DTSTAMP` a message states, and a date it adds on its own, such as a guest's answer for one date, takes the revision the copy holds for that date, else the series'. A guest's answer that the organizer's Home records raises nothing either.

## Revisions are ordered, and a redelivery is applied as one

`isNewerRevision` (RFC 5546 § 2.1.5) compares SEQUENCE first, then `DTSTAMP`, against what the resource holds for that date before the message touches it (`storedRevisions`); a cancelled one reads the stamp beside its `EXDATE`. A lower SEQUENCE always loses. At equal SEQUENCE an equal or newer stamp is applied, and so is a message when either side has no stamp. `DTSTAMP` has one-second resolution, so such a message is a redelivery, and a redelivery patches to nothing: no ctag moves and the user is told nothing twice. A CANCEL for a date the copy already holds as cancelled counts only when it is strictly newer (`cancelInvitationOccurrences`). The master is patched first, so a series rename reaches an override that carried the old title, unless the message states that date's own title. A stamp more than 24 hours ahead of the receiver's clock is clamped to now, or it would outrank every genuine update at the same SEQUENCE.

**A guest's answer on their own copy is theirs.** An answer the guest gave stands whatever a message says, because the organizer's list can lag behind a reply it hasn't read yet. Only a rescheduling asks again: a needs-action at a higher SEQUENCE than the copy holds for that date resets the answer. A copy with no answer from the guest takes the message's, so an answer the guest gave from another client lands once the organizer passes it on. On a copy the guest cut, a pending answer does not take the organizer's decline, which is the cut's own echo. A date removed from the copy holds no list, so a date that comes back takes the message's answer. `keepOwnAnswer` is that one rule on every path.

A message whose result is over `EVENT_MAX_BYTES` ([§ Every write takes one lock and one function](#every-write-takes-one-lock-and-one-function)) or the storage budget is logged and dropped, because the mail it rode in on has landed and nobody is waiting for a 413 or a 507. A refused master files nothing, its dates included, and nor does an answer to a series the organizer deleted while it travelled.

## A move within one Home re-homes the rows

A move is one call, `PUT …/events/:id/move`, for the whole series, with `targetCalendarId`, `targetOwnerId` (by default the URL's owner) and the fields the user changed, which apply as `all` applies them from the date in `occurrence`, so guests get one message and no separate update. The route checks write access on the source calendar and, for a target in the same Home, on the target (`checkCalendarAccess`); a target in another owner's Home is that Home's to check. A lone date can't be moved.

Within one Home, `moveEvent` writes the fields, then re-homes the resource in one transaction, so the rows keep their ids, the invitation link stays, and no window shows the event in both calendars. A plain move tells nobody, a UID the target calendar holds is a 409, and a uri it holds becomes a fresh name.

## A move to another owner is a copy, then a delete

To another owner there is no transaction over the two Homes, and no lock is held across both, since two opposite moves would wait on each other. So the move is three steps, and the second decides it:

1. Under the source's lock, `moveToOwner` (`events.ts`) judges the etag the client loaded, applies the fields, and copies the file under new ids without its `ORGANIZER` and invitation link (`copyResource`), so the Home that takes it organizes it. Someone else's invitation goes without its guests too, so the mover never invites them again.
2. `askHome` hands the copy to the target Home (`'calendar:moved-in'`), which stores it as a create does and invites its guests (`storeMoved`). A refusal leaves the source alone and tells nobody: a 413, a 507 from the target's storage budget, or a 404 for a calendar of the mover's own that is gone.
3. Under the source's lock again, the source deletes every series of the file, each date of a copy of single dates included, and tells its guests: a CANCEL, and an invitation's organizer sees the calendar's owner decline each date it held.

Once the target has stored the copy the move has happened, so step 3 checks no etag: a write that reached the source while the target stored the copy goes with the source. Refusing there would leave both events with their guests invited to both, and the retry would store a third.

**The target Home judges the mover.** The route opens only the Home its URL names, so the mover travels in the question with their teams, and `storeMoved` checks them under the target's lock (`mayWrite`): the Home's owner, or a write share that names them, on a team's calendar only as a member. Every refusal is the one 403, "No write access to the target calendar", whether the calendar is shared to read, is someone else's, doesn't exist, or its owner has no calendar or no home, so it tells nothing of a calendar the mover may not see. `moveToOwner` asks no owner without a home folder, and no id that is not a user's or a team's ([§ Asking about another owner's calendar never opens a home it would create](#asking-about-another-owners-calendar-never-opens-a-home-it-would-create)).

The copy's UID is derived from the source file's id and the etag it was read at, so it names one move of one version. A target calendar that already holds a copy under that UID takes it as stored and tells nobody. So a move that stored its copy and then failed, by a crash or a timeout, finishes on a retry with one copy and one invitation, and the same move sent twice at once stores one copy, while the second call finds the source gone and answers 412.

Accepted: a write that lands on the source in the moment the target stores the copy, such as a guest's answer or a phone's save, is deleted with the source and is not in the copy. The moment is milliseconds, or up to four seconds when the target Home has to open, and carrying the write over would take a second message and an update of a copy others may have changed already. Reopen if users report an edit lost around a move.

Accepted: a source that was deleted or moved to another calendar in that same moment is left as it is, the copy stays, and the move answers 412, so two moves of one event at once to two calendars leave it in both. Reopen if users report doubled events after a move.

Accepted: a move that failed after its copy was stored, followed by a change to the source and then a retry, stores a second copy, since a new version copies under a new UID. Taking the first copy would silently drop the change. Both copies show in the target calendar, and deleting one cancels it for its guests. Reopen if users report doubled events after a move.

## iMIP mail carries the projected event, never the stored bytes

`imip.ts` composes REQUEST (with an "updated" banner for an update), CANCEL and REPLY. `serializeEventForImip` builds a fresh VCALENDAR from the rows, so no Eigen stamp can leak, and strips them anyway. So no color travels, by mail or over the relay: a color is the organizer's own display choice. A series travels whole: one VCALENDAR with the master, an `EXDATE` per cancelled date and an override per edited one (RFC 5546). A message about one date carries that date alone. Nothing in the file differs per guest, so a save builds it once and every mailed guest gets those bytes.

**A mail carries its calendar once.** `buildMailOptions` (`apps/api/src/lib/mailer/mailer.ts`) puts it as the `text/calendar; method=…` part, last in the `multipart/alternative` beside the text and the HTML, and attaches no `.ics` file. Apple Mail shows every calendar part as an invitation of its own, so a second copy as a file reads as two invitations, and RFC 6047 needs nothing more. nodemailer encodes that part as base64 in lines of 76 characters: Postfix folds a line past 998 characters after OpenDKIM signed the mail, which breaks the signature the receiver's sender check needs ([§ Inbound iMIP](#inbound-imip-acts-only-on-a-sender-our-own-mta-verified)).

**No `VALARM` ever travels.** The organizer's reminders are their own, and an email reminder would make every guest's client mail the organizer at the trigger. A REQUEST asks each guest to reply (`RSVP=TRUE`) and lists the organizer as an accepted attendee. A CANCEL carries `STATUS:CANCELLED` and lists as its attendees exactly the guests it goes to (RFC 5546 § 3.2.5). A CANCEL for a moved date carries the slot the guests last saw, while its `RECURRENCE-ID` names the original. A CANCEL is a revision of its own, with the time of the cancellation as its `DTSTAMP`, so no CANCEL repeats the last REQUEST's revision.

## Inbound iMIP acts only on a sender our own MTA verified

`Mail.mailboxDeliver` (`lib/mail/mail-domain.ts`) scans a delivered message for a `text/calendar` part after the INBOX append ([MAIL.md](MAIL.md)), so calendar mail comes in only on a server that hosts mail. It waits for the calendar, so a client reacting to the new-mail event already finds the change, and a failure is only logged. Mail the spam filter files in Junk is not scanned; a move from Junk to the INBOX runs the same scan and sender check, but only for mail delivery held there ([MAIL.md § Not spam lets through the invitation delivery held back](MAIL.md#not-spam-lets-through-the-invitation-delivery-held-back)).

Every change binds to the `From:` address, so the delivery computes a verdict with `verifyImipSender` (`lib/mail/imip-auth.ts`): the topmost `Authentication-Results` header must carry our own authserv-id and a `dkim=pass` for a domain aligned with the `From:` domain. Postfix strips every `Authentication-Results` a sender wrote in its cleanup, before any milter runs (`docker/postfix/header_checks`), so the only one on delivered mail is OpenDKIM's, whether OpenDKIM runs or not. With OpenDKIM down, Postfix delivers anyway (`milter_default_action = accept`) with no such header, and the check fails closed. The strip can't be left to OpenDKIM's own `RemoveARFrom`, which keeps a forged header its parser refuses and adds none of its own to unsigned mail, so that forgery would be the only one left. On mail fetched from another provider such as Gmail, that provider's header is on top. The API reads a header's name and the authserv-id as strict ASCII, as Postfix and OpenDKIM do, so a no-break space or a Kelvin sign can't make a header they keep read as ours.

Accepted: the parser skips a line that is not a header and reads on to the blank line, where Postfix ends the headers at that line, so the two agree only with Postfix in front. Reopen if mail can reach delivery through another MTA.

Anything else fails closed and the invite stays a plain attachment. An operator whose MTA writes no such header has automatic iMIP off. A calendar part past `IMIP_MAX_BYTES` (1 MiB) is skipped, since a scheduling message is far smaller than a saved event may be. A message is acted on for one event only, its first UID, since that is the one its card in Mail shows. Of the message's VEVENTs the first `IMIP_MAX_EVENTS` (50) are read, one per changed date of that event, since more is a mailed export, and of those the first `IMIP_MAX_EXCLUSIONS` (1,000) `EXDATE` values, since each becomes a row and a stamped line; a deleted date past them shows again. A REPLY's first `IMIP_MAX_REPLY_DATES` (5) answers for one date count only, because each date is checked against the rule.

Accepted: mail from a domain that doesn't sign as itself changes no calendar. A Microsoft 365 tenant without its own DKIM key signs as `<tenant>.onmicrosoft.com`, so an Outlook answer from such a domain stays a mail; SPF is no substitute, since a shared provider's SPF record passes every customer of that provider. Exchange answers from the mailbox's primary address, so a guest invited at an alias answers for nobody. Reopen with the ROADMAP row on applying an answer by hand.

Accepted: between two Eigen servers, an invitation that goes out as "Alice via Acme", because the sending server hosts no mail, loses its effect, since the receiving server trusts only the `From:` address. DKIM vouches for the server, not the person, so there is no safe cheap fix. Reopen if servers without hosted mail invite each other in practice.

The sender check compares domains, and what follows compares whole addresses, both cleaned ([§ A line keeps its spelling](#a-line-keeps-its-spelling-and-people-compare-by-mailbox)). A REQUEST or CANCEL from the recipient's own address is dropped: it is their own mail coming back through a forward or a list, and acting on it would turn their own event into somebody else's copy.

The order a file lists an event's pieces in doesn't matter. A REQUEST takes the [locked decision](#every-inbound-request-takes-one-locked-decision) with the sender's address as the organizer's link. A CANCEL finds the copy by the same link and removes it, or every date it names in one write with a notice for each (`cancelInvitationOccurrences`), under the [ordering rule](#revisions-are-ordered-and-a-redelivery-is-applied-as-one), so a late CANCEL leaves a newer meeting alone (`calendar-mailed-copy.test.ts`). A copy of single dates has no master and is removed whatever the CANCEL's revision. A REPLY moves PARTSTAT on the organizer's master or on that date's override, the master first, because the series' answer is the sender's answer on every date, and only the first such answer in a mail counts. It finds its attendee as the sender's address names them today (`referenceForAddress`), so the next holder of a deleted guest's address answers for nobody. It stores the answer only for an invited attendee, never brings back a date the organizer deleted, and drops a date the rule doesn't yield, an `RDATE`'s included.

## A mailed invitation acts only for a Home it lists

A mail reaches people its calendar file doesn't list: a forward, a mailing list or a group address. So a REQUEST files a copy only when one of its VEVENTs lists the Home's user as an attendee, and a CANCEL is skipped when it lists attendees and none of them is the Home's user. A copy for someone the file doesn't list is an event nobody can answer, and a CANCEL that removes one address must not delete the copy of a guest who got it through a group. A CANCEL that lists nobody still acts, as RFC 5546 allows. A team's Home has no address of its own for this rule, so an invitation to the team's address files nothing on the team's calendar: one answer can't speak for many people. `isForRecipient` (`imip.ts`) decides it for the delivery and for the Mail card, and `imip-attendee-rule.test.ts` pins it.

Accepted: copies filed before this rule from an invitation that doesn't list the Home stop updating and are never cancelled. Updating them would put the check in two places for a rare case. Reopen if users report stale events.

Accepted: a CANCEL for the whole event that lists some guests but not this one leaves their copy, since Google and Eigen list the attendee a CANCEL removes. Reopen if a calendar sender is found that lists some.

## The mail app draws an invite from the server's summary

`Mail.messageGet` summarizes each calendar part through the same parser, without its deleted dates, into `Attachment.calendarInvite`, and `calendar-invite-widget.tsx` (`apps/mail/`) draws it inline. A calendar part that no `Content-Disposition` marks as an attachment is the invitation sent as the body. Gmail repeats it as an `invite.ics` file, and only then does the parser flag the body part `invitationBody`, so it gets no chip of its own and the file keeps the one chip; the flagged part stays in the part list, so every later part keeps its index. A `null` summary is an unparseable file or a part past `IMIP_MAX_BYTES`, and draws as an error card. The summary's `forRecipient` is the delivery's own answer for the reader, so the card offers View in Calendar only for an invitation that lists the reader. `senderUnverified` is set when delivery refused the sender and the calendar holds no event with that UID: the card then says why it wasn't added, where View in Calendar would open on nothing.

## Import replays each series through putResource, as a device sync does

`Calendar.importEvents` (`transfer.ts`) takes a whole `.ics`, which must be UTF-8 (RFC 5545 §3.1). The event cap counts every VEVENT, not every master, because one master can hold 37,000 overrides inside `ICS_MAX_BYTES`, and it is counted on the text before ical.js builds a tree. A file may spread one UID over several VCALENDAR objects, so VEVENTs are grouped by UID first, and a TZID names the VTIMEZONE of the object its VEVENT came in.

Each series is written as its own resource through `putResource`, the path a CalDAV PUT takes ([CALDAV.md](CALDAV.md#a-put-is-judged-inside-the-write-lock)), under a fresh `<uuid>.ics`. A UID any calendar of the Home already holds counts as `skipped`, because an inbound REQUEST and a REPLY find their event by UID across the whole Home and bind to the first master they meet. A device's CalDAV PUT is checked against its own calendar alone, since RFC 4791 lets each calendar hold the same UID. The skip also makes a failed import retryable. A written-bytes cap stops the run with a 413, because a VTIMEZONE the file defines once is copied into every series that names it. The series are written 25 at a time with a turn of the event loop between, so a 10,000-event file holds the API for about 40 ms at a time.

**An import takes the scheduling out.** Every guest `ATTENDEE` is dropped, and the `ORGANIZER` becomes an inert `X-EIGEN-IMPORTED-ORGANIZER`. Otherwise the first edit would mail addresses the file's author chose, and a forged iMIP REPLY could match the event by UID. The imported organizer can still claim the event by sending a real invitation ([Adopt](#every-inbound-request-takes-one-locked-decision)); the import looks its address up once, so only that member claims it.

## An import needs a target calendar

The file routes reach only the caller's own home and team homes: `resolveTransferCalendar` refuses every other owner, so a calendar another user shared is no target ([ROADMAP-POST-1.md](ROADMAP-POST-1.md)). An export takes `read` and an import `write`, and `free-busy` is no read for them. What a `read` export leaves out is in [§ One rule decides what each permission sees](#one-rule-decides-what-each-permission-sees). The "Import to Calendar" file action opens `ImportToCalendarPicker` (`packages/ui/src/components/calendar/`), and `useImportToCalendar` deletes a new calendar again when it took no events.

## Export splices the stored lines

`exportEvents` lifts the `VTIMEZONE` and `VEVENT` blocks out of each stored resource as text (`spliceBlocks`, `blocks.ts`) and drops every line with an Eigen name. It parses and re-serializes only a line that carries an Eigen parameter, and a file whose zone clashes, because ical.js rewrites parameter quoting and order, and bytes Eigen only stored are not Eigen's to rewrite. The result is one VCALENDAR, because many readers take only the first object of a stream, so one export holds one definition per TZID. A name only the file explains, such as Outlook's `Customized Time Zone`, can mean another offset in another file, so `withOwnZoneNames` gives a file whose definition differs its own zone names, or a re-import would move the time. Nothing bounds the size of a whole-calendar export ([KNOWN-ISSUES.md](KNOWN-ISSUES.md#parked-for-now)).

## What we could add next

- A calendar could subscribe to an outside feed by URL, read-only and refreshed on access ([proposal](proposals/PROPOSAL_CALENDAR_IMPORT.md)).
- Guests of an event made on a phone could get their invitation, once a CalDAV PUT fans out too.
- Drag could work on a touch screen, and move an event between the all-day lane and the hours.
- Weeks could start on the user's own day, and working hours could show in free/busy.

The detail, sizes and rulings are in [ROADMAP.md § Calendar pack](ROADMAP.md#calendar-pack).

## See also

- [CALDAV.md](CALDAV.md): the CalDAV protocol and client setup
- [QUOTA.md](QUOTA.md), [DATABASE.md](DATABASE.md), [STORAGE.md](STORAGE.md), [ACL.md](ACL.md)
- [CONTACTS.md](CONTACTS.md): the contacts store on the same blob-store shape
- [MAIL.md](MAIL.md): the delivery route that feeds inbound iMIP
- [SCALABILITY.md](SCALABILITY.md): the home relay
- [PREVIEWS.md](PREVIEWS.md): the `.ics` quick look
- [EXPORT.md](EXPORT.md): why this export is not a document export
