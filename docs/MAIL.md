# Mail

> **TLDR:** Mail is a personal email client over a per-user Maildir. The server half is `apps/api/src/lib/mail/`, the app is `apps/mail/`. The Maildir files are the truth and `mail.db` is only an index rebuilt from them, because Dovecot writes the same files out of process. A send can grant its recipients access to the documents it links. The Maildir format, the sync engine and Dovecot are in [IMAP.md](IMAP.md).

Every user has one mailbox, and no team or guest has one. Mail exists only on a server that hosts its own mail ([SERVER-SETTINGS.md § What a server without hosted mail leaves out](SERVER-SETTINGS.md#what-a-server-without-hosted-mail-leaves-out)), and on a demo box, which seeds mailboxes without a mail server. Elsewhere every `/mail/` route answers 403 and a home opens no Maildir (`isMailAppEnabled`). A message gets in and out in four ways. The web app talks to the REST routes in `apps/api/src/routes/mail.ts`. A mail client such as Apple Mail or Thunderbird reads the same mailbox over IMAP, which Dovecot serves straight from the files. Postfix, the mail server beside the API, hands every arriving message to the API and carries every send out. And a `.eml` file can be imported, from the computer or from Drive.

A Maildir is a tree of plain files, one per message, at `eigen.mail/Maildir/` in the user's home folder, with `mail.db` beside it ([STORAGE.md § Every owner's data lives under one folder](STORAGE.md#every-owners-data-lives-under-one-folder)). Mail reaches the rest of Eigen at a few points. A draft can link Drive documents, and a send can share them with its recipients, guests included ([ACL.md](ACL.md), [GUEST-ACCESS.md](GUEST-ACCESS.md)). An invitation in an arriving mail updates the calendar ([CALENDAR.md](CALENDAR.md)). Mail counts toward the user's home-data budget together with contacts and calendar ([QUOTA.md](QUOTA.md)). And every change reaches the open app as an SSE event ([SSE.md](SSE.md)).

The sections run from the store through reading, the mailbox names and the list, to drafts, sending and arrival, and end with the spam filter on port 25.

## Mail is personal and sits behind a swappable store

Every user route in `apps/api/src/routes/mail.ts` is `requireSelf`: a mailbox belongs to one user and has no ACL. The route hands off to the user's `Mail` (`mail-domain.ts`), which talks to `MaildirStore`. No file name crosses into the domain or the routes, so a second backend ([JMAP](proposals/PROPOSAL_STALWART_MAIL.md), or [the user's own provider over IMAP](proposals/PROPOSAL_EXTERNAL_MAIL_PROVIDER.md)) extracts its interface from that class when it lands.

The `emails` row is the `EmailSummary` the list and the search return, unmapped except that both cut `textShort` to its preview length (`MAIL_PREVIEW_CHARS`): a received message's row keeps the whole body for the full-text index. A full message is re-parsed from its `.eml`.

## The Maildir is the truth and the index follows it

Mail is the one domain whose truth is files, because Dovecot moves and renames them behind the API's back. How the index follows the files, and how each write survives a crash: [IMAP.md § The files are the truth because Dovecot writes them too](IMAP.md#the-files-are-the-truth-because-dovecot-writes-them-too).

## Only the reader's parse sanitizes

`parseMail` (`mail-parser/`) is Eigen's own parser. Its contract is the golden corpus in `apps/api/src/test/fixtures/mail-corpus/`. `UPDATE_GOLDEN=1` regenerates it, every golden at once, so revert the ones your change did not mean to move.

DOMPurify costs more than the parse (9.4 ms against 2.5 ms on a 25 KiB message), and almost nothing that parses a message wants its body. So `parseEml` returns an `IndexedEmail`, whose `html` is `null` by type, for the index, the sync and attachment reads. `parseEmlForReader` sanitizes, and only `MaildirStore.getMessage` calls it, for a draft too. The type guarantees that a caller that never asked for a body never gets an unsanitized one.

## The reader holds back what a message would fetch until Load images

The reader's sanitize keeps remote references, and the apps' CSP allows any `https:` image (`vite.security-headers.ts`), so that Load images can show them. Left alone, a message would load its remote images as it opens, and a tracking pixel would tell its sender. So `MessageView` runs `stripRemoteContent` (`packages/lib/src/core/mail/remote-content.ts`) over the body in the browser, and Load images needs no second request. It removes every reference that is not a raster image the parser inlined: `src`, `srcset`, `poster`, `background`, an `href` off a link, a style or SVG attribute whose CSS fetches, and each `<style>` statement that fetches. A link keeps its `href`, because only a click follows it. The strip runs before the string reaches `ShadowContent`, because an `<img>` fetches as soon as its `src` is set, even on a detached element.

