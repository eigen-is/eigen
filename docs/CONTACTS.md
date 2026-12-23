# Contacts

> **TLDR:** Contacts is one personal address book per user. A contact is kept as the vCard text that was written for it, converted to 3.0 if it came as 4.0, and that text is the truth. The domain is `apps/api/src/lib/contacts/`, the vCard reading and writing is `apps/api/src/lib/vcard/` and the web app is `apps/contacts/`. Label membership lives in each card's `CATEGORIES`, so a rename rewrites every member card. Every write, from the web app, a device or an import, goes through one function under one lock. The protocol side is [CARDDAV.md](CARDDAV.md).

Each user has exactly one book, and no team or guest has one. A card gets in and out in three ways. The web app talks to the REST routes in `apps/api/src/routes/contacts.ts`. A contacts app on a phone or a desktop syncs over CardDAV. And a whole `.vcf` file can be imported or exported. Mail compose, the share dialogs, chat and the command palette also suggest people from the book (`useContactSuggestions`). The members of the user's teams come first, and an address that both hold shows once.

The book is one database per user, `eigen.contacts/contacts.db` in their home folder, with the photos the web app serves in `eigen.contacts/avatars/`. A card is vCard text (RFC 6350, the `.vcf` format), stored as it was written so that nothing a device sent is lost. A 4.0 card is converted to 3.0 first, the version every client reads. Listing and searching a book by parsing every card would be slow, so each write also fills columns with the names, the emails and the rest. Those columns are the projection: none of them is truth, because all of them can be computed again from the stored text. The calendar works the same way ([CALENDAR.md](CALENDAR.md)).

The sections cover how a card is stored and written, the events a write sends, labels, photos, the book's size, import and export, the web app's writes, how a card names a person, and the user's own card, the one that links the book to an Eigen account.

## A contact is its vCard bytes

The `vcard` column of a `contacts` row holds the card exactly as it was stored. The names, the `uid`, the `data` JSON, the `etag` and the label junction are a projection of those bytes, written in the same transaction. So a CardDAV GET returns the bytes a client PUT, unknown properties and all, and body and ETag can never disagree.

Some facts no card carries, so they live only in the database: label ids and colors, the server-owned `eigenId` self-link, the one-row `book` (the `ctag`, the `syncGen` and the `ownerSeeded` latch) and the delete tombstones. The schema is `schema.ts`.

