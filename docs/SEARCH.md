# Search

> **TLDR:** Full-text search is SQLite FTS5 inside each domain's own database, with no search service: `emails_fts` in `mail.db`, and `paths_fts` (names) plus `paths_content_fts` (bodies) in every mount's `metadata.db`. One route, `GET /search/:ownerId`, fans out and returns `{ mail, file }`. Three things are not obvious from the code: a `bm25()` score is never compared across two indexes, so a file hit carries how it matched, and the final list goes by that and then by recency; the `contentDirty` bit on `paths` is the reindex queue; and a document's body comes from the same readers export and preview use. Calendar events and contacts have no index. Finding a match inside the open document is [IN_DOCUMENT_SEARCH.md](IN_DOCUMENT_SEARCH.md).

Search answers "which mail or file holds this term". Two places ask it. The ⌘K command palette shows mail and file hits as you type ([COMMAND-PALETTE.md](COMMAND-PALETTE.md)), and the mail app's search box shows mail hits from the account on screen, the user's own or a team's. The palette's mail hits come from the user's own mailbox or, in the Mail app, from the account on screen. Its file hits come from the user's own Home: the files in their Drive mounts and their teams' drives, which the home relay reads in each team's Home ([SCALABILITY.md](SCALABILITY.md)).

A body index needs plain text. So docs, sheets, slides and drawings are read through the document content layer ([DOCUMENT-CONTENT-LAYER.md](DOCUMENT-CONTENT-LAYER.md)) in a background transform process ([DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md)). The client caches results for a short time and drops them on the SSE events that can change a hit ([SSE.md](SSE.md)).

## Each index lives in the database it indexes

Every FTS5 table is an external-content table over its source (`content='<source>'`) with three `AFTER INSERT / DELETE / UPDATE` triggers. The triggers write the index in the same transaction as the source row, so the index can't drift from it, and deleting a scope (a mount, the mail directory) takes its index along. Creating an index is an ordinary migration that ends with `INSERT INTO <fts> SELECT … FROM <source>`, the backfill for existing rows: `mail.db` v3 in `apps/api/src/lib/mail/db-config.ts`, `metadata.db` v2 (names) and v6 (bodies) in `apps/api/src/lib/mount/db-config.ts`.

Contacts have no index. The palette caches them and filters on the client.

