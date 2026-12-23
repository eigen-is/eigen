# Proposal: follow someone in a document

**Status:** draft, 2026-12-23, not approved and not built. What it says about the code was true on that day; verify each claim before building on it.

> **TLDR**: A document's toolbar gets a row of pictures of the people who are in it. A click on a picture follows that person: your view goes where theirs goes, scrolling included, until you scroll, click or type yourself. It works in Docs, Sheets, Slides, Vector and Stickies. Each app describes a view in its own terms, such as a line of text or a cell, never in pixels, so it works between a phone and a wide screen. A view travels over the live connection the cursors already use, only while someone follows, and is never stored. No route, no migration, no package.

## Why

Two people talk about a document and one says "look at the third table". Today the other one searches for it. With Follow they are already there. It helps in a call, on the phone and in the same room.

The row of pictures is useful without Follow. Today you see someone only when their cursor is on your part of the document. You can't see that three others have it open.

## How others do it

- **Google Slides** follows from [a click on someone's picture](https://support.google.com/docs/answer/12815819). You move along when they change slides. A second click stops it, and so does an edit, a comment or going to another slide yourself.
- **Google Docs and Sheets** have no follow that we could find. A click on a picture [jumps once](https://alicekeeler.com/2019/11/29/click-the-collaborator/) to that person's cursor or cell (a source from 2019).
- **Figma** follows from [a click on a picture](https://help.figma.com/hc/en-us/articles/360040322673-Present-to-collaborators-using-spotlight), zoom and page included, until **Stop following**. **Spotlight me** asks everyone to follow you.
- **tldraw** [documents how it works](https://tldraw.dev/sdk-features/user-following). Everyone shares the part of the canvas they see, and a follower's view grows to hold that whole part, whatever the two screen sizes. Each frame moves the view a part of the way that is left, and it snaps into place at 2 pixels. Panning or zooming stops it.

## What the user sees

**The row** sits in the document's toolbar, left of the share buttons. It shows one picture per person, however many tabs they have open, with a ring in their cursor color and their name as the tooltip. You are not in it. The pictures overlap, and after three people the rest goes behind "+2", which opens a list. When the bar gets narrow, the row is one picture with a count. When you are alone there is no row, so the bar only gets fuller when there is something to show.

It is in the toolbar and not in the top bar, because the toolbar's right end is what all five editors share. The calls work on `poc/calls` also shows a shared document without the top bar, and Follow is most useful there.

**On a phone** the row is that one picture with a count, left of the menu button. A tap opens the list.

**To follow**, click a picture. Your view goes to that person's view and stays with it. The picture's ring gets thicker, and a small bar low over the document says "Following Anna", with a **Stop** button. The bar is the same on a phone.

**To stop**, click the picture again, press **Stop** or Esc, or do something yourself: scroll, click or type. Moving the mouse doesn't stop it, and neither does a mute in a call. Follow also ends when the person leaves. When they reload the page or lose their connection for a moment, your view waits up to ten seconds for them.

**The person who is followed doesn't see it** (owner, 23 December 2026). Nothing on their screen says that someone follows.

**Your selection and cursor stay where they are.** Follow moves only your view.

**Someone who may only read can follow and be followed,** when the document is shared with them by name. Someone who reads it through a link, or because anyone signed in may view it, has no live connection ([COLLAB.md](../COLLAB.md#only-a-live-reader-gets-the-socket)). They see no row and aren't in it.

## What a view is in each app

| App | What is shared | How the follower shows it |
|---|---|---|
| Docs | The block of the body nearest to the top of the screen, as a Yjs position, and where the top of the screen is in that block, as a fraction of its height | The same place in the same block goes to the top |
| Sheets | The sheet, and the first row and column past the frozen panes, each with the fraction that is scrolled away | Goes to that sheet and puts that cell in the same corner |
| Slides | The slide, which is shared today (`frameId`) | Goes to that slide, which always fits the screen |
| Vector | The part of the drawing they see, as a box in the drawing's own coordinates | Zooms and pans until that whole box fits, within the zoom limits |
| Stickies | The column in the middle of the screen, and for each column in view the card at its top with the fraction that is scrolled away | Puts that column in the middle, and scrolls each column to its card |

- **A place in the document, never pixels.** Two people have other window sizes, text widths and zooms. A Yjs position also stays right while someone types above it. In Docs the fraction can be below 0 or above 1, such as when the top of the screen is in a page's header or between two pages.
- **A smaller screen shows less.** In Docs and Sheets the top left corner is the same, so a follower with a small screen misses the bottom and the right. So when the person moves their text cursor, their cell or the card they work on to a place you can't see, your view moves on just far enough to show it. Their next scroll puts the corners level again.
- **What only you can see stays yours.** A card that your filter hides is skipped, and the next card below it goes to the top. An open dialog, side panel or menu isn't followed. In Slides you don't go into present mode, but you move along with someone who presents.
- **Vector follows the view, not the mouse.** A canvas that moves with every mouse movement is hard to look at. The mouse already shows on the canvas as a named pointer.

## The movement

Each frame moves the view a fixed part of the way that is left, counted by time and not by frames, and the last pixel is a snap. This is tldraw's way. A view that is one screen away arrives in about half a second, and every movement ends, because the snap ends it.

A movement of a fixed 300 ms that starts again at each update was the first idea. New places come in ten times a second while someone scrolls, so it would speed up and slow down ten times a second.

- A place more than one screen away is a jump first, to one screen short of it, and then the movement. Otherwise a long document would flash by.
- Another sheet or slide is a switch, without movement.
- With the system's "reduce motion" on, every change is a jump. So is the first one after a hidden tab shows again, because a hidden tab draws no frames.

## How it works

**Two fields on the awareness state,** the small live state per tab that already carries the name and the cursor:

- `following`: the user id of the person this tab follows, or nothing. No screen shows it, but it does reach the browser of everyone in the document, as all awareness does.
- `view`: where this tab is looking, in the app's own shape.

**A tab publishes its `view` only while someone follows its user.** It sees that in the others' `following`. It publishes at once when the first follower comes, then at most ten times a second and always the last place (`useThrottledAwarenessField`), and it clears the field when the last one goes. A hidden tab and a tab that follows someone itself publish no view.

**Follow is on a person, not on a tab.** A reload gives a tab a new awareness id. When someone has the document open in two visible tabs, their followers watch the one that changed its view last.

**A chain ends at its last person.** When Anna follows Tom and you click Anna, you follow Tom, so nobody follows a copy of a view. When two people follow each other, neither publishes a view and both screens stand still. The first one to scroll stops following by doing so, and the other one goes along. So a chain that comes back to you needs no rule of its own, only a stop in the walk along it.

**What stops Follow is your input, not a scroll event,** because the browser sends the same scroll event for your wheel and for Follow's own movement. `useFollow` listens on the window, before anything else does, for a wheel, a mouse press, a touch and a key:

- The whole window counts, because the find bar, a comment in the side panel and the outline move the view too. Only the row and the "Following" bar don't count.
- A Shift, Ctrl, Alt or ⌘ key alone doesn't count.
- A trackpad keeps sending wheel events for a moment after the fingers are off. So the wheel counts only after it has been quiet once since the click that started Follow.
- That click gives the focus back to the document, or Space would press the picture again.
- Esc only stops Follow. It doesn't also close a panel.

**Where the code lives.** The shared part is beside the cursor code in `packages/ui/src/components/collab/`:

- `PeopleRow`, the row. `DocumentShareCluster` draws it when an editor hands it the people. Chat uses that cluster too and hands it none.
- `useFollow`, which knows who follows whom, publishes, stops and runs the movement. An app hands it three functions: read my view, turn a view into scroll positions on my screen, and set those positions. A view alone is not enough, since only the app can turn a block or a cell into pixels.

What each app adds:

- **Docs**: finding the block at the top and its Yjs position. `story.ts` does the way back for its own elements, but its function is private and takes an element, so this is new code.
- **Sheets**: the same for a cell, on the workbook's API. The grid lays out only the rows near the screen, so a far row is laid out before the scroll (`reachView`). **The switch to another sheet goes through `selectSheet`, never `changeSheet`,** which drops the text being typed in a cell. When `selectSheet` refuses because that text isn't valid, Follow stops.
- **Slides**: nothing to publish. The follower calls `setFrameId`.
- **Vector**: `useViewport` gets a function that shows a box, and tells when the view changes. Its React state is no source for that, since it changes only 120 ms after a pan ends.
- **Stickies**: the board and each column scroll on their own. The board's smooth scrolling and its snap to a column are off while the view moves, or they work against it.

**A lost connection must not hide people.** Today everyone's cursor is gone for up to 18 seconds after a short drop. Awareness gives each state a number, and after a drop the same state comes back with the same number and is refused as old, until its owner renews it, which takes 15 seconds or more. This was tested with y-protocols 1.0.7. Two small changes in `useCollabDoc` fix it: when the socket closes, forget the numbers of the others, and when it opens again, set your own state again. Without them the row of people empties at every drop and Follow stops.

**A view from someone else is untrusted.** Any client can publish any value, so each app checks its shape and that its numbers are finite, as `presencesFromPeers` does for Sheets. A block, card, slide or sheet that is gone leaves the view where it is. The server checks the user id on a state but not the name. So the row takes the name and picture from the user id, and falls back to the name in the state only for a guest, who can't be looked up by id. A state without a user counts as nobody.

## What we looked at and left out

- **Always publishing the view.** It is simpler: no first follower to wait for and nothing to clear. But the server checks each frame and sends it to everyone in the document, so 30 people who scroll would cost thousands of frames a second while nobody follows, and Docs would measure its layout at each scroll.
- **Spotlight,** which asks everyone to follow you. Add it when people ask for it; `following` is what it needs.
- **Turning off being followed.** Everyone in the document can already see your cursor.
- **Chat.** A chat has no live state of this kind, and everyone reads at the bottom.
- **Following someone from one document into another.**

## Order

| Step | What | Size |
|---|---|---|
| 1 | The row of people in all five editors, and the fix for a lost connection | S–M |
| 2 | `useFollow` and the movement, with Slides and Vector | M |
| 3 | Sheets and Docs | M |
| 4 | Stickies | S–M |

Step 1 is useful by itself. The help articles about working together come with each step. The calls proposal has Follow as a later step ([PROPOSAL_VIDEO_CALLS.md](PROPOSAL_VIDEO_CALLS.md#size-and-order)). With this built, that step is only a click on a face in the call.

## Tests

- `useFollow` with fake people: a chain, two who follow each other until one scrolls, a person who leaves and comes back, two tabs, each input that stops it and each that doesn't, and no `view` when nobody follows.
- A dropped socket on either side: the row keeps everyone, and Follow goes on.
- Each app: what one window reads, a window of another size shows with the same thing at the top.
- Sheets: text being typed in a cell is saved when the followed person goes to another sheet.
- A broken view changes nothing.
- In the browser, two windows of different sizes in each app: the follower lands on the same place and then stands still.

## Still open

**Where the row goes.** The toolbar is already full, and the owner isn't sure about it. It is still the most logical place: all five editors share it, the share button beside it is about the same people, and a document shared in a call has no top bar. Step 1 shows screenshots of it at a wide, a narrow and a phone width before it is merged.