The database runs `synchronous: 'FULL'` ([DATABASE.md](DATABASE.md#every-database-names-its-durability-class)), because the cards themselves live in these rows. An acknowledged PUT must survive a power loss, and a book writes little enough that it costs nothing.

A book is personal. `resolveContacts` (`get-contacts.ts`) requires the caller to be the owner, so no team holds a book and none is shared. There are no file watchers either: unlike mail, nothing outside the API writes the book ([MAIL.md](MAIL.md)).

## Every card write goes through one function, under one lock

bun:sqlite makes a transaction atomic by itself. `writeLock` exists for the async gaps between a check and its commit: the quota lookup and the avatar derivation. A racing `If-Match` PUT must lose inside the lock, not after it. Reads take no lock.

`writeCard` (`contacts.ts`) owns the order. First the card ceiling and the storage quota judge the bytes, then the avatar rendition is derived, then one transaction commits. A 413 or a 507 therefore leaves neither a row nor a webp behind. The commit bumps the book `ctag`, upserts the row, rebuilds the label junction and clears any tombstone for that name. `purgeCards` is the reverse: one transaction deletes the rows and writes their tombstones under one `ctag`, then their avatars are unlinked.

The byte delta is read inside the transaction and applied to the counter after it. A rollback would otherwise leave the delta applied.

## An event goes out after the lock is released

The store emits nothing. `putCard` and `deleteCard` announce once `writeLock.run` returns, naming the row id the store result carries. Reading the id back after the lock could race a delete and lose the event. `addContact` and `updateContact` announce inside the lock, with the id they already hold. The calendar announces from the same place.

A write of many cards sends one `contacts:changed` instead of an event per card (`announceChanged`), so ten thousand cards are one event to every tab. A bulk delete and a bulk label change send it once the lock is released, if a card changed; a label rename or delete sends it inside the lock, beside its label event. A whole-file import writes each card through the store, which announces nothing, and sends the one `contacts:changed` when it ends, if it wrote a card. That event carries no ids, because every contact event invalidates the owner's whole list anyway. It fires from a `finally`, so the cards committed before a failure still reach open tabs. Another request's card events go out at once meanwhile. A device sync is one request per card, so nothing server-side spans it. There the client collapses the burst: `handleContactsSSEvent` (`packages/lib/src/core/contacts/sse-handlers.ts`) refetches through `invalidateContactsChanged`, which debounces the list by 250 ms per owner and refetches at least every 5 s (`BURST_MAX_WAIT_MS`) while a burst goes on.

## Label membership lives in the card's CATEGORIES

If the junction were the truth, it and the blob would hold one fact twice, and every DAV rewrite could drift. So the `labels` table holds only definitions: id, name and color, since a color has no vCard home. Each write parses every `CATEGORIES` line of the card, because external clients split them, and rebuilds the junction from them.

A category with no matching label mints one, keyed on the normalized name (NFC, trimmed, lowercase) with a color hashed from that key. A DAV write can therefore emit `contacts:label-created`. REST label writes enforce the same unique key and answer a duplicate with 409.

A rename rewrites `CATEGORIES` in every member card, so their etags change and clients re-fetch them. In the web app the contact list refetches through the same held debounce as a card event (`invalidateLabelChanged`), so a label event never brings back rows a bulk delete is still waiting on. `planRewrites` reads the member cards and `commitRewrites` (`labels.ts`) writes them inside the transaction that renames the label row, so the label and its members move together under one `ctag` bump. A member card that won't parse is skipped with a warning. A label delete strips the category the same way. A name typed in a REST create or rename is capped at `LABEL_NAME_MAX_LENGTH` (100 characters) and answers 422 past it, because the rename skips the per-card size check and the quota. A label minted from `CATEGORIES` keeps any length, and an update that keeps its name, such as a color change, still saves.

Accepted: a rename or delete of a label rewrites all its cards in that one transaction, so on 10,000 cards it holds every request for 1.1 to 1.5 s, and an import of 1,000 cards holds them for up to 0.7 s. Writing them in chunks would let a reader see a label half renamed. Reopen if books of that size turn up.

## A selection is one request, committed a chunk at a time

Deleting or labeling a selection is one request of up to `MAX_BULK_IDS` ids (`deleteContacts`, `setContactLabel`). It holds the write lock for the whole call but commits `CARDS_PER_CHUNK` cards per transaction, with a turn of the event loop between, so ten thousand cards never hold the server. A label change reuses `planRewrites` and `commitRewrites`, so a card that already matches keeps its bytes and its etag. Adding a label is metered as a card edit is, because a label minted from `CATEGORIES` keeps any length: a card it would push past `CARD_MAX_BYTES` is a failed entry, and each chunk's growth passes the quota check before it commits ([QUOTA.md](QUOTA.md#home-data-has-one-gate-with-an-edit-grace)). The answer is a `BulkResult`: an id already gone is skipped, the own card, a card that won't parse and a card that would grow too large are failed entries, and a chunk that can't commit or that the quota refuses fails its cards while the chunks before it stay done.

Accepted: a chunk is sized by card count, not bytes. At ten thousand cards a chunk held the loop at most 21 ms for a delete and 53 ms for a label change; reopen if a book of photo cards takes a chunk past 100 ms. Accepted: a card stored past `CARD_MAX_BYTES` before the metering can't have a label taken off in bulk, since its rewrite is still too large; an edit that shrinks it frees it.

The web app sends a selection the same way, as one request from `useDeleteContacts` or `useSetContactLabel` (`use-contacts.ts`), and a drop of cards on a label is a label change too. The hook patches the cached list before it sends, so the rows change in the next frame, and keeps no snapshot to roll back to: once the server answers, right or wrong, the list refetches, and that refetch is the truth. The cards it could not change come back with it, and one toast counts them and gives the first one's reason (`reportFailed`). The refetch goes through `invalidateContactsChanged` (`keys.ts`), the same debounce the stream's events use, so a bulk change and the `contacts:changed` it causes refetch the book once. It skips while a bulk change of this tab is still on its way, since that change's own answer refetches next, and it cancels a shown list's fetch in flight first, which may have read before the change. A list on its first load is waited for and then asked again, so a phone syncing card after card can't keep the list from ever showing. A card added or saved from a form refetches at once through `invalidateContactList` instead: it is one card, and the user waits to see it.

## The avatars folder is a second source of truth, not a cache

The inline `PHOTO` in the card is canonical. `avatars/` holds the webp the web UI serves, named `<contactId>-<hash8>.webp` after the embedded bytes' hash. A changed photo gets a new name, and the sweep reclaims the old one. The `data.avatar` projection holds only that URL. **Photo bytes never enter the projection, a list response or an SSE event**, because base64 photos would multiply the list payload many times over.

An upload is staged before the contact exists. It becomes two siblings, each encoded from the pristine upload: the 512 px webp Eigen serves, with alpha and animation, and an Apple-safe embed. The embed is JPEG, PNG for alpha, or GIF for animation. Apple Contacts decodes no webp. A save embeds the staged bytes verbatim into `PHOTO` and promotes the webp under the hash name. A later write that finds that name present keeps it, so a phone re-PUTting the card for a name edit does not replace the first-generation webp.

That makes `avatars/` a second source of truth, not a cache. The served webp can carry animation and alpha the Apple-safe `PHOTO` lost, so a backup archives the directory ([BACKUP.md](BACKUP.md)). A `PHOTO;VALUE=uri` stays in the card and is never fetched server-side, to rule out SSRF.

The sweep runs at init and with every upload, under the write lock, and nothing waits for it (`sweepAvatars`). A Home closes on idle, on a restore or on a deletion while one may still be listing the folder, so `destruct` aborts it first: a sweep waiting for the lock leaves the queue, and a running one stops at its next await, before it reads the closed database (`cleanupAvatarImages`). Only that abort is silent; any other failure logs `contacts: avatar sweep failed`.

## A book's size is two in-memory counters

`Contacts.size()` answers `cardsBytes + avatarsBytes`. Both are seeded at init and moved by delta at every commit, purge and avatar write. A `SUM` per metered write would make a device sync of N cards cost O(N²). Contacts share the home data budget with mail and calendar ([QUOTA.md](QUOTA.md)). `writeCard` credits the size of the card being replaced, so a rewrite that shrinks a card is never refused.

Metering switches on at the very end of init. The quota lookup opens the Home, and during init that would await the init doing the write.

## Import replays each card through the CardDAV PUT

`transfer.ts` holds both halves of the whole-file `.vcf` transfer. Import splits the file with `splitVCards` and writes each card through `putCard` under a fresh `<uuid>.vcf` name with `If-None-Match: *`. A UID is not a safe resource name (Apple writes `…:ABPerson`). An imported card is therefore metered, quota-checked and stored byte-faithfully by the same code a device sync takes. A card with no `UID` gets one minted. An imported card never claims the self-link, because nobody inspects an imported card one by one (`import: true` on `putCard`).

The file is decoded as strict UTF-8, because a lenient decode would store replacement characters in every accented name and serve them to devices. Both import routes lift the server idle timeout, since a whole book answers nothing until its last card lands.

Duplicates are skipped, never merged. A card is skipped when its `UID` is already in the book, or its first email is one any contact already has, in any spelling, including earlier cards in the same file. A card with no `UID`, such as every card macOS Contacts exports, gets one made from its content (`withMintedUid`): a SHA-256 of its lines but `PRODID`, `REV` and `VERSION`, shaped as a UUID. So the same card imported again skips by `UID`, which matters for a card with no email, and only an identical card matches, so a card changed since imports as a new one. A group card is left out and counted nowhere, since the client reports every skip as a duplicate and a group is not one. A card that won't parse or that `putCard` refuses counts as failed, and the file continues. Only a quota refusal stops the run, with a 507, because every later card would fail the same way. The cases are pinned in `contacts/contacts-transfer.test.ts`.

Export reads one row at a time, since the whole book's bytes in one query would not scale. It drops every `X-EIGEN-*` line, because the self-link carries the account's id. A whole-book export leaves out group cards, to match import. An export of a selection takes up to `MAX_BULK_IDS` ids, the cap a delete or a label change has, not the import's card count: an export with no ids already writes the whole book, so a lower cap would protect nothing. `useExportContacts` sends a selection of the whole book with no ids, so a select-all exports a book of any size, and refuses a larger pick in the client with a plain message. Accepted: a hand-picked selection of more than that is refused. Reopen if a book that size wants such a selection exported.

## The web app writes with the etag its form holds

A REST update carries the `etag` its form holds in the body, and it is required. A delete carries none, so a card changed elsewhere is still deleted: there is nothing typed to lose, and a selection would otherwise need one etag per card. An update's mismatch is a 412, which the hook answers by reloading the list and telling the user, so two tabs can't last-write-win. The etag is the same content hash CardDAV quotes.

The edit form (`contact-edit.tsx`) keeps what was typed and follows the rest, the calendar's rule ([CALENDAR.md](CALENDAR.md#a-web-write-carries-the-etag-its-form-holds)). `useFollowedFields` (`packages/lib/src/core/use-followed-fields.ts`) holds only what the user typed and lays it over the card, so a field nobody touched follows the card, a whole email, phone or address list at a time, because rows have no identity to merge them by. A field typed back to what the card holds counts as untouched and follows too. Only the fields a change names are compared, so a picture that finishes uploading after a sync doesn't drop a name typed meanwhile. The form holds the etag from when typing began, so a Save over a sync it wasn't told about is refused. A refusal keeps the form and lets the etag move on once, to the card the toast says to check. The next Save sends that and overwrites a field typed here that also changed elsewhere. The Space profile form follows the same rule, through the same `useFollowedFields` and `useHeldEtag`.

Accepted: a field typed back to its old value after the card changed it elsewhere stays as typed, so its first Save is refused and the next overwrites the change. Telling it from a value the user wants would take the card as it was when typing began. Reopen if people report it.

A REST field bound is never tighter than what a CardDAV PUT may store (`routes/contacts.ts`). A tighter bound would make a card a device stored uneditable in the web app.

A REST save is a full replacement, but `mergeVCard` (`vcard/serialize.ts`) diffs by value, so unchanged lines keep their bytes. Changing one email, phone or address is a dropped line plus an appended one. When one save drops exactly one line of a property and appends exactly one value, the new line inherits the old one's params and group, like `TYPE=WORK` or an `item1.X-ABLabel`. Any other shape has no unambiguous pairing, so the new values append bare.

## A card gives only a name, and only to an outside address

A card is not a person: Eigen stores a person as a reference ([ARCHITECTURE.md](ARCHITECTURE.md), the row References). A card meets a person in one place, `shownPerson` (`packages/lib/src/core/public/hooks/use-person.ts`). There, a stored outside address takes the name on the user's card for it (`findContactByEmail`). The address it matches is the one the server's lookup answers. A card keeps its addresses as they were written, so a comparison cleans both sides ([IDENTITY.md](IDENTITY.md#every-spelling-of-an-address-is-one-person)), and the contact's page shows the cleaned address. The card gives no photo, and a member, a team or a former member always shows the lookup's name and photo. An own-domain address takes no card's name, because old data may hold an address that someone else holds now.

So only an address loads the book. `usePerson` and `usePeople` turn `useContacts` on only when a reference is an address, so a page of members' and teams' avatars sends no `GET /contacts` and no contact event refetches it. Every app mounts the command palette closed, and its results run only inside the open dialog, so the book loads when the palette opens, not on every app's boot. Accepted: the chat toast names people from the caches as they stand (`handleNotificationSSEvent`), so on a page that showed no address yet it names an address by the lookup, not by the card. Loading the book for every toast would cost the whole book per message; reopen if users miss the card's name there.

A team member in the Contacts app is no card either. The team's list and detail draw who the member is today through `usePerson`, so nothing edits, labels or deletes them. A member's row menu offers only Send email and Start chat, for one member or all the selected ones, and leaves you out. Your own row, which would offer neither, has no menu.

## A person without a photo has a picture in their own color

It is a square in one of the accent colors, which `userColor` picks from a hash, so nothing is stored. `colorSquareSvg` draws it: the color itself at the bottom, going up to a slightly lighter tone of it at the top. A member's color comes from their id, so it is the color of their cursor in a shared document, and the public avatar route serves it. A guest's and anyone else's comes from their address, or from their name on a card without one. The browser draws that picture itself (`drawnAvatar`), so the address never goes into a URL, where a proxy's log would keep it. A team without a photo has seven circles in its color.

`contactPicture` (`packages/lib/src/types/contact.ts`) says what a card shows, and the list, the contact's page, a previewed card file and the address suggestions take it. It is the color of the card's main address, the one `contactAddress` picks. Accepted: another address on the card has its own color where only that address is known, such as on mail from it or on a guest picked by it. The user's own card takes the color of their id, as everyone else sees them. Accepted: a colleague has the color of their address, not of their cursor, wherever only the address is known, such as on a contact card, because nothing tells the browser who holds an address.

## Your own card is linked by X-EIGEN-ID

Init adds the user's own card and, once, the org owner's. The `ownerSeeded` latch stops a deleted owner card from coming back. The user's card carries `X-EIGEN-ID` with their user id, and the server-owned `eigenId` column holds the link. At most one row holds it.

An update keeps the row's link and writes `X-EIGEN-ID` back when a client strips it. A create claims the link only when no row holds it yet, by carrying the user's `X-EIGEN-ID`, or their email on a card with no `X-EIGEN-ID` at all. A foreign id never claims (`claimsSelf`, `dav-store.ts`). The own card names nobody else: `findContactByEmail` skips the card with the self-link, so an extra address on it, such as a boss's, never shows the boss under the user's name. Editing their own card renames the user across the org, and a changed photo on it becomes their avatar (`writeUserProfile`). The account keeps the first 100 characters of the name (`MEMBER_NAME_MAX_LENGTH`, cut in `updateUser`), while the card keeps it whole. Accepted: Personal info doesn't say so, since almost nobody has a name that long. A card without a name leaves the account its old one. Deleting it is refused: REST lists it as failed, CardDAV answers 403 ([CARDDAV.md](CARDDAV.md#a-refused-self-delete-lists-the-card-again)).

## See also

- [CARDDAV.md](CARDDAV.md): the protocol surface, sync and the client quirks
- [STORAGE.md](STORAGE.md) and [DATABASE.md](DATABASE.md): where `eigen.contacts/` sits
- [PREVIEWS.md](PREVIEWS.md): the Drive quick look of a `.vcf` file
- The help-center article [connect/contacts-client](../apps/index/src/data/support/connect/contacts-client.md)
