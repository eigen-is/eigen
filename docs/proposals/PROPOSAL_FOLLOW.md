# Proposal: follow someone in a document

**Status:** draft, 2026-12-24, not built. The owner settled the choices marked with his name; the rest is a design. What it says about the code was true on that day; verify each claim before building on it.

> **TLDR**: The top bar shows the pictures of the people who are in the document with you. A click on a picture follows that person: your view goes where theirs goes, scrolling included, and you see their mouse, until you scroll, click or type yourself. It works in Docs, Sheets, Slides, Vector and Stickies, and in a document shared in a call. A place is a thing in the document, such as a line of text or a cell, never pixels, so it works between a phone and a wide screen. It travels over the live connection the cursors already use, only while someone follows, and is never stored. No route, no migration, no package.

## Why

Two people talk about a document and one says "look at the third table". Today the other one searches for it. With Follow they are already there. It helps in a call, on the phone and in the same room.

The pictures are useful without Follow. Today you see someone only when their cursor is on your part of the document. You can't see that three others have it open.

## How others do it

- **Google Slides** follows from [a click on someone's picture](https://support.google.com/docs/answer/12815819). You move along when they change slides. A second click stops it, and so does an edit, a comment or going to another slide yourself.
- **Google Docs and Sheets** have no follow that we could find. A click on a picture [jumps once](https://alicekeeler.com/2019/11/29/click-the-collaborator/) to that person's cursor or cell (a source from 2019).
- **Figma** follows from [a click on a picture](https://help.figma.com/hc/en-us/articles/360040322673-Present-to-collaborators-using-spotlight), zoom and page included, until **Stop following**. **Spotlight me** asks everyone to follow you.
- **tldraw** [documents how it works](https://tldraw.dev/sdk-features/user-following). Everyone shares the part of the canvas they see, and a follower's view grows to hold that whole part, whatever the two screen sizes. Panning or zooming stops it.

## What the user sees

**The pictures** stand in the top bar, left of the bell (owner, 24 December 2026). There is one per person, however many tabs they have open, with a ring in their cursor color and "Anna is in this document" as the tooltip. They overlap, and after three people the rest goes behind "+2", which opens a list. You are not in it: your own account picture stays past the bell, without a ring. When you are alone there is nothing. On a phone it is one picture with a count, and a tap opens the list.

The toolbar was the first idea, and it is too full. At a width of 390 px a picture there covers the Data menu of Sheets. Beside the top bar's search field each side has 496 px at a width of 1440, 288 at 1024 and 240 at 800, and three pictures with "+2" take 91 (measured in the running app with made-up people).

**To follow**, click a picture. Your view goes to that person's view and stays with it. The picture's ring gets thicker, and a small bar low over the document says "Following Anna", with a **Stop** button. The bar is the same on a phone.

**You see their mouse** in every app, as the named arrow that Vector and Slides draw today. It shows wherever the mouse is on the document, also in a page's margin, between two columns or under the last card, and goes away only when the mouse leaves the document (owner, 24 December 2026). Nothing marks where their screen ends (owner, 24 December 2026).

**To stop**, click the picture again, press **Stop** or Esc, or do something yourself: scroll, click or type. Moving the mouse doesn't stop it, and neither does a mute in a call. Follow also ends when the person leaves. When they reload the page or lose their connection for a moment, the bar says "Waiting for Anna" and your view stands still for up to 30 seconds.

**The person who is followed doesn't see it** (owner, 23 December 2026). Nothing on their screen says that someone follows.

**Your selection and cursor stay where they are.** Follow moves only your view.

**Someone who may only read can follow and be followed,** when the document is shared with them by name. Someone who reads it through a link, or because anyone signed in may view it, has no live connection ([COLLAB.md](../COLLAB.md#only-a-live-reader-gets-the-socket)). They see no pictures and aren't in them.

## What a view is in each app

| App | The view that is shared | The mouse | How the follower shows the view |
|---|---|---|---|
| Docs | The block of the body nearest to the top of the screen, as a Yjs position, and how far down that block the top of the screen is | The nearest block, and the spot from there | The same place in the same block goes to the top |
| Sheets | The sheet, and the first row and column past the frozen panes, each with the fraction that is scrolled away | The nearest cell, or the header, and the spot from there | Goes to that sheet and puts that cell in the same corner |
| Slides | The slide, which is shared today (`frameId`) | Shared today | Goes to that slide, which always fits the screen |
| Vector | The part of the drawing they see, as a box in the drawing's own coordinates, and their zoom | Shared today | Zooms and pans until that whole box fits, never zoomed in more than they are |
| Stickies | The column in the middle of the screen, and for every column that isn't at its top the first card in view, with the fraction that is scrolled away | The nearest column and card, or the column's title, and the spot from there | Puts that column in the middle, and scrolls every column to its card |

- **A place in the document, never pixels.** Two people have other window sizes, text widths and zooms. A Yjs position also stays right while someone types above it. The fraction can be below 0 or above 1, such as when the top of the screen is between two pages, or the mouse is beside a card.
- **Docs is exact in a document with pages,** which is the default, because its lines break the same on every screen. In a page-less one each reader has their own text width, so it is the right paragraph and maybe another line.
- **A smaller screen shows less.** Docs, Sheets and Stickies have no zoom to fit a bigger screen. The top left corner is the same, and the view shifts just far enough to show what the person moved last: their mouse, or their text cursor, cell or card.
- **In Stickies every column scrolls along** (owner, 24 December 2026), also one that is off your screen, since the board keeps all of them in the page. A column that isn't in the view goes to its top. One that is taller or shorter for you gets the same card at the top.
- **What only you can see stays yours.** A card that your filter hides is skipped, and the next one you see goes to the top. An open dialog, side panel or menu isn't followed. In Slides you don't go into present mode, but you move along with someone who presents.

## The movement

One way for everything that moves: scroll, zoom, pan and the arrow. It is the owner's idea of a lerp after a lerp, with a step that depends on the time since the last frame:

```ts
const k = 1 - Math.exp(-dt / SOFTNESS_MS);
smooth += (target - smooth) * k;
shown += (smooth - shown) * k;
```

Two of these in a row are a critically damped spring. It starts and stops gently, keeps its speed when a new place comes in, and never shoots past. The time in it makes it feel the same at 60 and at 120 frames a second. The owner tried it in a demo and chose it (24 December 2026).

New places come in ten times a second while someone scrolls, and that is what the other ways handle badly. In a simulation of a scroll of 1,500 px, where 1 is as smooth as the person's own movement:

| Way | Jerkiness | Behind by |
|---|---|---|
| A 300 ms movement that starts again at each new place | 13.9 | 200 ms |
| A fixed part of the way left in each frame, which is tldraw's way | 7.3 | 183 ms |
| **The lerp after a lerp, 90 ms** | 1.4 | 250 ms |

- **The view has a softness of 90 ms and the arrow 35,** because an arrow that lags feels slow sooner than a page does. Only the arrow of the person you follow is eased. The others stay as they are today.
- **It ends.** Within half a pixel both values are set to the target, and nothing moves anymore.
- **A place far away** is a jump first, to a screen and a half short of it, and then the movement. Otherwise a long document would flash by.
- **Another sheet or slide** is a switch, without movement.
- **Zoom in Vector** eases the zoom and the drawing's place on the screen together. Eased apart, the point under the mouse drifts away and comes back.
- **Only the other person's moves are eased.** When a picture loads or someone types above, both values shift at once, or the page would wobble. This is reasoned and not tested.
- **The arrow stays on the content.** It is sent only when the mouse moves, as Vector does today, so while someone only scrolls, it moves along with the text or card it points at. In Stickies a step to another column, or from a card to the title, first keeps the arrow's place on the screen, because the two have another scroll.
- With the system's "reduce motion" on, every change is a jump. So is the first one after a hidden tab shows again, because a hidden tab draws no frames.

## How it works

**Three fields on the awareness state,** the small live state per tab that already carries the name and the cursor:

- `following`: the user id of the person this tab follows, or nothing. No screen shows it, but it does reach the browser of everyone in the document, as all awareness does.
- `view`: where this tab is looking, in the app's own shape.
- `cursor` for the mouse, which Vector and Slides have. Docs already uses that name for the text cursor, so there the mouse gets a name of its own.

**A tab publishes its `view` only while someone follows its user.** It sees that in the others' `following`. Ten times a second it reads its view, compares it with the last one and publishes only a change. That one check also catches a resize, a panel that opens and a switch to another sheet, with no event to listen to. It clears the field when the last follower goes. A hidden tab, an editor that is hidden and so has no size, and a tab that follows someone itself publish no view. In Docs, Sheets and Stickies the mouse goes out under the same condition, at most 20 times a second as in Vector, and only followers draw it.

**Follow is on a person, not on a tab.** A reload gives a tab a new awareness id. When someone has the document open in two visible tabs, their followers watch the one that changed its view last.

**A chain ends at its last person.** When Anna follows Tom and you click Anna, you follow Tom, so nobody follows a copy of a view. When two people follow each other, neither publishes a view and both screens stand still. The first one to scroll stops following by doing so, and the other one goes along. So a chain that comes back to you needs no rule of its own, only a stop in the walk along it.

**What stops Follow is your input, not a scroll event,** because the browser sends the same scroll event for your wheel and for Follow's own movement. `useFollow` listens on the window, before anything else does, for a wheel, a mouse press, a touch and a key:

- The whole window counts, because the find bar, a comment in the side panel and the outline move the view too. Only the pictures and the "Following" bar don't count.
- A Shift, Ctrl, Alt or ⌘ key alone doesn't count.
- A trackpad keeps sending wheel events for a moment after the fingers are off. So the wheel counts only after it has been quiet once since the click that started Follow.
- That click gives the focus back to the document, or Space would press the picture again.
- Esc only stops Follow. It doesn't also close a panel.

**Each frame, while you follow, the view is worked out again** from the document as it is now. So a picture that loads late, a panel that opens or someone who types above needs no code of its own.

**The people reach the top bar the way the title does.** `AppShell` draws the top bar outside the editor, and an editor hands it the document's title through `LayoutContext`. It hands over the people, whom you follow and the click the same way, and clears them when it closes. Each change draws every part again that reads that context, so it changes only when a person comes, goes or is followed, never when a mouse moves.

**Where the code lives.** The shared part is beside the cursor code in `packages/ui/src/components/collab/`:

- `PeopleRow`, the pictures, which `Topbar` draws.
- `useFollow`, which knows who follows whom, publishes, stops and runs the movement. An app hands it three functions: read my view, turn a view into scroll positions on my screen, and set those positions. A view alone is not enough, since only the app can turn a block or a cell into pixels.

What each app adds:

- **Docs**: finding the block at the top and its Yjs position. `story.ts` does the way back for its own elements, but its function is private and takes an element, so this is new code. The rows of a long table need a place each, and a wide table that scrolls sideways is a scroller of its own, which comes last.
- **Sheets**: the same for a cell, on the workbook's API. The grid lays out only the rows near the screen, so a far row is laid out before the scroll (`reachView`). **The switch to another sheet goes through `selectSheet`, never `changeSheet`,** which drops the text being typed in a cell. When `selectSheet` refuses because that text isn't valid, Follow stops.
- **Slides**: no view to publish. The follower calls `setFrameId`.
- **Vector**: `useViewport` gets a function that shows a box, and hands out the live view. Its React state is no source for that, since it changes only 120 ms after a pan ends.
- **Stickies**: the board and each column scroll on their own. The board's smooth scrolling and its snap to a column are off while you follow, or they work against it.

**A lost connection must not hide people.** Today everyone's cursor is gone for up to 18 seconds after a short drop. Awareness gives each state a number, and after a drop the same state comes back with the same number and is refused as old, until its owner renews it, which takes 15 seconds or more. This was tested with y-protocols 1.0.7. Two small changes in `useCollabDoc` fix it: when the socket closes, forget the numbers of the others, and when it opens again, set your own state again. Without them the pictures go away at every drop and Follow stops.

**Each message also costs the people who follow nobody,** since awareness goes to everyone in the document. The server is no problem: with 30 people and one who is followed, it sends about 290 views a second, where 30 mice in Vector already make 17,400. The browsers are what to watch:

- Sheets hands the grid its peers again, and Stickies draws every column again, at each awareness change (`usePresence`, `useCardPresence`). Both first need a check for "nothing changed".
- In Docs each message runs editor transactions, which took 2.4 ms in a document of 3,000 paragraphs, without the browser's layout. At ten a second that is about 2.4% of one processor core, and the mouse adds up to twice as much. Measure it on a slow laptop before Docs is built. If it is too much, a message that the server sends only to followers is the way out, and it also keeps the view private.

**A view from someone else is untrusted.** Any client can publish any value, so each app checks its shape and that its numbers are finite, as `presencesFromPeers` does for Sheets, and a Yjs position that can't be read is dropped. A block, card, slide or sheet that is gone leaves the view where it is. The server drops a state over 16 KiB (`MAX_AWARENESS_STATE_BYTES`), so a board with very many scrolled columns leaves out those farthest from the screen. The server checks the user id on a state but not the name. So the pictures take the name and photo from the user id, and fall back to the name in the state only for a guest, who can't be looked up by id. A state without a user counts as nobody.

## In a call

The owner asked for this on 24 December 2026. It builds on the branch `poc/calls`, where the shared document is a frame inside Meet's page, without a top bar of its own ([PROPOSAL_VIDEO_CALLS.md](PROPOSAL_VIDEO_CALLS.md)). Meet's top bar stands above it and shows the same pictures.

**The page and the frame send each other two messages** with the browser's `postMessage`, which works because Eigen's apps share one address. No server is involved.

- **From the document to Meet:** who is in this document, and whom you follow, at each change, and an empty list when it closes.
- **From Meet to the document:** follow this person, or nobody.

In the frame, `AppShell` passes the people on to Meet where it would draw its top bar. Meet puts them in its own `LayoutContext`, so its top bar needs no code of its own. Each side checks that a message comes from its own address and from the other window. The following itself stays in the document.

**When someone shares a document, everyone else follows them from the start,** also people who join later. The document says "Waiting for Anna" until she is in it, for up to 30 seconds. Once you scroll, click or type in the document you are on your own, and nothing starts it again until the next document is shared. The call remembers only the name of the person who shares, and two people can have the same one, so it has to keep their reference instead. That is a change in what the call's API answers, not a new route.

**The … menu on a face gets "Follow in the document",** and "Stop following" while you do. It is there only for someone who has the shared document open, and never on your own face. A colleague's face carries the user id the document knows them by. A guest's doesn't, on purpose, so you follow a guest from the top bar.

The same line can later tell Meet that the document has edits which aren't saved yet, so that ending a share can ask first.

## What we looked at and left out

- **Always publishing the view.** It is simpler: no first follower to wait for and nothing to clear. But the server checks each frame and sends it to everyone in the document, so 30 people who scroll would cost thousands of frames a second while nobody follows, and Docs would measure its layout ten times a second for nothing.
- **An outline of the other person's screen.** Two separate designs had it. The owner doesn't want it.
- **Showing who follows you.** Both designs had that too. The owner doesn't want it.
- **Twenty views a second.** It is a little smoother, and twice the work in every browser in the document.
- **Spotlight,** which asks everyone to follow you. Add it when people ask for it; `following` is what it needs. Sharing a document in a call already does it.
- **Turning off being followed.** Everyone in the document can already see your cursor.
- **Chat.** A chat has no live state of this kind, and everyone reads at the bottom.
- **Following someone from one document into another.**

## Order

| Step | What | Size |
|---|---|---|
| 1 | The pictures in the top bar for all five editors, the fix for a lost connection, and the checks for "nothing changed" in Sheets and Stickies | M |
| 2 | `useFollow` and the movement, with Slides and Vector | M |
| 3 | Sheets | M |
| 4 | Stickies | M |
| 5 | Docs, which starts with a trial on a messy real document | M–L |
| 6 | Sideways scrolling in wide tables in Docs, and the mouse of someone who presents | S |

Step 1 is useful by itself, and step 2 shows whether it feels right before the hard part. The part [in a call](#in-a-call) is S–M, needs step 2 and lands with calls, where it is a later step ([PROPOSAL_VIDEO_CALLS.md](PROPOSAL_VIDEO_CALLS.md#size-and-order)). The help articles about working together come with each step.

## Tests

- `useFollow` with fake people: a chain, two who follow each other until one scrolls, a person who leaves and comes back, two tabs, each input that stops it and each that doesn't, and no `view` when nobody follows.
- The movement: it ends, it is the same at 60 and 120 frames a second, and it jumps with "reduce motion".
- A dropped socket on either side: the pictures keep everyone, and Follow goes on.
- Each app: what one window reads, a window of another size shows with the same thing at the top.
- The mouse in the gaps: a margin, a column's title, under the last card, a sheet's header.
- Sheets: text being typed in a cell is saved when the followed person goes to another sheet.
- A broken view changes nothing.
- In the browser, two windows of different sizes in each app: the follower lands on the same place and then stands still.

## Not proven yet

- **Docs**: finding the block at the top when pictures float beside the text.
- **Stickies on an iPhone**: scrolling the board while its snap is off.
- **Safari and Firefox**: whether dragging the scrollbar sends a mouse press. If it doesn't, your view is pulled back until you press **Stop**.
- **In development** each app has a port of its own, where the frame of a call is refused, so trying Follow in a call needs all apps on one address.

## Still open

**People without a photo.** They get a plain colored circle today, so two of them can look the same in the top bar. The ring and the tooltip help. A first letter in the circle would help more, everywhere in Eigen.
