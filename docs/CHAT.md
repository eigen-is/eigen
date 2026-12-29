# Chat

> **TLDR:** Chat is messaging between the people a room is shared with, and the thread behind every comment card in a document is a chat room too. A room is a file in Drive with its own SQLite database of messages, so Drive's sharing decides who is in it. Server code lives in `apps/api/src/lib/chat/` and `apps/api/src/routes/chat.ts`, hooks in `packages/lib/src/core/chat/`, UI in `packages/ui/src/components/chat/`.

A user meets rooms in three places. The chat app (`apps/chat/`) lists the rooms they are in, their teams' rooms included. Every comment card in a doc, sheet, slide deck, drawing or stickies board opens a room stored inside that document, so a comment thread is a chat with a different look ([COMMENTS.md](COMMENTS.md)). And **Start chat** in the contacts menu starts a chat with that person.

A room is a container: a Drive folder named like a file, such as `Project.eigenchat`, holding `data.db` with the messages and `media/` with the attachments ([STORAGE.md](STORAGE.md#a-container-names-a-member-by-id-and-a-guest-by-address)). Storage, sharing, versioning and trash all come from Drive, so chat adds no infrastructure of its own. Whoever can read the room is a member ([ACL.md](ACL.md)). Unlike the editors, a room is not a Yjs document ([COLLAB.md](COLLAB.md)). A message is a row, and the other members hear about it over SSE, which the home relay carries to each member's own home ([SSE.md](SSE.md), [SCALABILITY.md](SCALABILITY.md)).

The one idea is that a room is a portable file whose people are references. A reference is the one string Eigen stores for a person: a member's account id, a guest's address ([ACL.md](ACL.md)). The new-chat wizard works to hide that a chat is a file. The sections cover storage and membership, mentions, comment threads, commands, notifications, paging, attachments and the wizard. Five things in them surprise people:

- A member may not edit or delete their own message from before 0.5.0 ([§ A message names its people by reference](#a-message-names-its-people-by-reference)).
- A mention is a token the message box writes, and an address in a message is plain text that names nobody ([§ A mention is a token](#a-mention-is-a-token-the-server-checks)).
- Built-in emotes are stored as keys and phrased per viewer ([§ Emotes](#emotes-are-stored-as-keys-and-phrased-per-viewer)).
- The server redacts whispers before they leave it ([§ The server redacts whispers](#the-server-redacts-whispers)).
- The new-chat wizard opens an existing chat with the same members instead of creating a duplicate ([§ The new-chat wizard](#the-new-chat-wizard-opens-an-existing-chat-before-it-creates-one)).

## A chat room is a Drive container with its own SQLite database

Each `.eigenchat` is one room. Messages are appended, paged, edited and deleted, never merged, so SQLite with an index on `createdAt` fits them better than a Yjs document. The table is in `apps/api/src/lib/chat/schema.ts`.

## A message names its people by reference

The author (`author`) and a whisper's reader (`whisperTo`) are references. A post stores the acting user through `referenceOfUser`: a member's id, a guest's address, never a guest's account id. Edit, delete and who reads a whisper ask `isReference` whether the caller is the stored reference, so a member's address matches no member.

Chat data from before 0.5.0 keeps its addresses: an author, a whisper's reader, an emote's person. Each is a reference of the kind email, so chat `data.db` v3 only renamed the column. It matches only a guest signed in with that address. It shows as the plain address, never as the name or photo of the member who holds it today. So nobody can edit or delete a member's old message, and no member writes or reads an old whisper. A guest's old messages stay theirs. A former member, or the new holder of their address, gets nothing: the stored id is not theirs, and the address names no member.

Notices start from the stored references and go to the accounts `resolveReference` gives now, so a former member and an address left in old data reach nobody. A copy on another server keeps a member's id, which names nobody there.

## Membership is the Drive ACL

A user who can read the room is in it: `read` shows the messages and `write` posts, edits and deletes. The `:chatId` routes go through `getSharedDrive()`, and the write routes also check `canWrite`. Edit and delete additionally require that the caller is the message's stored author, and answer 404 otherwise, as they do for a message that is gone, so a second delete counts the thread's messages down no further. Only a plain message can be edited, and an emote or a whisper answers 400: each names its target in what is stored, so an edit could otherwise name someone outside the room.

The access dialog opens from the toolbar's Share button, which only a writer sees. A personal chat also opens it from the share summary on the left of the toolbar (`DriveShareSummary`). A team chat shows the team's avatar there instead, so a read-only member of a team chat has no way into the dialog, on any viewport.

`/invite` and `POST .../invite` put the new entry on the nearest container document above an embedded chat, because that is where inheritance reads it ([ACL.md § Chat Invite Bubbling](ACL.md#chat-invite-bubbling)). An invite shares that document, so it needs the right to share it: write held by name, never write that comes only from "Anyone signed in with the link". In the room's Share dialog, someone who writes only through the link sees the read-only list.

## A chat inside a document is a comment thread

A document container has a `chat/` folder, and every `.eigenchat` in it is the thread behind one comment card ([COMMENTS.md](COMMENTS.md)). `ChatRoom.open` finds the room's container once per request (`findContainerPath`). With a container, every message also updates the container's `comments.db` index, and notifications name the document plus the thread instead of the chat file. Whispers never reach the index. Delete history removes a thread whose comment is deleted, and a reply in the 30 s before it can go with the thread, which is accepted ([COMMENTS.md](COMMENTS.md#delete-history-and-a-copy-remove-a-thread-nothing-names)).

## Commands split between the server and the client

Commands the server stores as messages are the built-in emotes, `/me` and `/whisper` (alias `/tell`). `parseCommand` (`packages/lib/src/core/chat/commands.ts`) turns them into an `emote` or `whisper` row. `/help`, `/inspect` (`/look`, `/finger`), `/whoami`, `/invite` and `/reply` run in the browser (`getLocalCommand`, `packages/lib/src/core/chat/commands.ts`) and never reach the server; `/invite` calls the invite route. Anything else starting with `/` shows a local error. A command the browser refuses, such as a `/reply` when nobody has whispered to the viewer, puts its text back in the box, as a send that fails does.

Text whose first visible character is a slash, a full-width one included, is a command (`isCommand`, in the same file, asked by the browser and the server): it is run or refused, never stored as a plain message. `validateCommand` runs one with only whitespace before a plain `/` and refuses the rest. Otherwise the whole room could read text meant for one person. So an edit to such text answers 400, since an edit runs no command, and the edit box stays open with its text. A post also answers 400 when it is a whisper without a `whisperTo`, or has a `whisperTo` and is no whisper. A message stored before this rule stays as it is, and can be edited once the slash goes.

Both sides read a command with the same `validateCommand` (`packages/lib/src/validation/command.ts`), the one reader of the grammar, which returns the command with its person or text or an error; `parseCommand` and `getLocalCommand` only pick the kinds their side runs. The emote list `EMOTE_COMMANDS` (`packages/lib/src/core/chat/emotes.ts`) feeds both the parser and the autocomplete. An emote's `canTarget` and `requiresTarget` flags decide whether it takes a target.

## A mention is a token the server checks

A person a message mentions is a token in its text: `<@` and their reference and `>`, such as `<@7OEw…>` for a member or `<@jan@other.org>` for a guest. The message box's pill writes it, and the text stays plain text, so every reader still reads a string. The inside of a token holds no `<`, `>` or space, because the address pattern accepts `<` and `>` inside an address, so a guest's token would otherwise read two ways. One module, `packages/lib/src/validation/mention-token.ts`, finds tokens, reads a text that is one token, turns tokens into "@Name" with names its caller hands in, and cuts text on a token's edge. No reader of message text uses the address pattern.

The token comes from the browser, so the server checks it. A post answers 400 when a token, or the target of a whisper or an emote, is not the reference of an effective member of the room now, a guest's address included: a guest's account id, a former member, an id nobody has, a team and a person outside the room are refused. The check covers every way in: a typed command, a `type: 'emote'` or `type: 'whisper'` body, and an edit. An edit checks only the tokens new to the message, so a message that mentions a former member can still be edited and keeps that token. An edit notifies nobody.

An address typed in a message is plain text where it is shown and when it is opened for editing, and it notifies nobody. So a message from before 0.5.0, whose mentions were addresses, shows each one as the plain address and never as the name of whoever holds it today.

**A cut counts a token as ten characters.** A member's token is 35 characters, so three would fill a 100-character notification with nothing a person reads, and the server can't count the shown name without a lookup. `cutOnTokenEdge` keeps a token whole or leaves it out and ends what it cut in "…", for the notification body (100) and the `commented` history preview (80).

## A whisper or an emote names someone in the room

The person a whisper or a built-in emote names is a token in the typed command, `/whisper <@ref> text` or `/wave <@ref>`, and nothing else. `/inspect` names one the same way, though it runs in the browser. `validateCommand` takes exactly one token there and gives its reference. The server never looks up a typed address for a target, so a member's address names nobody there. The browser sends the command as the box wrote it and the server parses it; `/reply` sends `whisperTo`, the author of the newest whisper to the viewer among the loaded messages. The target must be in the room, as a token must ([§ A mention is a token](#a-mention-is-a-token-the-server-checks)), and an emote is stored as `$key:<reference>`. An emote with text after its person, such as `/wave <@ref> everyone`, is refused.

## Emotes are stored as keys and phrased per viewer

A built-in emote is stored in its wire form, `$dance` or `$dance:<reference>`, not as a sentence. The sentence depends on who reads it: the author sees "You dance with …", the target sees "… dances with you", everyone else the third person. One function phrases it, `emoteSentence` (`packages/lib/src/core/chat/format-preview.ts`), from the phrases in `BUILT_IN_EMOTES` (`packages/lib/src/core/chat/built-in-emotes.ts`). It writes the people as tokens, so the server needs no name lookup: `getMessagesForUser` hands each viewer their sentence, and the browser shows its tokens as plain names, without the "@" of a mention, so the line reads as a sentence. "You" is decided by reference, so an old emote at an address reads "you" only for a guest ([§ A message names its people by reference](#a-message-names-its-people-by-reference)). A preview, such as the bell's, a toast or a history row, calls the same function without the actor, because the row names the actor already ([ACTIVITY-ROWS.md](ACTIVITY-ROWS.md#chat-derived-bodies-are-stored-raw-and-rendered-at-display-time)).

Every search indexes the third-person sentence instead, through `searchableMessageText`, so Drive's content index and the comment index find an emote by its words and never by its key. The search text names each token by the name the browser shows (`lookUpReference` and `personLabel`), so a search for "Anna" finds a message that mentions her. It never holds a member's address: a search index outlives an account, and a deleted member's last address must not stay in it. A former member reads as "Anna Jansen (deleted)", and a guest as their address. Drive's chat body starts each line with its author's name the same way.

## The server redacts whispers

On read, the server rewrites every whisper for the viewer: author and reader see the text, anyone else gets `[a few hushed words]` with the reader named by token and the attachments stripped. The browser of a non-participant never holds the text. A whisper also stays out of Drive's content index and the comment index (`SEARCHABLE_MESSAGES`, `lib/chat/schema.ts`) and out of the file history, and notifies only its recipient.

A whisper carries no files: the server refuses one with 400, and the composer holds it back until the files are removed. An attachment lies in the room's `media/` folder, which every member can list and download, so hiding it in the message alone would not keep it private. The attachments of an older whisper are still masked in the message.

## A message notifies mentions, participants and watchers once each

`ChatRoom.postMessage` resolves the room's effective members once and reuses them:

- Every token in the text is a mention, and the person it names gets `mention-chat`, or `mention-comment` in a comment thread, at the accounts `resolveReference` gives now. Its tag ends in the mentioned reference.
- Everyone who posted before, plus the room's owner, gets `chat-message` or `comment-reply`, unless the mention already covered them. A whisper notifies its recipient only.
- The container (or the standalone room) records a `commented` file event. Its watcher fan-out excludes the author and everyone the two steps before it reached, so nobody hears about one message twice ([FILE-HISTORY.md](FILE-HISTORY.md)).

The post waits for the user lookups only. The message is stored before them, so a lookup that fails is logged and skips only that person's notification. The deliveries go out through the relay's `pushToHomes` after the post answers. Each one opens the recipient's home, one home at a time within a fan-out. A delivery to a closed home waits for a build slot, not for another fan-out's deliveries ([ACL.md § Share Propagation](ACL.md#share-propagation)).

The mention list in the message box opens on an `@` at the caret that starts a line or follows whitespace, a comma or a period, so typing an email never triggers it ([§ The message box](#the-message-box-stores-plain-text-and-shows-a-pill-for-each-person)). The tags these notifications carry, and how opening a thread marks them read, are in [NOTIFICATION-CENTER.md](NOTIFICATION-CENTER.md#chat-and-comment-tags-name-the-thread).

## The message box stores plain text and shows a pill for each person

The composer under a room or a comment thread and the box a sent message is edited in are one small TipTap editor, `MessageEditor` (`packages/ui/src/components/chat/`), with three things in it: text, line breaks and a pill for a person. It is not `LightEditor`, which writes HTML and has six other users. A message is stored as plain text: a line break is `\n`, a pill is a mention token, and the whole is trimmed. A token has its own edges, so text typed against a pill stays as typed. Stored text comes into the editor as a JSON document built by `messageToDoc`, never through HTML, so `<b>` and `&amp;` in a message stay literal. The pill node lives in a module of its own that only the editor imports, since a `Node.create` beside a text reader would put TipTap in every app's first load ([DOCS.md § One schema](DOCS.md#one-schema-serves-the-editor-and-every-server-renderer)).

A pill holds the reference of the person it names and shows "@Name" through the lookup, as a sent message shows a token (`RichContent`), so a copy from either reads "@Name"; a person not looked up yet reads "@someone", as the plain text of a token does. It comes from a pick in the @ list, from a token when a message opens for editing, or from the person a whisper, an emote or `/inspect` names. That target is always a pill: a typed full address becomes one on the space after it, or at the latest on Enter, when it matches the address the lookup gives a member of the room, in any spelling, and with no match the box refuses the send, keeps the text and says why in a line under it. An address typed in the body of a message stays text, and so does an address in a message opened for editing. A pick after `/invite` is the address as text, since it names someone who may not be in the room. A pill copied out of the box reads "@Name".

Enter sends through ProseMirror's `handleKeyDown`, not a React key handler, because on Chrome for Android ProseMirror hands Return on only there. Escape is the exception: a dialog hears it on the document first and marks it handled when the box owns it, and ProseMirror skips a handled key, so the box takes Escape on its way up. The clear after a send and the put-back after a failed one leave no undo step, so undo after a send brings nothing back. Edit is offered on a plain message only, because only a plain message has an edit in place.

## Every change reaches each effective member over SSE

A post, edit or delete sends a `chat:` event to the home that owns the room and to every effective member who may read it (`getEffectiveMembers`, then `loadedReaders` for those whose Home is loaded, then `broadcastToOwnerAndMembers`). Effective members include people who inherit access from a parent folder and the members of a team entry, who have no direct ACL row on the room. A change in a comment thread also sends `chat:comment-index-updated` for the container. The client handler reads only the new messages after a post ([§ A new message reads only what came after](#a-new-message-reads-only-what-came-after)), and refetches the room after an edit or a delete ([SSE.md](SSE.md)).

## Messages page backwards from the newest

`useMessages` loads 50 messages per page, newest page first, with the oldest loaded message's id as the `before` cursor (the server pages on `(createdAt, rowid)`, because `createdAt` is whole seconds), and `useChatRoom` reverses the pages into reading order. The list asks for more when you scroll near the top. That read joins a reload of the room that already runs rather than cancel it, or an edited or deleted message would stay as it was. A reader at the very top then scrolls once more for the older page.

A failed load is never an answer about the room. When the permission read fails, the page says that it could not load the chat, with a retry, and does not offer to request access. The room opens only once the permissions are known, so Try again loads all of it. Its messages are asked for beside the permissions, so that opening a chat takes no extra round trip. `useChatRoom` hands on `messagesError` and `filesError`, so the messages, a comment's thread and the attachments column say why they are empty, and `useChatSections` does the same for the start page and the sidebar. When only the teams fail to load, their chats show among the personal ones.

The list has one rule for scrolling, `settle` in `ChatMessageList`: go to the message asked for once its row is there, else back to the reader's place. The place is the distance to the end near the newest message, and further up the row at the top of the view and how far the reader had scrolled into it. It is measured as the reader scrolls. `settle` runs when the messages change and when the list's box does: a column opens beside it, a file is staged, the message box grows, or a phone comes back from the column. So a new message scrolls the list only for a reader near the bottom, or when it is their own, and an older page lands above the message being read without moving it. At the very top a browser keeps no place of its own, so without this the list would stay there and ask for every older page in turn. A list hidden on a phone has no box to scroll, so it settles when it is shown again, however many pages landed meanwhile.

A list with a `lead`, such as a comment thread, opens at its top. While the lead is at the top of the view the reader has no place, so a reply moves nothing.

A scroll counts as the reader's only while the box has the size the observer last saw. Browsers keep a message in place as the text above it wraps, and that scroll event can come before the observer: without the check, a reader at the newest message ends up above it as a column opens, in Chromium and in Firefox. The loader for an older page takes no height, since a row of its own would push the newest message out of view.

## A new message reads only what came after

A refetch of the room reloads every loaded page in turn, ten reads with ten pages loaded, and the sender's tab hears of its message twice, from its post and from the echo. So a `chat:message-posted` event and the sender's own post both call `appendNewMessages`, which asks for `after=<the newest loaded message's id>` and appends the answer to the newest page, skipping ids it already holds. The `after` read answers the messages newer than that id on the same `(createdAt, rowid)` keyset, oldest first, at most `limit`, through `getMessagesForUser`, so a whisper is redacted for each viewer exactly as on the page read. It records no open on the Recent page, as an older page doesn't: both are reads of a room that is already open, and an open is one write per read.

The sender reads too, rather than put its post's answer in the cache: the answer is the stored row, not the sentence the viewer reads, and another member's message stored just before it would be skipped, since its echo may come after the sender's. The event carries no message id, which would only spare the sender one empty read. The room reloads instead when the after read can't stand for the rest: a full page back may leave a gap, an empty room has no message to anchor on, a read of the room still in flight would land over the append with the pages it started from, and an anchor the server doesn't know answers 404, because an empty answer would read as nothing new. A read that fails, such as one whose connection drops halfway through the body, reloads too, and `appendNewMessages` never rejects: the post's success waits on it, so a throw would show a stored message as failed and invite a resend. An older page of an unknown id is a 404 too, since an empty one would end the paging as if the chat began there. Edits and deletes are rare and keep the refetch.

Accepted: once appends grow a room's only page past 50 messages, the list takes it for a full page, and one older-page read comes back empty.

## A delete removes the message's row

Delete removes the row from `data.db` and deletes the message's files for good from the room's `media/` folder. So no query has to skip a deleted message. `deleteForGood` tells the members of each file, so an open list of the room's files drops it. A file that another message names stays, and goes with the last message that names it: a post may name any file in the folder, and nothing stored says who uploaded one, so without this anyone who may post could delete another person's file. So deleting your own message keeps its file while someone else's message still shows it.

The row goes first. A crash before its files are gone leaves files no message names, which a writer or the sweep can delete, where the other order would leave a message with a dead file. The read of the row and its delete run with no `await` between them, and the edit's read and write too. So of two deletes at once the second answers 404 and lowers no reply count, and no edit lands on a message that just went. A list whose newest message is deleted scrolls nobody, since the older one that is then the newest is not new. The `replyTo` of another message can name one that is gone, and no screen shows it.

A page is asked for by the id of a message a tab holds, and someone may just have deleted that one. Such a read answers 404, before or after the message, and the reload that the delete's event starts asks from messages that exist. The id stays the cursor because SQLite gives a new row the `rowid` of a deleted newest one, so a stored `rowid` could name another message.

The text can outlive the message elsewhere: in saved versions, copies and backups, in the first characters a history row and a notification hold, and in the search text until the next index. Bun's SQLite on Linux doesn't overwrite freed space (`secure_delete` is off), so on a `local` or `local-key` mount the bytes also stay in the stored `data.db` until a later write uses the space, and a version can hold them too. An `s3` object is a fresh copy without them.

Accepted: when deleting a file throws, no event goes out and a comment thread's reply count stays one too high and its search text keeps the message until the next write, since the message is gone and a second delete answers 404. A storage that refuses a delete is only logged, so that takes a rarer failure, such as a mount that closes. Reopen if a count is seen off.

Accepted: a tab that hears no event, because its stream is down or its user reads the chat only through its visibility, gets a 404 at each scroll up after its oldest loaded message is deleted. It keeps what it shows, and reloads when the tab is shown again or the stream is back.

Accepted: a file uploaded for a message that isn't posted yet is named by no message, so someone who names it and deletes that message in between deletes it. The sender still has the original, on their device or in Drive, and can attach it again. Reopen if a stored file ever names its uploader.

## What waits to be sent belongs to one room

A draft, the files staged with it and the drive attachments beside it live in the composer and in `useChatRoom`. The chat route and `CommentThread` key the component holding both by the chat's id, so a change of room remounts it. That also covers a send or a copy that ends after the user left: what it puts back lands on the unmounted room, and never in the next one.

## Attachments live in the room's media folder

An attachment is a file name in the room's `media/` folder, or a reference to a drive container. A device file uploads into `media/`, so the composer stays disabled until `useChatRoom` has found that folder, rather than post a message without its files. A slash command that runs in the browser, such as `/help` or `/invite`, is decided before anything uploads, and leaves the drive attachments and the staged files waiting. A regular drive file is copied there, because the room's ACL has to cover the file for every member. Both happen as the message is sent (`useResolveAttachments`), because every member can list the folder: a copy made at pick time would show them a file the sender picked by mistake and removed again. A container document stays a reference. Comment cards follow the same rule ([COMMENTS.md](COMMENTS.md)).

A chip opens the file's actions from the shared chip menu ([PREVIEWS.md § One hook wires every attachment chip to the menu](PREVIEWS.md#one-hook-wires-every-attachment-chip-to-the-menu)), and **Save attachments** copies the files into Drive server-side through `SaveToDrivePicker`, with **Download instead** as the escape hatch.

The room's **Attachments** toggle (`?view=attachments`) opens a detail column beside the messages ([LAYOUT.md](LAYOUT.md#a-detail-column-opens-at-the-right-under-the-bar-that-spans-the-screen)) with `ChatAttachments` in it: the `media/` folder in Drive's own `DriveList`. A click selects a file and shows its message, and a click on the selected one opens it, as in Drive. The list keeps a view of its own, `chatFilesView` in the user's settings beside Drive's `driveView`, and starts as a grid with the newest file first. The list draws rows of its own through `ownActions`, as Trash does, and no Drive action runner, whose Watch, rename, trash and text-editor links are wrong for a file inside a document. It never takes the keyboard by itself, which belongs to the messages ([LAYOUT.md](LAYOUT.md#lists-compose-hooks-not-a-shared-list-component)). On a phone the column is the screen, and `PhoneDetail` hides the messages and the composer under it rather than unmount them, which would lose the draft, the staged files and the scroll place. A browser keeps the scroll place of a box under `display: none`.

Selecting a file, by a click or with the arrow keys, scrolls the messages to the one the file came with and flashes it. On a phone the files cover the messages, so there only **Show in chat** in the file's menu does it. `findMessageOf` in `useChatRoom` looks for the newest message that names the file, first in the loaded pages and then page by page backwards until it is found. It stops when the user leaves the room or asks for another file, and a page that fails to load ends it with that error. It reads to the oldest message rather than stop at the file's date, because a copied chat has files younger than its messages. `ChatMessageList` does the scrolling through its `messageToShow` prop: the message waits there until its row is drawn and the list has a box, since on a phone the column closes first.

The list is the folder, not the messages. So a file no message names is in it, such as one whose clean-up after a failed send didn't get through or an older one that was picked from Drive and never sent, while an attached Eigen document, which is only a reference, is not, and a file shows its stored name, such as `image (2).png`, where a chip shows the name it came with. **Show in chat** on a file no message names, or one that only a whisper hidden from the viewer names, says "No message in this chat has this file."

### A send that fails takes its files back

The files land before the message is posted. When one of them fails, or the post does, `handleSendMessage` in `useChatRoom` deletes the files this send put in the chat, through Drive's own delete route, and the draft and the picks wait again as before. It first waits until every upload and copy has ended, so one that lands late goes too. The delete is silent: the sender has already heard why the send failed, and when the server did store the message it refuses the delete, which is right. Closing the tab halfway, or losing the answer of an upload that did land, still leaves a file. Accepted: it takes some space and stays in the attachments list with no message. Removing it by itself can't be undone, so a mistake would cost more than the file does. Reopen if people see many of them.

The server allows that delete to anyone who may write in the chat, for a file directly in the `media/` of a chat on its own that no message names (`Drive.deletePath`, `ChatRoom.namesFile`). It asks with the query a message's delete uses, by the exact name, and the file goes for good, not to the trash. A file a message names stays a 423, as does everything else in the chat and every file of a comment thread, which is a part of its document ([STORAGE.md](STORAGE.md#a-person-only-adds-new-files-and-threads-inside-a-document)). So a comment thread's composer sends no delete. No screen offers the delete by hand.

Accepted: someone else who may write can delete a file whose message is not posted yet, and a message posted in the same instant can name a file that just went. The sender still has the original.

## The new-chat wizard opens an existing chat before it creates one

`ChatCreateWizard` (`packages/ui/src/components/chat/chat-create-wizard.tsx`) is a two-step dialog. Step 1 picks people or a team. If a chat with exactly that membership exists, the primary button opens it and **Create new chat** moves on. Step 2 confirms the name and the location. The chat sidebar's **New chat** button, the chat app's empty state and the contacts menu open it. Guests never see it (`useIsGuest`): they can't share, so it could never succeed, and the create route rejects them too (`requireNonGuest`).

### A chat is a file, so the wizard hides as much file-ness as it can

Signal, WhatsApp, Telegram, Slack and Google Chat are all person-first: the new-chat action is a picker, with no name step, no location step, and no way to create a second 1:1. An Eigen chat is a file with a name and a place in Drive, so it sits closer to a Slack channel and can never be fully person-first. The wizard shows as little file-ness as possible at creation time and copies Slack's `conversations.open`: open the existing chat instead of warning about a duplicate.

### Drive creates a plain chat file, never the wizard

Drive is a place-first surface. Its **New** menu, list context menu and mobile toolbar create a chat like any other Eigen type (`DriveCreateEigenDoc type="chat"`) in the folder you are browsing. The new chat starts with exactly the members its location's ACL implies, which keeps the file model visible. The wizard, with its open-don't-duplicate rule and its `chats` default, belongs to the person-first surfaces, where the intent is "talk to someone", not "create a file here". So Drive has no path into the wizard: its open-don't-duplicate rule would answer a create in this folder with a chat that lives somewhere else.

### Step 1 works like the share dialog

Adding members is an ACL edit, so step 1 uses the share dialog's `ContactAddRow` with its `+` button, shows suggestions only after typing, takes a picked member by reference, and puts the **Team chat** dropdown where the share dialog puts **Share with team**. Consistency across the product beats a bespoke picker.

### Matching compares effective member sets

`GET /chat/:ownerId/rooms/by-members?members=…` returns the standalone chats whose members are exactly the caller plus `members`, writable first, then most recently updated. Each member is a reference or a typed address, which the route turns into a member's id or refuses, as the share route does. A guest may not ask, because the refusal tells whether someone holds an address. Writable means the caller owns the chat or the caller's ACL entry has `write`. Matching never looks at the name, so a renamed chat still matches. `findChatsByMembers` (`apps/api/src/lib/chat/find-by-members.ts`) reads the caller's own mounts plus their Shared with me, which reads each shared chat from its owner ([ACL.md](ACL.md#shared-with-me-reads-each-path-from-its-owner)). Both lists are the caller's own, which is why the route is self-only.

A chat's members are its effective members' references: path ACL, ancestor ACLs, expanded teams and the owner. A chat whose membership is not a fixed set of people never matches:

- a public link (`visibility !== 'private'`), since anyone with the link is a member
- a direct `team_*` ACL entry, since team membership changes
- a chat on a team drive, since every team member is implicitly in it

Own chats pass a cheap direct-ACL subset screen before the costly `getEffectiveMembers` walk. The walks run concurrently and stop at the `MAX_MEMBER_WALKS` most recently updated candidates, so a match past the cap is missed and the wizard offers create instead. A shared-with-me chat skips the walk: only its own row is read from its owner, so its set is the owner's reference plus the direct entries.

The panel suggests; it never guards. Two point-in-time misses are accepted:

- A foreign chat that gains members through a shared parent folder can match falsely, since the parent is not read.
- A `team_*` entry inherited from an ancestor folder is not excluded. The walk expands it to the team's current members, so an own chat in a team-shared folder matches whenever that expansion equals the picked set.

### Create and share are one server-side step

`POST /chat/:ownerId/:mountId/rooms {parentId?, fileName, members?, dedupeName?}` creates the chat and shares it with `{read, write}` per member in one request, then returns the `DrivePath`. A member is a person's reference or a typed address (`acceptReference` with `CHAT_MEMBER_KINDS`), and both wizard routes and the invite check it first. A team is refused, since a team chat lives in the team's drive. An outside address, with or without an account, is allowed, because it becomes an ACL entry exactly like a share; an own-domain address no member holds is refused. A personal chat without members is a 422, before anything is created.

A wizard chat is born shared. If the ACL step fails, the route trashes and purges the fresh container and rethrows, because a created-but-unshared chat is worse than a clean error. Accepted: in a folder inside a document, which no screen offers, the share and the clean-up are both refused, so the owner's own call leaves a thread there, shared with nobody new. The wizard cuts a generated name to what a file name takes (`fitName`). `dedupeName` is set for such a name and suffixes a collision (`Name (2)`). A name the user typed omits it, and a duplicate is a 409 shown inline.

### Wizard chats land in a `chats` folder resolved by name

`CHATS_FOLDER_NAME` (`packages/lib/src/types/chat.ts`) is the default parent. `Mount.ensureRootFolder` seeds it only on a default personal mount, when it first creates the root. `Drive.ensureChatsFolder` finds it by name on every use (`getChildByName` folds case) and recreates it when it is missing, so it stays an ordinary folder that you can rename, move or delete, never pinned by id. A concurrent create's 409 adopts the winner's folder, and a non-folder with that name makes the chat land in the root.

### Adding someone to a chat sends no share email

A "someone shared a file with you" email for being added to a chat has the wrong tone and spams groups; the first message is the real notification. The create route passes `suppressShareEmail: 'registered'`, which skips only the email ([ACL.md § Share Emails](ACL.md#share-emails)). The push into each member's `shared.db`, the `drive:acl-shared` event and the in-app share notification still happen. An address without an account still gets the email, because it is that person's only invite. `/invite` and the share dialog don't pass the flag and keep sending it.

### A team chat takes its members from the team

Picking a team in the footer switches the wizard to team mode. The people rows collapse to **Everyone in <team> is a member**, the name becomes required (a topic, like a channel), and the location defaults to the team drive's `chats` folder. Instead of the member matcher, the panel lists the team's existing chats from the sidebar aggregate, and the primary button opens the first one, as in person mode. The create goes through the same rooms route with the team's `ownerId`, for the team's members alone (`requireSelfOrMember`): an org admin outside the team is refused, as from the team's drive and mailbox. It skips the ACL step and so sends no share email, because team membership is implicit.

### Contacts open an existing chat directly

**Start chat** in the contacts menu (`apps/contacts/src/components/contacts/contact-menu.tsx`, shared by the contact list, a team's member list and the detail toolbar) shows for any selected person with an email except yourself. An outside address without an account becomes an ACL invite, so there is no registered-user gate. The menu takes the contact's address on the server's mail domain before an outside one listed first (`contactAddress`), because only an own-domain address can name a member. For one person, `useStartChatWith` asks the by-members route, which turns a member's address into their id, so the browser never asks who holds an address. Exactly one writable match opens directly. Otherwise, and for several people, the wizard opens pre-filled.

## See also

- [ACL.md](ACL.md): inheritance, invite bubbling and share emails
- [COMMENTS.md](COMMENTS.md): the card and index behind an embedded chat
- [NOTIFICATION-CENTER.md](NOTIFICATION-CENTER.md) and [ACTIVITY-ROWS.md](ACTIVITY-ROWS.md): where chat notifications land and how they read
- [FILE-HISTORY.md](FILE-HISTORY.md): the `commented` event and watches
- [PREVIEWS.md](PREVIEWS.md): the attachment chip menu
