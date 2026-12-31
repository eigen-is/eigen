# Activity Rows

> **TLDR:** An activity row is one line of "who did what": a notification in the topbar bell, or a file event, one entry of a file's history ([FILE-HISTORY.md](FILE-HISTORY.md)), in Drive's **Recent activity** panel or an editor's **Activity** panel. All three render every row with one `ActivityRow` (`packages/ui/src/components/activity-row.tsx`) and phrase it with one layer, the functions that turn a stored event into words: `describeFileEvent` for file events, `describeNotification` for notifications. Not obvious from the code: a notification's title and body are phrased on the server and stored, but chat-derived bodies are stored raw and rendered at display time; anything that depends on the viewer ("You", a start time) is formatted on the client; and a click always opens in the same tab. The pipeline behind the bell is [NOTIFICATION-CENTER.md](NOTIFICATION-CENTER.md).

Two stores feed the rows. A notification is a row in the recipient's own `notifications.db`, written when something happens that concerns them, and the bell lists those. A file event is a row in the event log in the `metadata.db` of the file's mount, and the two panels list those ([FILE-HISTORY.md](FILE-HISTORY.md)). A user who watches a file gets its events as notifications too. Read this doc before you add a notification type or a file event, because the phrasing layer and the link resolvers decide what its row says and where a click on it goes.

## Three surfaces render one row

The topbar bell, the Drive details panel's **Recent activity** and the **Activity** side panel of the document editors (`ActivityPanel`, toggled from `DocumentShareCluster` in each editor's toolbar) all show the same row. One anatomy and one phrasing layer mean a file event reads the same as a notification, a watch notification reads the same as the panel row it came from, and a phrasing fix lands everywhere at once.

## A row is an action, a primary line and an optional secondary line

- **The action line** is the sentence: who did what, where (`New mail from Hanne Oberman`, `Mark added a card to "Eigen Feedback"`). It is small and muted, with the time beside it.
- **The primary line** is what the reader scans for: the mail subject, the card title, `Old → New` for a rename, the item name.
- **The secondary line** is supporting content, such as a mail snippet, an invite's start time or `in To Do`. It shows only when it exists.

A notification persists to that contract: `title` is the action, `body` the primary line, and `details` holds the secondary line plus the deep-link parameters. `details` never holds text the toast needs, because the toast event doesn't carry it ([NOTIFICATION-CENTER.md](NOTIFICATION-CENTER.md#the-toast-carries-just-enough-to-link)).

The avatar slot is always there, so rows align whether or not an actor resolves. Only the bell marks unread rows, with the dot Mail's list has, which a screen reader reads as "Unread", and bolder text.

## The action line says who did what, where

- The pattern is `<Actor> <verb> [object or place]`, past tense, as short as it can be while staying clear. Two arrival rows break it: `New mail from <sender>` and `New message from <author> in "<chat>"`.
- A notification's title holds the actor's name as it was when the row was written. A share or unshare without an actor reads `Shared with you` or `Access removed`.
- A Drive item's name is double-quoted inside the action and bare as the primary line. A column name stays bare.
- Your own actions read "You" in the panels, decided at render time by comparing the row's `actor` with the viewer's reference (`referenceOf`), so a guest is "You" by their address. A notification keeps its stored actor name, which is never you, because every producer skips the actor.

## An actor is shown by reference

A row's `actor` is a reference, a member's id or a guest's address ([IDENTITY.md](IDENTITY.md#a-reference-says-who-is-meant-and-nothing-else)), and `ActivityRow` and the panels' actor name show it through `usePerson`: a member by today's name and photo, a former member as "Anna Jansen (deleted)", an id nobody knows as "Deleted account", a guest by address. The lookup never answers who holds an address now, so a deleted member's old rows never take the name or photo of a later holder of the address. A row with no actor, such as a mail or a team's share, keeps an empty avatar slot.

## One phrasing layer serves the server and the panels

