# Notification Center

> **TLDR:** A notification tells a user that something happened that involves them: someone shared a file, mentioned them or invited them, mail arrived, a backup failed. It is a row in the recipient's own database, listed in the topbar bell and shown as a toast when it arrives. The service is `NotificationCenter` (`apps/api/src/lib/notification-center/`), and what each row says and where it links is [ACTIVITY-ROWS.md](ACTIVITY-ROWS.md).

A producer is the code that notices the event, such as the share propagation or a chat room posting a message. It writes the row into the recipient's Home, the data folder of one user, guest or team ([STORAGE.md](STORAGE.md)), by calling `home.notify({...})`, usually through `pushToHomes`, the call that crosses from one Home to another ([SCALABILITY.md](SCALABILITY.md)). The write broadcasts `notification:created` on the recipient's event stream, and that event raises the toast and refreshes the bell.

Each row carries a tag, a string the producer builds from the ids of what the row is about, such as `share:{ownerId}:{mountId}:{pathId}`. The row upserts on its tag, so a repeat refreshes one row instead of adding a second. No URL is stored: the client builds the link from the tag. A producer can also ask to coalesce, which skips the toast for a quick repeat but still writes the row.

Three things surprise people: the tag is both the row's identity and the source of its link ([A notification's tag is its identity](#a-notifications-tag-is-its-identity)), `coalesce` suppresses the toast but never the row ([A coalesced persist skips the toast, not the row or the bell](#a-coalesced-persist-skips-the-toast-not-the-row-or-the-bell)), and a team home has no notification center, so a sender that means a team notifies its members instead ([Every user and guest home has its own notification database](#every-user-and-guest-home-has-its-own-notification-database)).

## Every user and guest home has its own notification database

`UserHome` and `GuestHome` create a `NotificationCenter` over `eigen.notifications/notifications.db` in the home folder. A `TeamHome` has none, because no one signs in to Eigen as a team, and so new mail in a team mailbox rings no bell. Also the relay knows no team rule. So a producer resolves its recipients to users first, or means only the users among them, as `noticeUnsent` does with the owner of a calendar. Only an access request on a team-owned path means a team: `propagateAccessRequest` asks `TeamHome.membersToNotify` for the members, skipping the requester by reference, and pushes the notification to each member's own home. The team's `notifyMembers` setting (missing means on) turns that off, and then nobody is told. On a team home `home.notifications` answers 404, so code that may run there calls `home.notify`, which drops the notice where there is no notification center, as it does for a notification pushed to a team id. Every new user joins the default team ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#every-new-user-joins-the-default-team)), so an access request on its paths reaches nearly everyone. The routes (`apps/api/src/routes/notification.ts`) are self-only.

## A notification about a path puts it in Recent

`Home.notify` writes the row, then reads the path the tag names with `parseNotificationPath` and moves it to the top of the recipient's Recent files (`Drive.touchRecent`, [STORAGE.md § A notification about a path adds it too](STORAGE.md#a-notification-about-a-path-adds-it-too)). A comment, mention or assignment names its container, a chat message the chat, and a burst of file events the folder. Mail, calendar, admin alerts and unshares name no path. The Recent row is separate from the bell row, so dismissing the notification leaves the path in Recent. A failed Recent write is logged with a `recent:` prefix and never fails the notification, because some producers, such as an assignment, await the delivery.

## Notifications and domain events are separate broadcasts

A cross-user event does two things. `persist()` writes the row and broadcasts `notification:created`, which `handleNotificationSSEvent()` turns into the toast and a refreshed bell. The producer's own `home.broadcast(domainEvent)` invalidates the domain's query caches. Toasts come only from the notification handler, and domain SSE handlers never toast, so one event never shows twice. Read, read-all, dismiss and a coalesced repeat broadcast `notification:changed`, which refetches the bell without a toast. The bell refetches once per burst of either event (`invalidateNotificationsSoon`), because opening a chat reads each of its unread rows with its own request and each read sends an event, so 30 rows would otherwise refetch the list and the badge 30 times. The toasts don't fold: each `notification:created` raises its own, except for the open thread ([The open chat or comment thread raises no toast](#the-open-chat-or-comment-thread-raises-no-toast)). This tab's own read, read-all or dismiss shows in the list and the badge before it is sent (`patchNotifications`), and the bell refetches once it is answered, so a refused change comes back from the server.

## A notification's tag is its identity

The `tag` column is `UNIQUE`, and `persist()` is an `INSERT ... ON CONFLICT(tag) DO UPDATE`. A repeat with the same tag refreshes the existing row: new title, body, actor and details, unread again, and `createdAt` set to now, so it moves to the top. Twenty mentions in one chat are one row, not twenty. A row without a tag never folds, because SQLite treats NULLs as distinct. Since a repeat turns a read row unread, a producer that sees the same fact again stays quiet: a calendar share PUT resends every grant, and `receiveShare` notifies only for a new or raised one, as a Drive share notifies only when the reader's `shared_paths` row is new, and a revoke only when it deletes one. A drive that can't open fails again each time its home opens, so `Drive.init` alerts once a day.

The tag also carries the ids the link is built from, so each producer's tag decides both what folds together and where the row leads.

| Type | Producer | Tag |
|---|---|---|
| `share` / `unshare` | `receiveSharedPathChange` (`lib/drive/shared-with-me.ts`) | `share:{ownerId}:{mountId}:{pathId}` / none |
| `calendar-share` / `calendar-unshare` | `lib/calendar/shares.ts` | `calendar-share:{calId}:{ownerUserId}` / none |
| `calendar-invite`, `-updated`, `-cancelled` | `lib/calendar/invitations.ts` | `calendar-invite:{eventId}:{startTime}`, shared by all three, so one occurrence is one row |
| `calendar-invite-unsent` | `noticeUnsent` and `answerOrganizer` (`lib/calendar/invite-propagation.ts`) | `calendar-unsent:{eventId}:{startTime}:{random}`, so each save and each answer has its own row: a guest one save removed is in no later save, and a shared row would drop their name. None for an answer that came from deleting the event or one date of it, since that is gone |
| `mail` | `Mail` (`lib/mail/mail-domain.ts`) | `mail:new`, a constant, so all incoming mail folds into one row |
| `mention-chat`, `mention-comment`, `chat-message`, `comment-reply` | `ChatRoom.postMessage` | built in `core/notification/tags.ts` ([the tags name the thread](#chat-and-comment-tags-name-the-thread)) |
| `assigned` | `propagateAssignment` (`lib/drive/assignment-propagation.ts`), from `Drive.assignComment` | built in `core/notification/tags.ts` |
| `access-request` | `propagateAccessRequest` (`lib/drive/access-request-propagation.ts`) | `access-request:{ownerId}:{mountId}:{pathId}:{requester}`, the requester's reference |
| `file-event` | `FileHistory.notifyWatchers` | `file-event:{ownerId}:{mountId}:{pathId}`; burst events tag the parent folder ([FILE-HISTORY.md](FILE-HISTORY.md#notifications-coalesce-per-file-and-bursts-per-folder)) |
| `admin-alert` | `alertUser` and `alertOwner` (`lib/user/alert-owner.ts`): backup verify to the admin who started it (`lib/backup/jobs.ts`), whole-server backup (`lib/backup/server-job.ts`, `upload-job.ts`, `server-archives.ts`), mail queue (`routes/internal.ts`) and a drive that can't open (`Drive.init`) to the owner | `backup-verify-{ownerId}`, `server-backup-{archive}`, `server-backup-warnings-{archive}` and `server-backup-upload-{archive}` (`interrupted` for the boot's alert), `mail-queue-backlog`, `drive-not-open:{ownerId}:{mountId}` |

Every tag in the table is built in `packages/lib/src/core/notification/tags.ts` (imported by the API as `@workspace/lib/notification/tags`), and every tag a reader reads back is parsed there, so no producer or reader spells one by hand.

An unshare carries no tag, because the reader has lost access and there is nothing to link to. For the same reason `isClickableNotification` leaves both unshare types out, so their rows are not links. An admin alert is a link only when its tag names a page in Admin, so that function reads the tag too.

A producer can also read its own row: `Mail` calls `markReadByTag(NEW_MAIL_TAG)` once the inbox holds no unread mail, so the bell stops announcing mail the user has already read.

## A coalesced persist skips the toast, not the row or the bell

With `coalesce: true`, `persist()` reads the row with the same tag first. If that row was refreshed less than 30 s ago, the upsert still runs and `notification:changed` goes out instead of `notification:created`, so a burst of events on one tag doesn't flood the screen with toasts. The bell still refetches, because the upsert marks the row unread again even when the user had read it. The window slides: a steady stream faster than 30 s raises no toast for its whole length. File events, incoming mail and admin alerts set it; everything else sends `notification:created` every time.

## The open chat or comment thread raises no toast

A message, reply or mention in the thread the user is looking at is already on screen, so `handleNotificationSSEvent` skips its toast and only refreshes the bell. The page's URL tells which thread is open, since a room is its own route and a comment thread is its document's `?chat=` ([COMMENTS.md](COMMENTS.md#the-open-thread-is-the-urls-chat)), so the handler compares it with the tag and no open state is kept beside it. A hidden tab still toasts, because nobody is looking at the thread. An assignment toasts too, because the thread shows no message for it. So does a watcher's `file-event`, whose tag names the file and not the thread.

Accepted: on a phone, `‹` in Chat shows the room list over a room that stays open in the URL, so a message in that room raises no toast, and auto-mark reads its row, so the list shows no dot either. Reopen together with auto-mark, which takes the same room for open.

## `details` is typed per notification type

`details` is a JSON column holding the row's secondary line and deep-link parameters, keyed by type in `NotificationDetailsMap` (`packages/lib/src/types/notification.ts`). The write input `NotificationPersistInput` is discriminated, so `details` type-checks only for a type that defines an entry. The column is nullable, so a row without it renders title and body only. The read shape keeps `type` a `string`, because a stored row can hold a retired type string and there is no honest value to coerce it to.

## Chat and comment tags name the thread

The five chat, comment and assignment tags are built and parsed in `tags.ts` too. A standalone chat is tagged with its own path. A comment thread is tagged with the container it comments on plus the thread's chat name, so the notification links to the document and still names the thread inside it. A mention adds the mentioned person's reference, so each person's mention is their own row.

Accepted: an access request from a member deleted before the update keeps their address at the end of its tag, because the update finds no one who holds it. If a new account later gets that address and the owner opens the old request and saves the share dialog, the new account gets the share. Only the owner's own Save shares, and the dialog shows the plain address, so the owner sees whom they share with; reopen if a request can share without that Save.

`chatThreadKey` is what a reader compares on. `useAutoMarkChatRead` (`packages/lib/src/core/chat/hooks/use-chat-unread.ts`) marks exactly the open thread's rows read, which is why a comment card passes the container's path id with its chat name rather than the thread's own id. In a hidden tab it waits, so a message that arrives there stays unread until the tab is visible again. Its writes run under the bell's mutation key, so auto-mark's reads are held like the bell's own: the refetch after an event waits until they land. `useUnreadChatIds` uses the tag's path id, so a comment's unread dot sits on the document. `useUnreadCommentChatNames` keeps the chat name for one document, so inside it the card itself carries a dot, in the comment sidebar and on a Stickies board. The dot follows the notifications, not a per-user read marker: a member who never posted in the thread, isn't the owner and wasn't mentioned or assigned gets no row, so no dot. An assignment has the comment shape, so it clears with the card's other rows when the card opens. Only the assignee ever gets that row, so whoever clears it is the assignee. The three hooks read the bell's list, which holds every unread row however old ([The bell counts always and lists on open](#the-bell-counts-always-and-lists-on-open)), so a chat buried under newer rows still shows its dot and still clears when opened.

Accepted: after more than a minute away, the badge can show its count for another quarter of a second when you come back to the tab. TanStack Query refetches a list that old as the tab shows, and nothing holds that read, so it can be answered before auto-mark's reads land. The next refetch corrects it.

## Your own actions and plain edits never notify

Every producer skips the actor, so your own share, message or edit never notifies you. A notice about what your save failed to do is not such a row, so `calendar-invite-unsent` goes to the member who saved, beside the calendar's owner, and an unsent answer to the guest whose answer it is, also when an editor deleted the event. Collaborator edits to a document notify nobody directly: that would be too noisy. They reach people only through a watch (`file-event`) and the activity panels.

## The actor is a reference, and a team or a mail has none

`actor` names who caused the row by one reference ([IDENTITY.md](IDENTITY.md#a-reference-says-who-is-meant-and-nothing-else)): a member's id or a guest's address, written through `referenceOfUser`, so the sharer, author, requester, assigner or the member whose Home sent an invitation. A team is never an actor: a share from a team, a team calendar's share and an invitation from a team calendar store none and keep the team's name in the title. A mail stores none either, because its sender is only the From line, which anyone can write. An invitation by mail from outside names its organizer by address, so it has none too. An `admin-alert` and a `calendar-invite-unsent` have none. The bell shows the actor's picture through the lookup by reference ([ACTIVITY-ROWS.md](ACTIVITY-ROWS.md#an-actor-is-shown-by-reference)).

## Titles are stored as display text

A producer composes the title and body when it persists, with Eigen extensions stripped (`stripEigenExtension`), and the bell shows them as stored. A name in them is the one of that moment, a member's included, so an old row keeps the name it was written with after a rename or a delete, and the update to 0.5.0 leaves the text of older rows as written. The phrasing rules, and the chat-derived bodies that are the exception, are in [ACTIVITY-ROWS.md](ACTIVITY-ROWS.md#a-row-is-an-action-a-primary-line-and-an-optional-secondary-line).

## The row stores ids, and the client builds the link

No URL is stored. `resolveNotificationLink` (`packages/lib/src/core/notification/resolve-link.ts`) parses the tag and, for Drive items, fetches the current `DrivePath` at click time, so the link follows the item's type to the right app and survives a move. The link rules per type are in [ACTIVITY-ROWS.md](ACTIVITY-ROWS.md#a-click-opens-in-the-same-tab).

## The bell counts always and lists on open

`NotificationBell` (`packages/ui/src/components/layout/app/notification-bell.tsx`) sits in the topbar. The unread count is always fetched, since it is the badge. The list is fetched while the popover is open, and by the unread dots of chats and comment cards and by auto-mark-read (`useUnreadChatIds`, `useUnreadCommentChatNames`, `useAutoMarkChatRead` in `packages/lib/src/core/chat/hooks/use-chat-unread.ts`). The list is every unread row plus the newest 50 of any state, newest first (`NotificationCenter.list()` without a `before` cursor). Paging past it isn't offered: a page that mixes all unread rows with the newest read ones has no cursor that neither skips nor repeats a row. A list that fails to load shows `LoadErrorState` in the popover, never "No notifications", while a failed refetch keeps the rows ([LAYOUT.md](LAYOUT.md#a-failed-load-has-one-look-in-every-app)).

## The toast carries just enough to link

`notification:created` carries the title and body for the toast plus the notification's `type` and `tag`, so the toast's View action resolves the same target the bell does ([SSE.md](SSE.md)). It carries no `details`, so View links only to tag-derivable targets: the card (`?card=`) and mail (`?mailId=`) deep links come from the fetched row in the bell. The bell's list is always fetched from the API, never built from events.

## See also

- [ACTIVITY-ROWS.md](ACTIVITY-ROWS.md): what each row says and where it links
- [NOTIFICATIONS.md](NOTIFICATIONS.md): the toast contract
- [SSE.md](SSE.md): the event stream and `notification:created`
- [FILE-HISTORY.md](FILE-HISTORY.md): watches and the `file-event` fan-out
- [CHAT.md](CHAT.md): who a chat message notifies
- [SCALABILITY.md](SCALABILITY.md): `pushToHomes` and the home relay