When the strip removed anything, a muted line says "Remote images are hidden" beside a Load images button, which draws the body as it came. The choice covers one message, the last one loaded, and is not stored. A Reply or Forward quote (`formatEmailQuote`) carries the message's text and links, never its images, since the composer has no image node. An image part inlined as an SVG waits for the click like a remote image, since an SVG `data:` URI is a document of its own. The `.eml` preview applies the same rules on the server ([PREVIEWS.md § The `.eml` payload is where a message is made safe](PREVIEWS.md#the-eml-payload-is-where-a-message-is-made-safe)), so the strip finds nothing in the body it serves and no line shows.

## The inbox is INBOX, and only URLs lowercase it

`packages/lib/src/constants/mailboxes.ts` is the one source of the six standard mailboxes, their special-use flags and their labels. Nobody spells a mailbox by hand. A mailbox has the name IMAP gives it everywhere inside Eigen, so the inbox is `INBOX` (RFC 3501), the name Dovecot and every mail client use too. Only the URL and the frontend query keys differ, because a URL reads better in lowercase:

| Layer | Inbox | Standard mailbox | Custom folder |
|---|---|---|---|
| DB `mailbox` column, SSE payloads, REST answers | `INBOX` | `Sent` | verbatim |
| URL segment and query key (`mailboxRouteSegment`) | `box/inbox` | `box/sent` | verbatim |

`canonicalMailbox` turns any spelling into the canonical one at every domain entry. It case-folds the standard names and folds `/` onto `.`, since both delimiters name one directory. Without the fold, `Clients/Acme` would reach the DB as a second name for `Clients.Acme`. A custom folder keeps its case in the URL, because the server folds only the standard six. So the search box passes the URL's `inbox` as is. Optimistic list patches match on the message id, never on a mailbox key.

## A mailbox name is a folder name, not an id

The mailbox list holds the standard six, then every other Maildir++ folder on disk, so a folder an IMAP client made just shows up. Eigen's UI creates, renames and deletes none. A custom name is literal: `Projects` and `projects` are two folders.