`describeFileEvent` (`packages/lib/src/types/file-history.ts`) turns a file event into `{ action, primary, secondary }`. Its context decides how much the row repeats. `'own'` is an item's own panel, whose title already names the item, so the action leaves the name out. `'container'` is a folder's timeline or a notification, where the row must name the descendant it is about. The server composes every `file-event` notification with it in `'container'` context (`FileHistory.notifyWatchers`), and the panels render with it directly (`ActivityEventList`), so a watch notification reads like its panel row, except for the day an access expires (below).

`describeNotification` (`packages/lib/src/core/notification/describe.ts`) maps a stored notification to the same shape, taking the secondary line from `details`. A `calendar-invite-unsent` row has no `details`: its secondary line is the same advice for everyone, so it comes from the type.

## The client formats what depends on the viewer

An invite's start time is stored as epoch milliseconds in `details.startTime` and formatted by `describeNotification`, so it shows in the viewer's timezone, not the server's. The same goes for "You" in the panels and for an assignment's target, which reads `you` for the viewer and a display name for anyone else, both compared by reference.

## Chat-derived bodies are stored raw and rendered at display time

Mentions, chat messages, comment replies and comment previews persist the raw message text, emote wire form and mention tokens included ([CHAT.md](CHAT.md#a-mention-is-a-token-the-server-checks)). `formatChatPreview` (`packages/lib/src/core/chat/format-preview.ts`) renders it in both describe functions and in the SSE toast. An emote becomes the chat's sentence without the actor, because the row already names them (`dances with @Marloes Robijn`, or `dances with you` for the viewer, decided by reference). A token becomes "@" and the name the lookup gives it, "@someone" until the answer comes, and a guest's token their address; an address in the text stays as it is. The bell and the history list look up the people a body names with `peopleInChatPreview`, and the toast reads only what the lookup and the viewer's address book have cached, through the same `shownPerson` as the bell's rows. So the stored `body` differs from what every surface shows, on purpose.

A `file-event` row is never chat-derived, a comment's included: `notifyWatchers` names its preview's people before it stores the body, and a second pass would read a token hidden in a display name. The toast has no viewer identity in scope, so an emote aimed at you shows your name there, not "you".

## Names in a sharing or assignment row are resolved before the body is stored

An `acl-changed` row's secondary line lists the people and teams who were added, removed or given another role, and an `assigned` row names the assignee, all by reference (`peopleNamedIn`). An id reads as nothing to a person, so each is named the way `usePerson` names it (`personLabel`), and one not yet resolved reads as `unresolvedLabel` names it, `UNRESOLVED_TEAM_LABEL` for a team or "someone" for a person, the same as a token in a comment's preview. The panel resolves names at render time through `usePeople`, and an assignment to the viewer reads `you`. The notification body is stored, so the server resolves them first through `lookUpReferences` in `notifyWatchers`; a stored body can't be fixed at render time. A comment's preview names people by token, and `peopleNamedIn` lists them too, so the server names them before it stores a watcher's body.

## A sharing row says everything one save changed

Every save in the Share dialog that changes something writes one `acl-changed` row: who was added and as what, who was removed, a changed role, General access with its expiry, and **Editors can share** (`sharingChange` in `apps/api/src/lib/drive/acl.ts`). So the history answers who turned link access on and when, for as long as it keeps the row ([FILE-HISTORY.md](FILE-HISTORY.md)). The row holds what is true after the save, and only what that save changed. A save of only the end date says so ("Access expires 20 Jan 2027", "Access no longer expires"), so whoever moves the date never reads as the one who opened the link. An access that reaches its date writes no row, since nothing runs at the date ([ACL.md](ACL.md#an-end-date-closes-general-access-as-the-row-is-read)); the row that set the date names it.

The last day an access is open depends on the reader's time zone, so only the panel names it. A stored notification says only that there is an expiry date.

## A click opens in the same tab

Every row is navigation, so a plain click opens its target in the same tab: the bell, both panels and the toast's **View** action. Drive's **Recent activity** rows are real `<a href>`s, so Cmd-click or middle-click still opens a new tab there. The bell can't use an anchor. The product-wide rule, and why the bell can't be a link, is in [LAYOUT.md § Buttons navigate here, links in content open a new tab](LAYOUT.md#buttons-navigate-here-links-in-content-open-a-new-tab).

The targets live in two functions: `resolveNotificationLink` (`packages/lib/src/core/notification/resolve-link.ts`) for notifications and `resolveEventUrl` (`packages/ui/src/components/drive/activity-event-list.tsx`) for panel rows. The rules they share:

- A card or comment event deep-links into its document with `?card=` or `?chat=`. A removed card links to the board only, since the card is gone.
- An `acl-changed` row in a panel and an access request open the share dialog (`?sharePathId=`). An access request also fills in the requester's reference (`?shareRef=`).
- A calendar invite opens Calendar's default view on the day of its occurrence with `?eventId=` (`calendarEventLink`), taking the start time from the tag. So does the notice that an invitation or an answer was not sent, except an answer that came from deleting the event, which has no tag and no click.
- An admin alert opens a page in Admin: **Backups** for a server backup, and the page of the team or person for a drive that can't open or a home backup that did not verify. A mail queue backlog has no such page, so it links nowhere.
- A panel row for a trashed or deleted item and an unshare link nowhere.

A panel row resolves its target from the event alone, without fetching the item, so an older row for an item since trashed or purged still points at it. Checking would cost a fetch per row.

## A Drive listing link needs read access to the parent

The listing links (`?sharePathId=`, `?pid=`) open the item's parent folder, which a viewer granted only the item can't read. The link builders don't test for that. The listing route answers the authoritative 403 and redirects a `?pid=` link to the item itself (`getDriveShareUrl`), which keeps **Request access** for a viewer who can't read the item either.

## In an editor, only card and comment rows are clickable

`ActivityPanel` passes `ActivityEventList` an `onOpenCard`, so a row that names a card or a comment opens it in place, through one of two callbacks from the host. A card row, such as one for a card added to a column, calls `onOpenCard` with its card id, and a comment row calls `onOpenChat` with its thread's chat name. The panel never reads the cards: the host decides whether a chat name opens live or as deleted, the rule every landing shares ([COMMENTS.md](COMMENTS.md#a-deleted-comment-shows-as-deleted-wherever-it-is-reached)). Every other row would only reopen the document you are in, so it stays inert. Drive's **Recent activity** mounts `ActivityEventList` without `onOpenCard`, so its rows keep their URLs.

## An old row degrades, never breaks

A notification without `details` renders its action and body only. A file event without a `cardId` or `chatName` links to its document instead of the card. Clients must send `cardId` when they post a card event (`FileEventDetailsMap`).

## Bell rows carry an app badge

`NotificationBadge` (`packages/ui/src/components/layout/app/notification-badge.tsx`) puts a small app-colored glyph on the avatar, so the source app reads at a glance. It maps the notification type, plus `details.pathType` when the row is about a Drive item, to the app's icon and color from the shared sources (`EIGEN_DOC_ICONS`, `getEigenDocInfoByType().colorVar`, the `--app-*-color` variables). A row without a path type falls back per type and is never blank. The panels show no badge: each is scoped to one item already.

## See also

- [NOTIFICATION-CENTER.md](NOTIFICATION-CENTER.md): storage, tags, coalescing and the toast event
- [FILE-HISTORY.md](FILE-HISTORY.md): the event log and watches behind file-event rows
- [COMMENTS.md](COMMENTS.md): the cards that comment and assignment rows open
- [LAYOUT.md](LAYOUT.md#buttons-navigate-here-links-in-content-open-a-new-tab): same tab versus new tab