**Every list that finds a person or a team as you type asks one rule, `textMatcher` (`packages/lib/src/types/search.ts`)**, such as Contacts, an address field, a chat's @-mention and Admin's lists. It finds the typed text anywhere in the name or the address, blind to case and to accents on Latin, Greek and Cyrillic letters, so `петр` finds `Пётр`. The full-text indexes fold Latin letters only, since that is what `unicode61` does, and so does an exact file name ([§ Inside one mount](#inside-one-mount-a-name-match-outranks-a-body-match)): there a wrong hit takes the first place, where in a list of people it is one more row. The marks of other scripts always count, because `バ` and `パ` are two letters.

## Query text becomes prefix phrases

FTS5 reads punctuation as operators, so raw input never reaches `MATCH`. `sanitizeFtsQuery` (`apps/api/src/lib/core/fts.ts`) turns every run of non-letters and non-digits into a space, phrase-quotes each token and appends a prefix wildcard: `q3 budget!` becomes `"q3"* "budget"*`. The text is put in composed Unicode (NFC) first. In decomposed form an accent is a character of its own and no letter, so the split would cut a word such as `résumé` in pieces. Mail, drive and comment search all go through it.

## A search ranks ids first and hydrates them after

Every search runs in two passes. Pass 1 picks the ids: for files it is raw SQL over the two indexes, and for mail it sorts by date. Pass 2 selects those ids again through Drizzle and puts the rows back in order. For files the split exists because a raw `sql` result gets no Drizzle column conversion, so a `mode: 'timestamp'` column would not come back as a `Date`. For mail it keeps the bodies of messages that don't make the cut unread.

## Mail matches the whole body, a draft only its preview

`emails_fts` covers the subject, the sender and recipient columns and `textShort`, tokenized `porter unicode61`. Received mail stores its whole plain text in `textShort`. The list view cuts it to `MAIL_PREVIEW_MAX_LENGTH` (200) at the response, so search still matches the full body. A draft save writes `textShort` already cut to 200 characters, so a draft is found only by its opening. The UPDATE trigger has no column gate, because a draft save rewrites several indexed columns at once.

## A mail search keeps the newest hits

`MailDB.searchMail` (`apps/api/src/lib/mail/maildb.ts`) puts every filter in the same `WHERE` as the FTS match, before the limit: `from` and `to` are a `LIKE` over the sender and recipient columns, `after` and `before` compare `receivedAt`, the time the list shows, and `hasAttachment` asks for the paperclip. That gives exact recall at any selectivity, with no over-fetched candidate pool. The newest hits make the cut, not the best matches: Mail lists them by date, so a cut on `bm25()` left recent messages out of a list that looked complete, and an older message is one `before:` away. The words are one more filter, `rowid IN (SELECT … MATCH …)`, which SQLite answers once. A join on the index let it start from the dates and run the word match again for every message in the range, which held the server for 33 s at 100,000 messages. `idx_emails_mailbox_receivedAt` answers a word or a date in one folder without a message's row, in about 10 ms. The other filters are not in that index and can read every row in the searched mailboxes.

`parseSearchFilters` (`packages/lib/src/core/search/`) reads the filters from the typed text for Mail's search box and the palette alike, so both take the same ones. A date is written year first, since 04/05/2026 is April to some readers and May to others, and what isn't a complete filter stays a word. The browser sends the start of that day as Unix seconds, because only it knows where the reader is.

Trash and Junk are left out unless the caller names a mailbox. `Mail.search` (`apps/api/src/lib/mail/mail-domain.ts`) canonicalizes the name first, because the filter compares the stored value exactly. One search names one mailbox, never a list: a folder's name can hold a comma, also where nobody sees it, since `台北` is stored as `&U,BTFw-`.

## Inside one mount, a name match outranks a body match

`searchPaths` (`apps/api/src/lib/mount/search-index.ts`) queries `paths_fts` for names and `paths_content_fts` for bodies, and gives each file its best match: `exact`, the whole name, then `exact-stem`, the name without its extension, then `name`, a part of it, then `body`, only the text. The cut to the limit goes in that order, so a file whose name matches always makes it before one that matched only on its body.

**A name is exact when it holds the typed words and nothing else.** For `exactNameMatch` (`packages/lib/src/types/search.ts`), case, punctuation and accents on Latin letters don't count. The extension may be left out, so `q4 budget` finds `Q4_Budget.xlsx` before a newer `Q4 budget draft`, but that is the weaker `exact-stem`. With one kind for both, a newer `budget.txt.bak` came before `budget.txt` for someone who typed `budget.txt`. An Eigen document shows without its extension, so its title alone is its whole name. Digits alone after the last dot are part of the name, so `plan 1` doesn't match `Plan 1.2` that way. A mark on any other letter does count, because it makes another word, such as `バス` (bus) and `パス` (pass). The index also stems, so it finds `Meets.txt` for `meeting`, but that is not the exact name. SQLite can't answer that, so the name query has no limit and every name hit is compared in JS. A cut on `bm25()` before that could drop the exact name when enough other names held the word more often.

Names that match equally well go newest first. The bodies are still cut by `bm25()` in the SQL, so a file that is all about the word isn't lost to newer ones that mention it once.

Both passes skip trashed rows and the mount root. Both also skip every path inside an Eigen container, such as its `data.db`, embedded media and comment chats, by the `inDocument` column of `paths` ([STORAGE.md](STORAGE.md#each-row-knows-whether-it-is-inside-a-document)). `getPathsByMimeType` skips the same rows, so search and the Drive UI hide the same ones. It reads a type prefix as a range of `idx_paths_mimeType`, from the prefix up to the prefix and U+10FFFF, so it costs the rows of that type; a `LIKE` read every row of the mount. The range compares bytes, so it relies on every stored type being lowercase: uploads store it so since 0.4.5, and metadata.db v14 lowercased the older ones.

The `paths_fts` UPDATE trigger fires only when the name changes, so the frequent writes (size, hash, thumbnail, trash, ACL) never churn the FTS shadow tables.

## Across mounts and homes, files go by how they matched

A `bm25()` score is comparable only within one index, so two mounts can't be merged by it. How a file matched means the same in every index. So each hit is a `FileHit`, the path with its match, and `mergeHits` (`apps/api/src/lib/mount/search-index.ts`) sorts every list by match, then by `updatedAt`, and only then cuts to the limit. `searchPaths` ends with it, and `Drive.search` (`apps/api/src/lib/drive/drive.ts`) merges the mounts with it. With a sort by date alone, a recent file that only mentions the word would push out the file with that exact name.

`teams=1` goes through `aggregateFileSearch` (`lib/drive/aggregate.ts`), which asks each of the caller's team homes through the home relay's `getFromHomes` (`'drive:search'`), and merges their hits with `mergeHits` again. Each home answers with the full limit, so the best hits of all homes compete before the cut. A team home that fails to answer, or does not open within the relay's deadline, is left out. Items other users shared into the home are not searched.

## Body text lives in its own table

`path_content(pathId, body)` holds the extracted text and `paths_content_fts` indexes it. The body is not a column on `paths`, because every folder listing reads that row. An `AFTER DELETE ON paths` trigger removes the content row with its path.

## Documents are extracted by the readers export and preview use

`extractText` (`apps/api/src/lib/search/extract-text.ts`) picks its branch by container type, and uses the mime only for a real container, because an upload's `mimeType` is whatever the caller sent.

- Docs, sheets, slides and drawings extract in the document-transform process at background priority, under its 30 s deadline ([DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md)). One too large for the transform's memory, or too slow for its deadline, indexes as an empty body, so it isn't extracted again on every drain. `extract-render.ts` runs the `*FromDoc` readers of the [document content layer](DOCUMENT-CONTENT-LAYER.md), so search's idea of a document's text can't drift from what export and preview show, and a heavy extract never blocks the event loop. A sheet indexes its stored display values, with no recalc, and after them each chart's titles, series names and inline categories, as a canvas chart indexes. A doc indexes its footnotes' text where each note stands, as Google's search finds it, and a figure's or a chart's caption and a chart's titles, series and categories, which the doc's find bar does not match ([IN_DOCUMENT_SEARCH.md](IN_DOCUMENT_SEARCH.md#each-surface-searches-its-own-model)).
- Slides and drawings share one collector, `collectCanvasText`. It walks each element kind's `searchText` in `sceneReadingOrder`, the order the find bar's `searchScene` uses, so the index and the find bar agree on what a canvas says.
- Stickies and chat are light reads on the main thread: card and column text, and the newest chat messages. A card's description is indexed without its HTML tags; a board indexed before that keeps them in its body until its next edit. A chat indexes what a bystander reads: an emote as its sentence, a mention as the person's name, never a member's address, and no whispers ([CHAT.md](CHAT.md#emotes-are-stored-as-keys-and-phrased-per-viewer)).
- A plain-text or code file qualifies through `isSearchableTextFile`. Its first 100 KB come through `mount.readBytes` with a limit, so a huge file is never read whole. An `.ics` indexes its raw text too.

Each body is capped at `CONTENT_INDEX_MAX_BYTES` (`search/limits.ts`, about 100 KB), so one huge file can't dominate the index. The transform's collectors, a chat, a board and a .vcf cut to that UTF-8 byte budget at a code-point boundary (`appendCapped`). A plain text file's bytes are decoded without the character the cut splits. The preview renderers and the export pipeline are not reused: the first emits capped HTML, the second embeds media and can densify a sparse sheet.

## A .vcf indexes its cards, an .eml nothing

A `.vcf` is mostly base64 photo, and a name folded across lines isn't there to match. So `extractVCardText` runs the vCard preview job ([PREVIEWS.md](PREVIEWS.md#a-vcf-preview-never-fetches-a-photo)) and indexes each card's name, emails, company and job title. It inherits that job's limits. A file over `VCARD_MAX_BYTES`, or one the decoder refuses, indexes as empty instead of staying dirty for every later drain, and cards past `VCARD_PREVIEW_MAX_CARDS` are not indexed.

It runs the job itself rather than reading through `getVCardPreview`, which answers a build that crashed or timed out as no preview. Indexed as nothing, such a file would stay out of search until its next write. The job's own error leaves the file dirty instead, so a later drain tries again. The price is that an uploaded `.vcf` builds its cards twice: once on the drain, once on first view.

An `.eml` is not searchable under any of its mimes. Its raw body is headers, boundaries and base64, and what a reader sees of it is the payload the quick look builds ([PREVIEWS.md](PREVIEWS.md#the-eml-payload-is-where-a-message-is-made-safe)).

## The dirty bit is the reindex queue

`paths.contentDirty` is the queue, with no side table and no staged copy: a reindex reads live state, and the bit folds many edits into one extract. The producers set it:

- a container's `data.db` sync, through the `onSync` callback in `mount/document-db.ts`. It fires for every storage backend, where a hook on the S3 upload queue would skip local mounts. `markContainerContentDirty` marks the parent container, and only for `data.db`, so a `comments.db` sync doesn't re-extract. The flush that stores a new document's empty schema marks nothing, because indexing that empty body would hold off the first real index by the cap.
- a plain-text or code file write, in `mount.ts`
- `copyPath`, because a byte-copied container fires no `onSync`
- the v6 migration, which marks every existing container and text file

A producer calls the queue's `kick()` after the write that sets the bit, since a drain kicked before it could find no dirty row.

Accepted: a document in a format that can never decode stays dirty, so every drain tries it again in a transform process. A failed extract is usually a passing one, so the queue can't tell the two apart. Reopen if such documents show up on real servers: index one as nothing, as a vCard the decoder refuses.

## The queue extracts a path at most once per two minutes

`ContentReindexQueue` (`apps/api/src/lib/mount/content-reindex-queue.ts`) is the read-side twin of the S3 `UploadQueue`: one drain loop per mount, batches of 100, and a timer set for when the earliest capped row comes due, with no process-wide poll. The loop gives the event loop a turn before each path, because a small text file on a local disk is read without a wait, and 1,000 of them in a row would hold up every other request. A path re-extracts at most once per `CONTENT_REINDEX_CAP_SECONDS` (120 s). The cap stops a long edit session or a busy chat from re-extracting a big body on every 30-second sync. Every kick reads the dirty rows that are due and, after the drain, the earliest one still waiting, and a bulk copy or upload kicks once per searchable file. Both reads go through a partial index of the untrashed dirty rows (`idx_paths_content_dirty`, `metadata.db` v13), so they cost what is queued, not the size of the mount, where a scan of `paths` made a bulk copy quadratic.

The drain clears the bit before it extracts, so a write that lands while the extract runs sets it again and the newer content re-extracts after the cap. A crash mid-extract, or a close that gives up on a hung extract, loses the bit, and that body stays stale in search until the next write. That is accepted, because no stored data is lost. A failed extract is logged with its cause and stack, a storage 503 included, sets the bit back and stamps `contentIndexedAt`, so a storage hiccup retries after the cap instead of dropping the file from body search. A refusal from the busy transform runner, which logs it itself, sets the bit back and stamps the row too, and it ends the pass: the runner would refuse the rest of the batch as well, so the queue drains again after the cap. A 410 is the exception: a document whose stored data is gone answers it on every open, so it indexes as empty and a version restore marks it dirty again ([STORAGE.md](STORAGE.md#a-gone-object-answers-410-an-outage-503)). Mount teardown aborts the in-flight read and waits for the extract with a bounded timeout. The drain sets the bit back at the abort without stamping the row, and the leftover dirty rows drain on the next mount open.

## The route is self-only and returns domain types

`GET /search/:ownerId` (`apps/api/src/routes/search.ts`) refuses guests and anyone but the owner, with one exception: for `sources=mail` alone it takes a team's id from a member, through the same `resolveMail` as the mail routes, so the Mail app's search box and its palette search the account on screen. `sources` narrows against the shared `SearchSource` union (`packages/lib/src/types/search.ts`), so the two ends can't drift. The response carries the canonical `EmailSummary` and `DrivePath`, so an app renders hits with its existing row components. No score and no match crosses the wire: the order of the list says it.

## The client caches per owner and events invalidate it

`useSearchQuery` (`packages/lib/src/core/search/`) caches for 30 s under keys that start with the owner, so `invalidateSearchOwner` drops them all. Text alone is searched from its second letter (`isSearchQueryEnabled`): one letter starts a word in nearly every message, so it costs the server the most and finds the least. A lone letter after another word still counts. The palette's mail and file providers each debounce and ask for their own source, and the file provider always passes `teams=1`.

Every mail SSE event invalidates search, and so does every Drive event that can change an indexed name: created, uploaded, deleted, renamed, trashed and restored. A move does not, because it changes neither the name nor the body. The content reindex emits no event: search is a live query over an eventually consistent index, so a push would buy nothing.

## Comment threads have their own index

Each container's `comments.db` carries `comments_fts`, served by the collab comments route rather than by `/search`. The find bar's palette section reads it ([IN_DOCUMENT_SEARCH.md](IN_DOCUMENT_SEARCH.md#comment-threads-are-searched-on-the-server)). What it indexes is in [COMMENTS.md](COMMENTS.md#search-reads-a-recomputed-tail-of-each-thread).

## What we could add next

- Calendar events could get an index in `calendar.db`, as mail has in `mail.db` ([ROADMAP.md](ROADMAP.md#packs-from-the-follow-the-money-checklist)).
- A room's whole chat history could be searchable, not only the newest part Drive indexes ([ROADMAP.md](ROADMAP.md#p2-finish-whats-already-started)).
- Paths other users shared into the home could be searched too ([ROADMAP.md](ROADMAP.md#p2-finish-whats-already-started)).

## See also

- [DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md): the transform process, its deadlines and the background quota
- [PREVIEWS.md](PREVIEWS.md): the vCard job the `.vcf` extract reuses
- [HELP-CENTER.md](HELP-CENTER.md): the palette's help search, which runs on the client