Dovecot writes `&` and non-ASCII names in modified UTF-7, and `mailboxDisplayName` decodes them for the sidebar. Which names the store refuses, and the case-clash limit: [IMAP.md § A mailbox name is refused only for what breaks a path](IMAP.md#a-mailbox-name-is-refused-only-for-what-breaks-a-path).

Custom folders have no watcher, so a listing reconciles them in the background ([IMAP.md § Only the six standard folders have a watcher](IMAP.md#only-the-six-standard-folders-have-a-watcher)).

## The list pages by keyset and patches its own mutations

At 50k messages a mailbox, the whole list is 34 MB and one 200-row page is 130 KB (`apps/api/scripts/mail-bench.ts`). So the list never fetches all of it, and a mutation never refetches it:

- `MailDB.listMessages` pages on a `(receivedAt, id)` cursor over the `(mailbox, receivedAt DESC, id DESC)` index, sent as `beforeReceivedAt` and `beforeId`. Half a cursor is a 400, because a tab on an older build would otherwise get the first page again on every scroll. The column holds whole seconds, so ties are common and the id breaks them.
- Move, read, flag and delete patch the cached pages by message id (`patchEmailInLists`) and roll back on error, instead of invalidating.
- The patch is applied twice: before the request and again when the server answers (`confirmMailMutation`). A page the server read before it stored the change can land after the first patch and undo it, and the echo that would correct it is skipped. A mail opened from the bell hits this, since its list is still loading. So the answer cancels every list fetch still running, patches again and restarts the cancelled ones. The cancel comes first, because TanStack lets a refetch of a list with no data join the fetch already running.
- The server echoes each mutation over SSE. The mutation records the echo it expects (`markRecentMailMutation`), and the SSE handler skips that one refetch.
- `listMessages` answers from the DB and reconciles in the background, except on the first open of an empty mailbox or of one with rows from before the received time ([IMAP.md § A read answers from the index](IMAP.md#a-read-answers-from-the-index)).

A notification goes out only for mail that arrives, coalesced on the `mail:new` tag. What counts as an arrival: [IMAP.md § Only a delivered message is new mail](IMAP.md#only-a-delivered-message-is-new-mail). The row goes read once the inbox holds no unread mail, whether the app or an IMAP client read the last message.

## A sender is a member only when the server says so

The browser never asks who holds an address, so the reader shows a sender's photo only for the member the server names. `messageGet` adds `senderRef` when the From address is a member's today and the message arrived, by its `receivedAt`, once that member's account existed (`messageGet` in `lib/mail/mail.ts`, the one place an address becomes a person for display). A delivery stamps `receivedAt` itself and a sender can't set it, so old mail from a deleted member never shows the next holder of the address. Every other sender shows as an address, and so does the sender in the `.eml` quick look, which has no server-set arrival. An address gets the generic picture. Its name is the one on the user's contact card for an outside address, else the name the header gives ([ARCHITECTURE.md](ARCHITECTURE.md), the row Who a person is). Accepted: a forged From on our own domain shows the member, as the From line itself does, and a message the user imports or appends over IMAP brings its own arrival time.

## The list sorts by when a message arrived, not by its Date header

A message's `date` is the sender's `Date:` header, which their clock or a day in a queue can push far back, and a list sorted by it hides that mail below what came after. So the list, its paging and the search results sort by `receivedAt`, then id. That is when the file reached the Maildir, the same value an IMAP client sees, so the web app and Apple Mail or Thunderbird agree on the order ([IMAP.md § A message's received time is its file's mtime](IMAP.md#a-messages-received-time-is-its-files-mtime)). The list row and the command palette's mail row show `receivedAt`. The message view and the reply quote keep `date`, because that is what the sender wrote.

A message Eigen places itself sets its received time on purpose. A copy keeps its source's. An `.eml` import takes the date the topmost `Received:` header ends in (after its last `;`), the last server's stamp, else its `Date:`, else now, and skips a value in the future or before 1970 (`Mail.messageImport`), so an old message lands among the mail of its day. A draft's received time is its last save, and a send keeps it, since the move to Sent is a rename. The demo seeder delivers each thread at its story time.

## A draft's `.eml` is its only copy

Every save, an auto-save included, rebuilds the whole `.eml`. So nothing beside the file has to be merged on a read, and each save reaches a mail client as a new message ([IMAP.md § A filename carries the id, the size and the flags](IMAP.md#a-filename-carries-the-id-the-size-and-the-flags)). That has a cost: a client with the draft open refetches the whole body for each new UID, which it sees once per sync, not once per save. The request is the whole draft: a field it leaves out is cleared, and only the attachments live on the server alone, named by the keep list. A save takes about 27 ms at 5 MiB and 100 ms at 25 MiB, and blocks the event loop for about 40 ms at worst. How a save survives a crash: [IMAP.md § The files are the truth](IMAP.md#the-files-are-the-truth-because-dovecot-writes-them-too). A second tab's save overwrites the first. Within one composer saves run one at a time, the closing one included, because each needs the answer before it: the draft's id, and which staged uploads it embedded and cleaned up.

The composer saves 2.5 s after the last edit and once more when it closes, but a closed or reloaded tab runs no closing save. A `keepalive` request outlives the page only up to 64 KB, and a draft can pass that, such as a quoted reply or a long mail. So `useDraft` has the router's `useBlocker` ask before the tab unloads while an edit has not reached the server, a save in flight included; an in-app navigation is never blocked, since it runs the closing save.

The file holds what never goes out too. The Bcc stays because `createEmlContent` sets `keepBcc` on the node it compiles. An outgoing message is built by the mailer from its fields, so the Bcc stays off the wire, and the Sent copy, being the moved draft, keeps it, as a mail client's Sent folder does. The message a reply answers is an `X-Eigen-Replied-To` header. It can't be derived from `In-Reply-To`, because the index has no Message-ID column to find the original by.

The Drive links sit in the HTML as one block, where a send places its pills:

```
<!--eigen-refs:BASE64URL-OF-JSON--><div>…the pills…</div><!--/eigen-refs-->
```

The JSON is the `AttachmentReference[]`, in base64url because a file name may hold `--`, which ends an HTML comment. A mail client shows the pills as links and keeps them when it re-saves or sends the draft. The plain-text part holds no links, and a send appends them.

Only the read of a message with the draft flag takes the block out, in `cutDraftReferences` (`reference-links.ts`), which hands the clean HTML and the references to the composer. An IMAP client or a mail moved into Drafts can write this block, so the read treats it as input: it searches with `indexOf`, never a regex that could backtrack, checks the type of every field of every reference and the `MAX_SEND_REFERENCES` cap, and takes the last block, since a body may quote another. Each reference's owner, mount and id must also pass `isSafePathSegment`, because a pill's link and the composer's chip build a URL from them, and `..` as a segment climbs out of the app. Anything else, malformed, over the cap, with an unsafe id or with no markers, leaves the HTML as it is with no references and no throw, so the pills stay plain links. The read runs before the sanitize, which drops comments, and a draft reads sanitized like any message. The Sent copy keeps the comment, which is invisible, and reads with its pills.

A send from Eigen builds its copies from the clean HTML with fresh pills, so the marker never leaves that way. An IMAP client's own send carries the comment to its recipients, because the client sends the HTML it was given. An empty text part is written as one space, because the composer library would leave it out and the parser would then derive the text from the HTML, pills included.

An IMAP client that edits a draft saves a new message and removes the old, and the row under the old id goes. What happens next depends on how the composer holding that draft was opened:

- Not opened from Drafts, such as a reply or a new message still in its compose session: the next auto-save writes the old id again. So there are two drafts and neither's text is lost. The Eigen copy keeps its references but not its attachments, whose bytes went with the old file, and the client's copy keeps both.
- Opened from Drafts and left idle: the pane says the message is gone, and one draft remains.

So a save naming an id with no row neither throws nor loses text (`mail-draft-file.test.ts`).

A save naming a message that is no longer a draft answers 409, under the same lock as the write, so a stale tab can't pull a sent message back into Drafts and a send replayed after the first finished can't mail twice; two sends at once both mail. A send's move to Sent clears the draft flag in the same rename, under that lock, so a save queued behind it gets the 409 too. A draft in Trash still saves and lands in Drafts, because the composer opens one. The composer stops saving after a 409, but `dispatchSend` calls `enableSaves` after any rejected send. So in a tab left open after a send, the first auto-save toasts once, and then a failed Send and the next edit each toast.

A part is always written as an attachment, in the draft's file and in an outgoing mail. The composer library marks a `message/*` part inline by default, and the parser draws an inline message into the body, its inner Bcc included.

A save's and a send's answer name each part and its size and carry none of its bytes, as a read does: `messageSend` needs the bytes to send, so they are blanked at the public answers. As JSON the bytes of a 25 MiB part are 89 MiB, about 900 ms on the event loop, and the browser's query cache would keep them.

The keep list names a part by its filename and size, the identity `mergeServerAttachments` already gives a chip. A position would change once a save drops a part, so a second tab's stale position would drop the next part too. Two parts with one name and size are as many parts as the list names them. Which of them stays doesn't matter when their bytes are identical. With different bytes, removing one can keep the other, so the two can swap. An `.ics` part is an ordinary attachment to the composer and the draft save, which never ask a part's type.

The client chooses a draft's id, and that id names a file. So the domain answers 400 to an id `isSafePathSegment` refuses. It never maps one onto a safe name, because two mapped ids would collide on one file.

## The composer is seeded in TipTap's own form

The composer seeds its HTML the way TipTap writes it: an empty paragraph is `<p><br></p>` (`EMPTY_PARA` in `use-draft.ts`), never a bare `<br>` between blocks. Otherwise TipTap's first normalization reads as an edit, and `useDraft` auto-saves a draft the user never touched. The plain text works the same way: `plainSignature` mirrors how `getText()` joins blocks, so a new block type in the LightEditor goes into it too. A reply or forward opens on one empty paragraph above its quote, where the user types (`initFields`). `formatReplyQuote` writes only the "On … wrote:" line and the blockquote, so a reply's own text sits one paragraph above that line, in the composer and in the demo seed alike.

## The open message and the composer share one detail column

The reader and the composer sit in one `DetailColumn` beside the list, the page's `ListDetailLayout`, and `useMailDetail` opens and closes it through `useDetailHistory` over `?mailId=` and `?mode=compose`, so X, Esc, `u` and the close after an archive, a delete or a send all go back on the entry a row click or a Compose pushed and keep `?q=`. An archive, move or delete of a batch from the list closes the detail only when the open message is among the emails that went. The detail is a message id or a compose prefill (`MailDetail`), and the composer counts as open, so a message clicked from a composer replaces its entry and so does a Compose, Reply or Forward over an open message: a push would leave the one before behind it, and X would go back into it. The sidebar's Compose, the `c` key, Reply and Forward all open through it. Every entry it writes carries its own `prefillDraft`, `forwardedParts` and `composeSessionKey`: a compose entry a fresh session key, which remounts any open composer, and a message or the list none, so a prefill never rides along into the next entry.

Mail's bar keeps the layout it had before the detail column, the owner's ruling (26 Nov 2026): `EmailDetailToolbar` and `EmailDraftToolbar` each fill the bar with a `Toolbar`, so the reader's archive, spam and delete and the composer's Send and attach start at the left, and the rest sits at the right before the X. `DetailColumn`'s actions group grows to fill the bar and packs its children at the right, so this needs no prop, and every other host's actions still sit at the right.

## A forward carries the original's parts through the browser

Forward attaches every part the reader shows as a chip (`isListedFile`), an inline `cid:` image and a calendar file included, since the quote carries no images. A part has no Drive path, so `useAttachMailPart` fetches it from its download route and uploads it to the draft's upload route, the way an import reads a mail part. From there it is a staged upload like a file the user picked: the same chip, the same removal, the same send. The bytes cross the network twice, and a part over the user's mail upload limit is toasted and left out. An inline image goes out as a plain attachment, without its `Content-ID`.

The forwarded chips are prefill, like the quoted body (`add-prefill-attachment` in `useDraft`), so a forward the user leaves saves no draft. A chip that lands after the user edited, or after a save gave the draft an id, is an edit, and the next save embeds it. The parts ride in history state, which survives a reload. They leave it (`handleForwardedPartsSaved`) only once the draft has an id and no forwarded chip still holds a `tempId`, so a save holds them all. The first save can run while a part still uploads, so its URL rewrite (`handleDraftIdAssigned`) keeps them, and a reload before the next save attaches them again. A composer that opens on a saved draft attaches none.

## Delivery attempts every copy and retries none

`messageSend` saves the draft and hands each copy to `sendMail` (`lib/mailer/mailer.ts`). That save pins From to the account, so a crafted draft can't send as anyone else. The route needs hosted mail, so user mail leaves through the bundled Postfix ([SERVER-SETTINGS.md § Hosted mail and the relay are environment, not settings](SERVER-SETTINGS.md#hosted-mail-and-the-relay-are-environment-not-settings)).

`sendMail` returns `false` instead of throwing, so the loop tries every copy. If any is accepted, the draft moves to Sent and the response lists `failedRecipients`. If all fail, the route answers 500. Nothing retries, because a retry would deliver the accepted copies twice.

The outbound side lives in its own folder, `apps/api/src/lib/mailer/`: `sendMail`, the HTML shell every system email wears (`mail-template.ts`) and the share, access-request, invite and sign-in emails (`mail-composers.ts`). Auth, Drive, Calendar and the routes send through it, so it imports only config and `core`, never `mail`, `drive` or `home`. One such import would close an import loop.

A system email that starts from a stored reference, such as a share mail or an assignment mail, mails a member at the address `resolveReference` gives now, and an outside address as it is. A former member and a stored address on a member domain get no mail, because that mailbox may be someone else's now ([ACL.md](ACL.md), [COMMENTS.md](COMMENTS.md)). An address a person types as a recipient is not a stored reference, and the send takes it as it is. The send asks `isMemberDomainAddress` to pick the copies and their links: a member's copy has bare links, also for a member on a sign-in provider's domain, and only someone who can only be a guest gets a copy of their own with `?email=` links. Whether this server keeps an address's mailbox is `isHostedAddress`'s question, which checks only the mail domain.

A reply names the message it answers (`repliedToId`), and once a copy is accepted that message gets the `R` flag, which IMAP clients show as answered and the list row as a reply arrow (`isReplied`). A failure to set it is logged and the send still succeeds, for the same reason. The draft's file keeps the id and a read hands it back to the composer, so a reply sent later from Drafts marks its original too. The header is read off a file, so it can name anything: an id with no row marks nothing.

## A send with links splits per external recipient

`canonicalizeRecipients` is the one recipient set, for delivery and for grants. It flattens address groups and dedupes with To over Cc over Bcc. It asks only for an `@`, so `@localhost` still sends. The route schema caps the linked documents (`MAX_SEND_REFERENCES`) before any save, because a save renders a pill per link, and the read of a draft's block caps what another program wrote.

When a mail links documents and has external recipients, internal recipients share one bare copy. Each external recipient gets a copy whose links carry `?email=<address>`, which lands them on the guest login with the address filled in ([GUEST-ACCESS.md](GUEST-ACCESS.md)). Each copy has its own SMTP envelope, so a personalized link can't reach the wrong person. Every copy resends the attachments, so past `MAX_PERSONALISED_SEND_BYTES` (20 MB of externals times attachment bytes) everyone gets the bare copy, whose links still work.

## Submission is held to the login's own address

The app sends to `postfix:25` without authenticating. External clients submit on 587 and 465, where a login may only send as its own address (`docker/postfix/sender_login.regexp`). There are no aliases, so login and sender are one string. The empty sender `MAIL FROM:<>` is exempt, because read receipts and vacation replies must use it (RFC 3834). A `-o` value in `master.cf` can't hold an `inline:{}` map, so a submission service's map ships as a `regexp:` file, as `null_sender.regexp` does.

Port 25 relays without a login only for `mynetworks`: loopback and the `eigen` bridge subnet minus its gateway (`docker/postfix/entrypoint.sh`). Some clients of a published port reach Postfix from that gateway: the host itself, every client under Docker Desktop, and every client under rootless Docker with its default `builtin` port driver. Trusting the gateway would make Postfix an open relay for all of them. OpenDKIM's `InternalHosts` leaves it out too, or it would sign their forged mail from our domain. A program on the host submits on 587 with a login, like any other client.

The entrypoint learns the gateway from the container's default route, and only when that route leaves through the subnet's interface. An override that attaches Postfix to a second network whose default route wins would otherwise exclude that network's gateway and trust ours again. Then the gateway is unknown, so Postfix trusts loopback only and warns, and outbound mail stops until the `eigen` network carries the default route. [SELF-HOSTING.md](SELF-HOSTING.md#docker-composeoverrideyml) says which networks win it.

Password guessing meets three layers:

- The API counts failures per address and per client IP in a 15-minute window (`protocol-rate-limit.ts`). A valid app password is checked first, so a full bucket never locks one out.
- Postfix allows 20 AUTH attempts per client IP a minute on the submission ports, since a real client authenticates about once per message. It also allows 60 messages a minute per client IP on each submission port, counting MAIL FROM, and answers the 61st with a 450, so a burst is delayed and retried rather than lost, while one client IP cannot push thousands a minute. The limit counts per client IP, not per login, so a stolen login used from many addresses gets 60 a minute from each. Both limits hold for every client: the submission services empty `smtpd_client_event_limit_exceptions`, whose default `$mynetworks` would exempt the bridge, and nothing internal submits there. It hangs up after 5 errors in a session. Port 25 keeps the default, where a rejected recipient should not end the session.
- fail2ban (`docker/fail2ban/`, opt-in) bans in the `DOCKER-USER` chain, because Docker's published ports never pass `INPUT`.

The mail ports are published on IPv4 only (`0.0.0.0:25:25` in `docker-compose.yml`, and likewise 465, 587 and 993). The `eigen` network has no IPv6, so Docker's userland proxy, on by default, would forward every IPv6 client from the gateway's one address. They would share one per-IP AUTH budget, one failure bucket in the API and one set of port 25 connection slots, so one IPv6 attacker could lock every IPv6 user out of signing in, or hold port 25. Published on IPv4 only, the ports refuse an IPv6 connection, and a sending server or mail app falls back to the A record. IPv6 on the `eigen` network would bring IPv6 mail back with real client addresses ([ROADMAP-POST-1.md](ROADMAP-POST-1.md)). Rootless Docker keeps client addresses with the `slirp4netns` network and port driver together, or with pasta and the `implicit` port driver; with its default `builtin` driver every client shares the gateway's limits, IPv4 too.

`docker/postfix/queue-monitor.sh` reports a growing queue, and the org owner gets a notification, because an email would wait in that queue. `docker/test-mail-hardening.sh` probes all of this.

## A send grants access only when the sender says so

A send can grant its recipients read access to the documents it links, so the `?email=` link opens. The composer checks each link through the drive `access-check` route and asks once per send, in `ShareAndSendDialog`, whenever there is something to grant or to say.

The send carries `grantAccessRefIds`, so one send can share some documents and not others. `grantAccessForReferences` runs after the demo check and before the first copy, so a rejected send touches no ACL and every grant exists before a recipient clicks. It checks every link before writing any, judging chats by the resolved path type, never the client's `driveType`, and refuses the send with a 403 when a link it is asked to grant is one the sender may not share: that needs write held by name, as any sharing change does ([ACL.md § Re-Share Prevention](ACL.md#re-share-prevention)). A recipient who can already read gets no ACL entry, and a share-registry entry, sourced from the path owner, only if closed signup would otherwise keep them out. Only To and Cc are granted, because an ACL entry would show a Bcc recipient to every reader. The recipients are addresses, so the grant is a border: a member's address becomes their id, and an own-domain address no member holds gets no entry. The grants pass `suppressShareEmail: 'all'`, since the user's own mail is the invite. They are never rolled back, and a retry is idempotent.

## A draft's message and parts are never stored, and any other revalidates by its id

Every part route answers through `answerMailPart`, and the `.eml` download through `answerMailMessage` (`serve-mail-part.ts`). Neither URL carries a version stamp, and a draft save rewrites a message under its id, so a draft's part and its `.eml` download answer `no-store` with no ETag. Only a draft save writes new bytes under an existing id: a flag change renames the file and a move keeps its name. So any other part is `private, no-cache` with the ETag `"id-index"`, and any other `.eml` download the same with `"id"`, and a match is a 304 before the `.eml` is read. Neither is kept with a `max-age`, so on a shared computer a browser never serves one after sign-out without the server's ownership check. A preview route adds its renderer's format tag, so a fix to the renderer is never answered with a 304. A message an IMAP client marks `\Draft`, which the user then edits and sends, keeps its old parts in that user's browser cache, accepted as rare.

Nothing caches a parse. Every part request reads and parses the whole `.eml`, about 5 ms at 2.5 MiB and 30 ms at the 25 MiB size limit, so each range request of a seeked video pays one parse. Opening a message sends no part requests, because the reader's parse inlines its `cid:` images.

The preview routes feed Drive's bytes-in renderers, so the quick look draws a mail part like a Drive file ([PREVIEWS.md](PREVIEWS.md)). They gate on `getBytesTextPreviewMode`, never `getTextPreviewMode`: the sender writes the mime, so a part can't pass as an Eigen document. The routes sit two segments past the index, so a part named `text` can't shadow one. `MessageView` draws the header and body for the reader and the `.eml` quick look alike, so a saved message reads as the message it was.

## Mail only arrives from the local MTA

`POST /mail/deliver/:to` is unauthenticated but `requireLocalhost`, for Postfix. It appends the bytes to the INBOX and scans them for iMIP ([CALENDAR.md § Inbound iMIP](CALENDAR.md#inbound-imip-acts-only-on-a-sender-our-own-mta-verified)). Mail to `postmaster`, `abuse` or `noreply` (`isRoleAddress`) goes to every org admin, so DMARC reports and bounces reach a human. No account and no guest can claim those addresses.

Postfix pipes each message through `docker/postfix/eigen-deliver`, which turns the answer into an exit code: a 404 bounces at once (67, `EX_NOUSER`), a 400 or 413 fails for good (65), and anything else defers, so Postfix tries again later (75). A guest has an account but no mailbox. Mail to a guest's address on one of the server's domains reaches `GuestHome`, whose `mail` getter answers 404, so the sender gets a bounce straight away.

`requireLocalhost` (`lib/auth/access.ts`) admits a direct caller from loopback or `TRUSTED_NETWORKS`, the `eigen` subnet compose passes, and refuses any request Caddy proxied. It leaves out the subnet's gateway, which it reads from the default route once, on first use, the way the Postfix entrypoint does at startup (`lib/auth/trusted-networks.ts`). A user on the host reaches the API from that gateway, and could otherwise post mail with a forged `Authentication-Results`, ask `/internal/auth/verify` about a password for any client IP, or raise a queue alert. When a second network's default route wins, the gateway is unknown and the API stops trusting the subnet, as Postfix does: Dovecot's sign-ins are refused and Postfix defers inbound mail. Without a route table, on macOS, nothing is left out.

An imported `.eml` is not an [arrival](IMAP.md#only-a-delivered-message-is-new-mail). It lands unread, and no notification shows a stranger's name for the user's own action. It never runs iMIP: the file has no DKIM verdict this server recorded, so an invitation inside it can't touch the calendar.

## rspamd scores only what other servers send on port 25

rspamd, a spam filter in its own container (`docker/rspamd/`), runs with Valkey in the `spam` Compose profile, which setup adds to `mail` unless the operator answers no; without it, the Postfix entrypoint sets `smtpd_milters` to OpenDKIM alone. It runs as a Postfix milter, a filter Postfix calls for each message, on port 25, where mail from other servers arrives. Postfix reaches it on a socket in the `rspamd-milter` volume, which only the two mount. The submission services take OpenDKIM only (`$dkim_milters` in `master.cf.template`), so a login's mail is never scored. The API's mail also arrives on port 25, from the `eigen` subnet, and a client map the Postfix entrypoint writes (`smtpd_milter_maps`) gives the subnet OpenDKIM alone, so the app's sends never depend on rspamd. That holds while Postfix knows the subnet's gateway; without it the map is empty, and rspamd scores the API's mail too, as Postfix then trusts loopback only ([§ Submission is held to the login's own address](#submission-is-held-to-the-logins-own-address)). Greylisting and SMTP-time rejection are off, the GTUBE test string's rejection included: a first message delayed by minutes reads as lost mail on a small server, and a rejected false positive is never stored, so it can neither be rescued nor teach the filter. rspamd resolves through Unbound, like Postfix, because the DNS blocklists don't answer public resolvers.

## The Docker gateway is scored without its address

A client of a published port can arrive from the subnet's gateway. Under Docker Desktop, and rootless Docker with its default `builtin` port driver, every sender does ([§ Submission is held to the login's own address](#submission-is-held-to-the-logins-own-address)). The client map leaves the gateway out of the subnet, as `mynetworks` does, so its mail is scored, never exempt. Since it is the only mail from the subnet rspamd sees, rspamd's settings rule for the subnet turns off the checks that read the sender's address (SPF, the IP blocklists, the hostname checks) and keeps the content and DKIM checks. Accepted: behind the gateway, a sender whose DMARC passes only through SPF fails DMARC and scores higher. Reopen if such senders land in Junk once mail is routed on the verdict. rspamd treats only loopback as local (`override.d/options.inc`): its default holds every private range, so a sender from a LAN or VPN that reaches a published port would skip the checks of where mail came from, and in `local.d` rspamd adds to that list rather than replace it.

## Only rspamd writes the spam verdict

The verdict is `X-Eigen-Spam: Yes`, which rspamd adds at its `add_header` score. Postfix's `header_checks` strip every inbound copy, a space before the colon included, before cleanup calls the milters, so a sender cannot write it, whether rspamd runs or not. They apply to the message's own headers only: an attached message keeps its headers, and with them its DKIM signature. The API files every arriving message in the INBOX whatever the header says; routing on it is the spam filter's [ROADMAP row](ROADMAP.md). The informational `X-Spam-Status` and `X-Spamd-Result` are for tuning by hand. rspamd adds no `Authentication-Results`, since iMIP reads the topmost one with our authserv-id, and a second one would change which it reads ([CALENDAR.md § Inbound iMIP acts only on a sender our own MTA verified](CALENDAR.md#inbound-imip-acts-only-on-a-sender-our-own-mta-verified)).

## A dead or hung rspamd costs seconds, never mail

Postfix's default milter timeouts, 30 s to connect and per command and 300 s for the content, would hold every port 25 session for minutes behind a hung rspamd. So rspamd's entry in `main.cf.template` has 5 s, 10 s and 30 s and `default_action=accept`: Postfix waits at most those, then takes the message unscored. The milter scans each message itself: a separate scanner behind it would, while down, have the milter answer try again later, and every message on port 25 would wait for the sender's next try. When OpenDKIM fails to start, the entrypoint empties `dkim_milters` alone, and rspamd keeps scoring.

## Only rspamd's controller is on the network, behind a password

The controller is rspamd's learn API and web UI, reached on the Docker network or through an SSH tunnel, never through Caddy. It takes `RSPAMD_PASSWORD`, which `./eigen setup` makes once and keeps and an update adds to an older install's `.env.production`; rspamd's entrypoint refuses to start without it. rspamd reads it from its environment, since a hash made at start would put it on a command line the host's process list shows. Nothing else of rspamd's is on the network: the milter is a socket only Postfix shares, and rspamd runs no other scanner. A milter or scanner on the network would scan and learn from whatever a client sent it, under a client address of the client's choosing. No client can name a file for rspamd to read either: the controller has `allow_file_and_shm_inputs` off, and the milter's socket, where rspamd always allows it, is Postfix's alone.

## What rspamd learns lives in Valkey, outside backups

rspamd keeps its statistics, its learn cache and its history of recent mail in a Redis-compatible store, since its own SQLite backend is deprecated. The store is Valkey, the BSD-licensed fork of Redis 7.2, in its own container: Redis 7.4 and later is under licenses that are not open source. Valkey joins no network and listens on a socket in the `valkey-socket` volume, which only rspamd also mounts, so neither another container nor a user on the host reaches it. Its data is on the named volume `valkey-data`, not in `data/`, since a copy of a running Valkey's files can be broken, and a backup holds only what the API can read ([BACKUP.md § An archive holds what the API can read](BACKUP.md#an-archive-holds-what-the-api-can-read)). Losing it means learning again, not losing mail. rspamd's expiry pass lets learned tokens that tell little go, after at most 100 days, and keeps the telling ones, so Valkey also has a 256 MB cap past which it drops what was used least recently: mail from outside cannot grow it for ever, and rspamd learns on.

## Autolearn takes only clear cases

Nothing in Eigen teaches rspamd yet, so it learns spam and ham, wanted mail, from its own sure verdicts (`local.d/classifier-bayes.conf`), and its statistics score only after 200 learns per class. With rejection off, rspamd never calls a message spam outright, so spam is learned from junk at 12, twice the `add_header` score. Ham is learned at -0.5 or below: signed mail whose DMARC passes can reach that, since a DMARC pass alone is -0.5, and mail without such proof rarely does. Accepted: a DMARC pass proves who owns a domain, not that its mail is wanted, so a sender with a domain of their own can teach their mail as ham; it is rspamd's own example threshold, and the balance check limits how much one class can outgrow the other. Reopen if spam from such domains is learned as ham once mail is routed on the verdict.

## rspamd asks rspamd.com whether a message is known spam

rspamd's default `fuzzy_check` sends hashes of an inbound message's parts of 1 KB and more, encrypted, to rspamd.com's public fuzzy storage and asks whether they are known spam. It stays on because it catches bulk spam other servers have already seen, which a small server's own statistics take months to learn. It only asks, and stores nothing there, and the message itself never leaves the server. The DNS blocklists, through Unbound, likewise learn the sending server's address and the domains a message links to. Accepted: Eigen has no setting to turn it off. Reopen if a self-hoster must keep even these hashes in.

## See also

- [IMAP.md](IMAP.md): Maildir layout, the sync engine, watchers, Dovecot
- [ACL.md](ACL.md) and [GUEST-ACCESS.md](GUEST-ACCESS.md): what a grant writes
- [MEDIA-REFERENCES.md](MEDIA-REFERENCES.md): the link pills a draft carries
