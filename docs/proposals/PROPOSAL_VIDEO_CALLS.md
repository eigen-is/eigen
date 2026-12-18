# Proposal: Calls in Eigen

How Eigen gets its own calls, in an app called Meet: send someone a link and talk, call the people in a chat, put a call on a calendar event, and work in a document together without leaving the call. Every part a person sees is Eigen. A media server runs underneath as an optional Docker service, the way Postfix runs under mail.

**Status:** proposal. Nothing built.

## In short

1. **A call is a link to a small row.** Each user and team has a `calls.db` with one row per call. The link names the owner and the call. There is no file in Drive, and deleting a chat or an event never breaks a link.
2. **Colleagues join, everyone else knocks.** Anyone with an account on the server who has the link joins directly. Someone outside types their name and waits until a colleague in the call lets them in. They need no account.
3. **A call can be closed.** Then only its owner, the people on its list and the guests of its calendar event join directly, and other colleagues knock too.
4. **An event's guests are read live.** An event names its call, and the check reads the guest list at that moment, so there is no second list to keep in step.
5. **A call has its own small window,** so it keeps going while you move between Eigen's apps.
6. **A call has a stage.** A colleague puts a drawing, a doc, a sheet, a deck or a board on it, and it opens for everyone in the call, live. It is the real editor, not a video of a screen, and Drive's sharing decides who sees it ([The stage](#the-stage)).
7. **The media layer is not ours to write.** LiveKit, an open-source media server (Apache-2.0), moves the audio and video, under a `calls` Compose profile that setup asks about. Without it no Call button shows.

**Recommendation:** build it after 1.0, as a ROADMAP-POST-1 row with this proposal as its spec, once the network setup has been tried on a real small-office network. The first version is points 1, 2, 5 and 7, and the stage comes right after it ([Size and order](#size-and-order)).

## Words used here

- **WebRTC:** the browser's built-in way to send live audio and video.
- **Media server (SFU):** every browser sends its audio and video once to a server, which forwards it to the others. What every call service with more than a few people uses. LiveKit, Jitsi and mediasoup are media servers.
- **Mesh:** every browser sends to every other browser, with no media server. Fine for two people, falls over at four to six.
- **TURN:** a relay for people whose network blocks a direct connection, common on company networks.
- **UDP:** the kind of network traffic live media uses. A web server's reverse proxy doesn't carry it, so a media server needs its own open ports.
- **Colleague:** anyone with an account on this server that is not a guest account.
- **Meet:** Eigen's app for calls, `eigen|meet>`. A call is still called a call: "New call", "Call Anna". Google's product is always written as Google Meet here.
- **Stage:** the large part of the call window that shows the document everyone is looking at.
- **Guest account:** an outside person who signed in with an emailed code ([GUEST-ACCESS.md](../GUEST-ACCESS.md)).

## Contents

- [What the user sees](#what-the-user-sees)
- [The stage](#the-stage)
- [Who gets in](#who-gets-in)
- [Why a call needs its own window](#why-a-call-needs-its-own-window)
- [How it works](#how-it-works)
- [Meetings in the calendar](#meetings-in-the-calendar)
- [What changes in what exists](#what-changes-in-what-exists)
- [What the operator pays](#what-the-operator-pays)
- [Shapes we rejected](#shapes-we-rejected)
- [What MiroTalk teaches](#what-mirotalk-teaches)
- [How others added calls](#how-others-added-calls)
- [Is it a good idea?](#is-it-a-good-idea)
- [Size and order](#size-and-order)
- [What needs the owner's yes](#what-needs-the-owners-yes)
- [Open questions](#open-questions)
- [Appendix: MiroTalk commits](#appendix-mirotalk-commits)
- [Sources](#sources)

## What the user sees

| Start a call from | What happens |
|---|---|
| **New call**, in Meet | The call window opens, with a link to send |
| A chat | The same, and the link is posted in the chat as a message with a Join button |
| A colleague or a team, in the contacts menu | The same, and they get a notification with Join |
| A document, from its File menu or Drive's right-click menu | The call window opens with the document ready on the stage, and you pick who to call ([below](#start-a-call-from-a-document)) |
| A calendar event | **Add call** puts the link in the event ([below](#meetings-in-the-calendar)) |

- **Meet's start page:** a New call button and your calls, newest first, fifty at a time, each with Copy link, Rename, People, Closed and Delete.
- **A small call window.** It opens on a short check of microphone and camera, then joins. It shows the people in the call, and a text chat beside them. On Chrome, Edge and Firefox a Float button turns it into an always-on-top mini window with the faces and the mute button. On Safari it stays a small window.
- **Knocking.** Someone outside sees the organization's name, a name field and **Ask to join**. Every colleague in the call sees "Jan asks to join" with Let in and Refuse, and can turn knocking off for the rest of the call. While no colleague is in the call, the page reads "The call hasn't started yet" and keeps looking for an hour.
- **You can see who is really who.** A colleague shows with their name and photo. A guest account shows its name, and its address to colleagues. Someone who isn't signed in shows the name they typed with "Not signed in" beside it, always, so nobody passes for a colleague.
- **The call's chat is for the call.** It is plain text with links, someone who joins later sees what was written before, and it is gone when the call ends. A call that began in a chat has that chat for what should stay.
- **Sharing a document is putting it on the stage.** It opens in everyone's call window ([below](#the-stage)).
- **A call rings once,** when you start it from a chat, a person or a team, or tick people as you start it from a document. In a chat this replaces the notification of the message that carries the link. An event's call rings nobody, since the guests have the event. You can ring only a team you are in, of at most 25 people, since a call holds no more. So one click in the contacts menu never rings the whole organization.
- **One call at a time in a browser.** Joining a second call asks "Leave your other call and join this one?". Opening the same call in another window moves it there, and the old window says "This call moved to another window".
- **Audio first,** then screen sharing, then camera. Desktop browsers. At most 25 people. No recording, no end-to-end encryption, no phone dial-in, no AI.
- **Phones** can join as a tab, nothing more: iPhone Safari mutes the microphone and camera while the tab is hidden, so "talk while editing" can't work there.

## The stage

A colleague clicks **Show a document**, picks one from Drive, and it opens in the call window of everyone who may open it. They draw, type and point in it together while the call goes on. Show another one and everyone moves along.

```
+-- eigen|meet>  Weekly design ------------- mic  cam  Leave --+
| +--------+ +----------------------------------------------+  |
| | Anna   | |                                              |  |
| | Tom *  | |  The stage: the document's own editor        |  |
| | You    | |                                              |  |
| +--------+ |                                              |  |
| | chat   | |                                              |  |
| +--------+ +----------------------------------------------+  |
| Shown in this call: [Sketch] [Notes] [Budget]  Show a document|
+--------------------------------------------------------------+
```

- **One document at a time, the same for everyone.** The window says "Tom is showing Sketch". Any colleague in the call may show another one or clear the stage; someone outside may not. The documents shown so far stay in a row, at most the last 20, and a click on one puts it back. The list goes when the call ends.
- **It shows the five document types:** docs, sheets, slides, stickies and vector.
- **New whiteboard** makes a drawing in your own Drive and puts it on the stage. A new drawing is shared with nobody, so the Share dialog opens first with the colleagues in the call filled in. It can open with one person waiting in its list today (`requester`), and has to take several.
- **An empty stage takes no room.** The window is then the small one with the faces.

### Who sees what is on it

**The stage never gives access.** Showing a document changes nothing about its sharing: whoever may open it in Drive sees it in the call, with the same rights, and nobody else does (the owner, 17 Dec 2026).

Someone who may not open it keeps the call as it was, faces and all, with one small notice in place of the stage. It names who is showing and the kind of document, never its title.

| Who | What the notice says |
|---|---|
| A colleague | "Tom is showing a drawing you can't open", with **Ask for access** |
| A guest account | The same, with "Ask Tom to share it with you": Eigen takes no access request from a guest |
| Someone who isn't signed in | "Tom is showing a drawing that isn't shared with you". A document with a public link opens for them, view only, and is up to 30 seconds behind |

- **Ask for access** is the request that exists: it notifies the document's owner, or the members of the team that owns it.
- **The others can see it.** Someone who can't open the document has a small lock at their face. For a colleague who may share the document, the lock opens its Share dialog with that person filled in. So the presenter notices before they start, and fixes it with one click.
- **Once it is shared, it opens by itself,** within about ten seconds.

Later, perhaps: a video of the presenter's screen for those who can't open the document. It would show them something Drive refuses them, so it has to be the presenter's own choice each time.

### How it works

**The stage is one frame in the call window, and it loads the document's ordinary page,** such as `/vector/vector/<owner>/<mount>/<id>`. The call belongs to the page around the frame, so a new document in it never touches the audio. Meet knows nothing about editors, and an editor that improves is better in calls too.

Tried on 17 Dec 2026 with the code as it was: a throwaway call page with two people signed in, each with a live WebRTC audio connection, behind one address and with the `X-Frame-Options: SAMEORIGIN` that Caddy sends. Switching from a drawing to a doc to a deck and back kept the audio running, at a steady 50 packets a second. Each person saw the other's edits and cursor, and the editors needed no change. Tried in Chrome only, with a connection inside the browser and without LiveKit. Sheets, Stickies, Safari and Firefox are still to be tried.

- **The live call holds what is on the stage:** the document's owner, mount, id and type, and who shows it. A colleague sends it over the call's socket, and the server passes it on. It is never an address: each window builds the page's URL itself from a type it knows, so nobody can send another page into someone's window. The message carries no title.
- **Each window asks for itself whether it may open the document,** with the permissions route that exists (`/drive/:ownerId/:mountId/path/:pathId/permissions`), which answers a member, a guest and a visitor alike. Yes loads the frame, no shows the notice and asks again every ten seconds. The call's server side never reads the document or another Home, so the access check stays Drive's alone. The title comes from the document itself, for those who may open it.
- **A window tells the call whether it could open the document,** for the lock at a face. It can only be wrong about itself, and it gives nobody anything.
- **In a frame, an Eigen page hides its top bar,** in the shared `AppShell`: no app switcher, search or bell inside the call. The document's own toolbar stays. Only Eigen can frame an Eigen page, so a page in a frame is on a stage.
- **Opening another document from the File menu inside the frame** moves only your own frame. The call window can read where its frame went, as they share one address, and offers "Only you see this: **Show to everyone** or **Back**".
- **A reload ends at the frame.** When access is lost or a backup is restored, the document's page reloads itself, and the call around it runs on. Edits that have not reached the server ask first, as they do when you leave a document's page, so the window moves the frame and never throws it away.
- **The window has to grow.** It opens small, and a page may resize only a window that was opened as a popup. Where that fails, the notice says "Make this window larger to see it". To be tried in each browser.
- **In development every app has a port of its own,** so the call page and its frame don't share an address, and in the trial the frame did not load that way. A dev server that serves all apps on one address comes with this step.

### Start a call from a document

**Start a call** is one new row in the list of Drive actions (`DRIVE_ACTIONS` in `packages/lib/src/core/drive/drive-actions.ts`). The right-click menu in Drive, the File menu of the five editors and the command palette all draw from that list, so one row and what it runs give all three. It shows for one item of the five document types, for a member, on a server that offers calls. Someone who may only view the document may start a call about it. On a stage the row is hidden, since you are in a call already.

1. The click opens the call window on its check of microphone and camera, with the document named as what will be on the stage. Nothing exists yet, so closing the window leaves nothing behind.
2. Under it stand the colleagues who may open the document (`getEffectiveMembers`, which counts a team as its members). **Nobody is ticked,** or one click on a document shared with a large team would ring all of it. You can tick at most 24, since a call holds 25. A guest account is not in the list: send them the link.
3. **Join** makes the call, puts the document on the stage and rings the people you ticked. With nobody ticked it rings nobody, and you send the link yourself.

So the people you call can open what is on the stage. The call gets no title by itself: everyone in a call reads its title, and the document's name is only for those who may open it. You can type one on the check screen.

Folders and mail get no such row. A call starts where the people are, or where the work is.

### Join from a document that is in a call

Later, someone who has the document open sees "Anna is in a call about this" with **Join** in the editor's toolbar. Nobody has to be rung.

It needs no route and nothing on the server. Everyone who has the document on their stage is present in it already, as a cursor with a name, over the document's own socket. The frame's address names the call, and the editor in it publishes the call's owner and id beside that cursor. The other editors build the link from those two ids, never from an address someone sent, and the call itself decides who may join. The button goes when the last of them leaves the call or the document.

### Follow me

On the stage everyone scrolls and zooms for themselves, as in any shared document. **Follow me** makes the others see what the presenter sees: the slide, the place in the doc, the cells, the part of the drawing. Whoever scrolls or zooms stops following, and a click on the presenter's face starts it again.

Each editor already tells the others who you are and where your cursor is, over the document's own socket. Follow me adds the part of the document you are looking at, so it needs work in each of the five editors and nothing in the call. Slides and Vector come first: a slide is one number, and a drawing is one rectangle.

## Who gets in

One function answers **join** or **knock** for every call, from the call's row and who is asking:

1. The call's owner, or a member of the team that owns it: join.
2. A colleague: join, unless the call is closed.
3. Someone the call's list names, as a person or through a team: join.
4. A guest of the event that names the call: join.
5. Anyone else: knock.

Rule 3 compares with `isReference` (`packages/lib/src/types/drive-access.ts`), the one match that Drive and Calendar sharing use: a colleague by account id, a guest account by address, a team by membership. Rule 4 reads the event's guest lines, which hold only an address for someone outside. A colleague matches by the stamp on their line ([CALENDAR.md](../CALENDAR.md#a-person-stamp-belongs-to-its-address-in-the-whole-event)), a guest account by the line's address in its one spelling (`cleanAddress`). An address on the server's own domain without a stamp lets nobody in, so nobody gets into a closed call with an address that was someone else's.

So an outside person on the list or the event joins directly once they prove their address by signing in with an emailed code. Most will type their name and knock, which is why the page offers that first. On a server with closed guest signup, a code goes only to someone who has a guest account or was shared with before, and the others knock. With public links off as well they can't knock either, so they can't get in at all. That is what those two switches together ask for.

**A link alone never lets an outsider in.** It lets them knock, and only a call that is going on can hear it.

**A call runs while a colleague is in it.** Outside people who may join directly wait until then, and get in by themselves the moment a colleague joins. When the last colleague leaves, the others get a minute, in case a connection dropped, and then the call ends. So nobody outside ever holds a call on your server by themselves.

**What a person may do in the call follows from who they are:**

| | Let people in, refuse, turn off knocking | Remove someone who was let in | Remove someone who may join directly |
|---|---|---|---|
| The owner, or a member of the owning team | Yes | Yes | Yes |
| Any other colleague in the call | Yes | Yes | No |
| Someone outside, however they got in | No | No | No |

There is no host to wait for and no role to hand over. Someone removed must knock, whoever they are, until the call is over. The owner can't be removed.

**This is Google Meet's model.** In a Trusted meeting colleagues join directly, and in a Restricted one only invited people do; the rest ask. Google Meet has a third type, Open, where nobody asks, which Eigen leaves out.

## Why a call needs its own window

Moving between Eigen apps loads a new page: the app switcher is a list of links (`packages/ui/src/components/layout/app/topbar.tsx`), and `openDocument()` sets `window.location.href`. Nothing on a page survives that.

A call belongs to one page and dies with it. Browsers allow a call only in a window, never in a background worker, and a running call can't be handed to the next page. Slack, Teams and Discord avoid this by being one page that never reloads. Turning Eigen into that (one outer page with every app in a frame) would rebuild every app for one feature.

What survives is **another window**. A window opened from a click keeps running while your main tab moves between apps. It holds the call, the microphone and the controls, and browsers keep its audio and video running in the background.

Chrome, Edge and desktop Firefox (from version 151) can also float a small always-on-top window (Document Picture-in-Picture). Opened from the call window, it stays over every app and every other program. That is how Google Meet does it. Safari and phones don't have it: there the call window is a small window or a tab, as Google Meet is in a separate tab, and closing it hangs up.

## How it works

### `calls.db`, a part of a Home like calendar and contacts

A `Calls` class in `apps/api/src/lib/call/` joins the parts of a `UserHome` and a `TeamHome`, over `eigen.calls/calls.db`. The database opens on first use, so a Home that never called has no file and no open handle. A guest account has no such part and makes no calls. One table:

| Column | What it holds |
|---|---|
| `id` | `crypto.randomUUID()`, 122 random bits, as a Drive path's id |
| `title` | What the maker typed, the event's title when it was made, or empty |
| `createdBy` | Who made it, which matters in a team's Home |
| `createdAt` | When |
| `closed` | Whether a colleague with the link must knock |
| `people` | The list, at most 100 references, each a member's id, a guest's address or a `team_` id ([IDENTITY.md](../IDENTITY.md)) |

The link is `https://<domain>/meet/<ownerId>/<callId>`. The owner in it names the Home to open, as in every other Eigen URL. A row is a few hundred bytes, so nothing sweeps old ones, `calls.db` counts toward the Home's storage as `calendar.db` does (`Home.dataSize`), and a link works until someone deletes the call, or the account or team that owns it goes.

The owner, or any member of the team, makes, changes and deletes a call. A call that an event names is changed only through that event ([below](#meetings-in-the-calendar)). A person added to the list goes through `acceptReference`, as a share does, so a typed own-domain address becomes a member's id or is refused.

### One socket per call window

The collab socket already solves "keep checking that this person may still be here" (`apps/api/src/routes/collab.ts`): it opens the Home its URL names, checks the session and the access when it opens and every 15 seconds after, holds the Home while it is open, and closes with a code that says why. A call uses the same shape, `/ws/call/:ownerId/:callId`, with two differences. It also takes someone without a login who was let in, by the pass they got then, through the `optionalAuth` macro that `linkAuth` builds on (`apps/api/src/routes/auth.ts`). And the live call holds the Home, from its first person until it ends, not each socket: otherwise one dropped connection could close the Home and end the call.

**The socket opens only for someone who may join now or was let in.** Everyone else knocks with a plain request, which the page repeats every few seconds. Each answer is "not started", "waiting", "refused" or "come in", and someone who stops asking stops waiting. The reason is size: Bun has one message limit for every socket of a server, and Eigen's is 128 MB, because a large document needs it. A few strangers with a socket could fill the server's memory. Accepted: a knock shows up a few seconds later, and someone who was let in could send such a message until they are removed.

A page of another site can't open the socket: `app.ts` refuses that for every socket, since CORS doesn't cover them.

The server keeps one live call per call that is going on, in memory, because it is what the process is doing now, as an open document is: who is here, who waits, who was let in or removed, what is on the stage and was on it before, and the chat's last 200 messages. Each person is in one of these states:

| State | How they get there | What they receive | How it ends |
|---|---|---|---|
| **Not started** | Someone outside, while no colleague is in the call | Only that | The page asks again every 15 seconds, for an hour |
| **Waiting** | They knock while the call runs | Nothing about the call | Let in, refused, or the page stops asking |
| **In the call** | They may join directly, or were let in | The title, the people, the chat and a media token | They leave, are removed, lose their access, or the call ends |
| **Reconnecting** | Their last socket dropped | Their audio runs on, since LiveKit has its own connection | Back within 30 seconds, or removed |

- **Waiting gives no socket and no token,** so there is nothing to hear. That is the rule MiroTalk's waiting room missed ([below](#what-mirotalk-teaches)).
- **Every 15 seconds** the server checks everyone in the call again. For every signed-in person it reads the session, so Sign out everywhere and Deactivate end a call as they end a document. For someone who joined directly it also asks who may join, so a guest taken off the event is out within 15 seconds.
- **Losing access ends the audio too.** Someone who fails a check is taken out of LiveKit at once, as on a removal, and so is everyone in a call that is deleted or whose account or team is. They are not marked as removed, so someone who signs in again just joins. Only a dropped connection waits for the sweep ([below](#livekit-as-a-docker-service-eigen-as-the-app)).
- **Closing a call that is going on** counts everyone in it as let in, so it removes nobody and decides only about who comes next.
- **A dropped connection doesn't mean knocking again.** Someone without a login who was let in got a random pass with the answer "come in". It opens the socket, and opens it again into this call. Removing them cancels it.

Accepted: a restart of the API forgets the live call, and so does an admin who switches one of the team's drives on or off or gives it other storage, since that closes the team's Home. Whoever may join directly is back by themselves and their audio runs on, people who were let in knock again, the chat starts over, the stage is empty, and someone removed may knock or join again.

### LiveKit as a Docker service, Eigen as the app

LiveKit is one Go binary, Apache-2.0, with reconnect, quality layers and TURN built in. It is to calls what Postfix is to mail: it moves the bytes, and knows nothing about people or rules. The browser talks to it through `livekit-client`, its protocol library. Every screen is built from `packages/ui`; LiveKit's ready-made React components are not used.

- **The token** is a standard signed JWT, a few lines of code; the API needs no JWT library. It is valid for ten minutes, for one room, and lets the person change nothing about themselves (`canUpdateOwnMetadata: false`). LiveKit renews it while they stay.
- **LiveKit shows everyone in a room each person's identity,** so a name, an address or a session id must never be in it. A signed-in person's identity is a hash of the call and their reference, keyed with a server secret: it tells nobody anything, and it is the same after a restart. Someone without a login gets a random one. Names travel over our socket, which decides what each viewer may see.
- **Two windows of one person** have the same identity, so LiveKit drops the older one as a duplicate and that window says the call moved. The person is still here, since the newer window's socket is. A window for a different call checks a browser lock (`navigator.locks.request('eigen-call', { ifAvailable: true }, …)`), asks, and takes it over with `steal: true`; the old window's lock fails and it leaves its call.
- **Removing someone is immediate and final.** The server takes them out of the live call and calls `RemoveParticipant` with the time of the removal (`revoke_token_ts`). With `token_revocation` on, which needs LiveKit 1.14 or newer, that refuses every token made before that moment, so they can't come back with one. Without the time LiveKit spares the tokens of the last minute, and someone let in by mistake could walk back in. A token made later, for someone let in again, works.
- **One sweep keeps LiveKit and the live calls the same.** Every 15 seconds the API asks LiveKit who is in which room, and removes anyone who has had no socket in that call for 30 seconds, counted from the first sweep that missed them. So a restart of the API or a closed Home gives everyone the same 30 seconds to reconnect. A socket that closes removes nobody by itself, or a short drop would end working audio.
- **The API makes and ends the rooms.** `auto_create` is off, so a token opens nothing once the call has ended.
- **LiveKit's admin API stays inside.** It shares a port with the browser's connection, so Caddy forwards only `/livekit/rtc*`. The API reaches the rest on the internal Docker network, as plain JSON over HTTP.

### What a stranger can reach

Someone without a login gets no socket until a colleague lets them in. They can send one request, with a name of at most 50 characters, and repeat it while they wait. They reach no other route, and learn neither the call's title nor who is in it.

- **A knock opens no Home.** A call that is going on is in the memory of a loaded Home (`loadedHome`), so the server looks there and nowhere else. A call that doesn't exist, was deleted or hasn't started gives the same answer.
- **Waiting is bounded.** A call takes 20 waiting people, at most 10 of them from one address (`clientIpKey`), so a client's office can knock together. People in the call don't count. A `WindowLimiter` caps how many new knocks an address may start. Someone refused can't knock on that call again from that browser for ten minutes, and turning knocking off stops everyone.
- **The server's public links switch covers it** (`arePublicLinksEnabled`). An organization that turns that off wants nobody without a login inside, so the page asks them to sign in with a code instead. In demo mode there are no calls at all.

The other bounds: 25 people in a call (`max_participants`), and chat messages of at most 2,000 characters with a limit on how fast one person sends them.

### The Meet app

`apps/meet` is a small app of its own, served at `/meet/`: the page with New call and your calls behind `_auth`, and the call window at `/$ownerId/$callId` outside it, since strangers open that one. A path of its own also lets only these pages use the camera and microphone. The call window doesn't open Eigen's event stream, because that reloads the page after a restore or an update, and a reload ends the audio. An app is a folder plus a line in each list of apps, such as `APP_URLS`, `vite.shared.config.ts` and `docker/caddy/site.Caddyfile`, and it ships inside the frontend image that exists.

A Call button opens the window as a popup with a size (`window.open(url, '_blank', 'popup,width=…,height=…')`); a link in a mail or a calendar opens it as a normal tab, which works the same. Its first screen exists because the microphone, sound and the floating window need a click inside this window. A failed join names its cause from LiveKit's error, such as "Can't reach the call server: your network or the server's firewall blocks it". What a component library would have given, we write: a device picker (`Room.getLocalDevices`, `switchActiveDevice`), the "click to hear sound" button (`room.startAudio()`), the speaking ring (`ActiveSpeakersChanged`) and the tiles (`track.attach`).

### A call from a chat is an ordinary call

The Call button in a chat makes a call in your own Home, posts the link, and notifies the chat's readers (`getEffectiveMembers`, `readerRefs`) through `pushToHomes`. The call keeps no list of them. Only the chat's members see the link, every call in a chat is a new one, and a guest in the chat knocks. Someone who wants it tighter closes the call.

Accepted: a colleague who was in the chat and kept the link can still join that one call. They are visible when they do.

## Meetings in the calendar

**An event names its call, and a call has at most one event.** **Add call** in the event form makes a call in the Home that owns the calendar, and the event's stored text gets one line of Eigen's own, `X-EIGEN-CALL`, with the call's id. It is projected to an indexed `callId` column on `resources` in `calendar.db`. To check a guest, the server finds the event in this Home that names the call and reads its guests. It is one lookup in one Home, and skipped for a team whose calendar is off.

- **A repeating event** is one resource, so one call serves the whole series, and whoever is invited to the series or to one of its dates may join.
- **"This and following"** makes a second event (`useSaveOccurrence`), and that one gets a call of its own, closed if the old one was, with the new link in place of the old one in its text. Someone dropped from that date on keeps the old call and can't walk into the new one.
- **A guest added or removed on a phone** counts as soon as the phone syncs. A CalDAV save loses every `X-EIGEN-*` line, and `restampResource` puts the stored ones back, as it does for the color.
- **A move to another calendar of the same owner** keeps the line.
- **An event that loses its line** still carries the link as text. That happens when it moves to another owner, when a phone splits a series, or when the event is deleted. The link works on, only the guest list is gone: people outside knock, and for a closed call colleagues do too.

**Whoever may write the event decides about its call.** Someone with write access to your calendar can add a call, close it and remove it, though they own neither. The form has **Add call**, **Remove call** and a switch, "Only guests join without asking", which closes the call. Remove call deletes the call and takes the line and the link out of the event, so nothing points at a dead call. It is also the cure for a leaked link: remove the call and add a new one. Meet shows an event's call with a link to the event, and no Delete or Closed of its own.

**The server makes the call, in the same request as the save.** A save may ask for a new call, keep the event's own or remove it, and nothing else, so no save can point an event at somebody else's call. The call's row is written first. When the event's save is then refused, the server deletes the row again; a crash in between leaves one unused call in the list.

**Nobody can write themselves in.** `X-EIGEN-CALL` follows the rules of every line of Eigen's own ([CALENDAR.md](../CALENDAR.md#eigens-own-facts-ride-as-x-eigen--lines-no-client-can-write)): an invitation from a stranger, an imported file and a phone can't set it. Someone with write access to your calendar can add themselves as a guest, and so join, which is what write access means.

**The link is text everyone can read.** The save puts it in Location, or on the first line of the description when Location is taken. Every calendar app, every mailed invitation and every member's copy already carries those two, so nothing new is written for Google, Apple or Outlook. The standard property for this, `CONFERENCE` (RFC 7986), is read by almost no calendar, and Google and Outlook repeat the link in the text as well.

**Join is one reader of links.** The event card shows a Join button when Location or the description holds a link to a call on this server, a Google Meet link or a Teams link. The last two need no calls at all, so that part could be built now.

**A team's event** has its call in the team's Home, and there every member of the team may join, closed or not.

## What changes in what exists

- `docker/caddy/site.Caddyfile`: `Permissions-Policy` blocks camera and microphone on every page today. Pages under `/meet/*` allow them for the site itself; every other page keeps the block, also a document on the stage. This limits damage but is not a wall: once a person allowed the microphone, a script on any page of the site could open a call window.
- Caddy forwards `/livekit/rtc*` to the container, and nothing else of it. The LiveKit client builds its address from the `/livekit` base and talks only there, so the content security policy stays `connect-src 'self'`. Media is not covered by that policy. The client sends its token in the query string. Eigen's Caddy keeps no access log, but an operator's own web server may log it. Accepted: it is their own log, and the token works for ten minutes in one room. Operators on the `static` profile, who run their own web server, need no change, since `eigen-static` serves the same site file and their server already forwards everything to it, WebSockets included.
- `docker/livekit/`: Eigen builds every image it ships (`ghcr.io/eigen-is/eigen/<name>`), so an eighth image means a Dockerfile, `IMAGE_NAMES` in `apps/api/src/lib/config/release.ts`, `IMAGES` and `ADDED_IMAGES` in `eigen`, the publish workflow and the release gate.
- `docker-compose.yml`: the `livekit` service under the `calls` profile, beside `edge`, `static`, `mail` and `spam`, with 7881/tcp and one UDP port (7882) published from the container. Its public address is `rtc.node_ip`, which must be an IP address.
- `./eigen setup`: one question, "Offer calls?". It adds the profile, generates LiveKit's key and secret into `.env.production` as it does `RSPAMD_PASSWORD`, looks up `DOMAIN`, shows the IP and asks the operator to confirm it, since a domain behind Cloudflare points at Cloudflare. An operator on a changing IP chooses "look it up at every start" instead, which asks a public STUN server. Changing `COMPOSE_PROFILES` recreates Postfix ([SELF-HOSTING.md § Compose profiles](../SELF-HOSTING.md#compose-profiles)), which is known and harmless.
- `PublicConfig` gets `callsEnabled`, next to `mailEnabled`. Without the profile Meet, every Call button and Add call are hidden, and a call link says that this server offers no calls.
- Backup: `calls.db` joins `HOME_DATABASES` (`apps/api/src/lib/backup/archive-layout.ts`). A restored Home has the calls it had at the backup, so a link made after it is gone.
- A change to a call sends one `call:` event to the owner's open tabs, or to the team's members as a team's Drive events go, so Meet's start page stays current ([SSE.md](../SSE.md)).

## What the operator pays

Calls ask for things the rest of Eigen never needs:

- **Open UDP on the host.** 7881/tcp and 7882/udp, published straight from the container. Today Eigen publishes no UDP port at all. LiveKit's own guide recommends host networking under Docker; publishing one multiplexed UDP port from a bridge network is what we'd ship, and the first thing to test. Rootless Docker's port driver needs its own test for UDP.
- **A public IP.** An install behind Cloudflare Tunnel or any proxy that passes only web traffic cannot offer calls. Setup says so, and a failed join names the cause. A changing home IP breaks calls until the address is looked up again.
- **IPv4 only.** Eigen's Docker network has no IPv6.
- **No TURN in v1.** When only UDP is blocked, the media goes over 7881/tcp. People on company networks that block everything but web traffic can't join. TURN on port 443 would help them, but that port is Caddy's, and stock Caddy can't hand a connection on by name without a plugin, so it needs a second IP.
- **Bandwidth.** A 10-person call with every camera on is roughly 20 to 40 Mbit/s of server upload (an estimate). Audio-only, the default, is a small part of that.
- **A new kind of support question.** "I can't hear anyone" depends on the user's network, browser and firewall, none of which Eigen controls.
- **LiveKit upgrades,** like every image Eigen ships.

An operator who says no to "Offer calls?" runs nothing extra, and their users see no Call button. They still download the LiveKit image with every release, because a release pulls every image, as a server without mail pulls Postfix.

## Shapes we rejected

- **Every call in a chat room.** It would give calls chat's access for free, but a quick call to send someone leaves a chat in Drive, an outsider needs an emailed code before they can say hello, and a meeting's room must be kept in step with the event's guest list by hand.
- **A file per call in Drive,** hidden or not, such as a `.temp` folder that is swept. A file brings copy, move, trash, search and WebDAV, none of which a call has, and a sweep breaks the link of a meeting planned for next month.
- **A link with nothing stored.** The random id alone would do for a quick call. But then a call has no name, can't be closed to all but people you chose beforehand, and can't be ended when its link leaks.
- **The calls in `calendar.db`.** One transaction for an event and its call, and one database fewer. But most calls have no event, and a team's calls would hang on a calendar that is off by default.
- **A copy of the event's guests on the call's list.** Two lists of one fact, which drift apart with the first guest added on a phone.
- **The call's row naming its event.** Everything that moves, splits or deletes an event would have to find and change a row in another database. The event's own line goes where the event goes.
- **A chat's members on the list of a call started there.** A copy that nobody removes people from, for a link only they can see.
- **Letting anyone with the link in without asking,** Google Meet's Open. One forwarded mail and a stranger is in the meeting.
- **Hosts and co-hosts.** A role to hand over, and a call that waits for one person.
- **Our own media server inside the API,** on mediasoup or a TypeScript WebRTC library. Media in the same process as every request, and signalling, rooms and reconnect to write ourselves: the code where MiroTalk's bugs lived. mediasoup also needs a Node process beside Bun.
- **Mesh with no media server.** Free only until the fourth camera, and it still needs TURN, which is a server anyway.
- **LiveKit's ready-made React components.** Their look, their device pickers, their CSS, and a JWT library in the bundle. The parts we'd take are a few dozen lines each on `livekit-client`.
- **Linking out to Jitsi, Zoom or BigBlueButton as Eigen's calls.** Another product's screens, and no say over who is in the call. An organizer can still paste any meeting link into an event.
- **Being in the call opens what is on the stage.** A client could draw along without an account, and the access would end with the call. But it is a second way into documents beside Drive's sharing, with a security review of its own, and the owner chose to keep access as it is.
- **A button that shares the document with everyone in the call.** It would write people into a document's list in passing, strangers who were let in included. The Share dialog names each person.
- **The editors built into Meet as components.** Only the canvas is in `packages/ui`; Docs, Sheets and Stickies live in their apps. Moving them would pull every editor into one bundle, for what a frame gives without touching them.
- **The call in a side panel of the document,** as in Google Docs. It dies on the first click into another app and then needs a pop-out that reconnects. Two mechanisms for one feature.
- **Rejoining on every page load.** About a second of silence and a fresh microphone each time you switch apps.
- **One outer page with every app in a frame.** It survives navigation, but frames every app: history, focus, clipboard, fullscreen and permissions all get a second path. The stage is one frame with one document, in one window, and everything outside a call stays as it is.
- **A named call window** (`window.open(url, 'eigen-call')`). Opening a URL into an existing named window reloads it, which drops the call.

## What MiroTalk teaches

MiroTalk is a family of AGPL-3.0 video apps by Miroslav Pejic, also sold under a commercial licence. We cloned the two main ones and read their code and full git history.

| | MiroTalk P2P | MiroTalk SFU |
|---|---|---|
| Media | Mesh | A media server (mediasoup) |
| Commits | 2,961 since January 2021 | 3,575 since August 2021 |
| One author's share | 97% | 98% |
| Server | One file of 5,078 lines | One file of 7,846 lines, most of it a single function holding every route and 93 message handlers |
| Browser | One file of 25,843 lines with 697 global variables | Two files of 18,806 and 13,018 lines |
| Outside scripts | 20 loaded from CDNs, several unpinned, none checked | 23 from CDNs, 2 checked; no content security policy |
| Settings | About 280 env vars | About 430 env vars and a 2,499-line config template |
| TURN | A third party's shared TURN account, switched on in the shipped config | None: people on strict networks can't connect |
| Size of a call | Its own FAQ: "works best… up to about 8 participants on a very good network" | About 50 people per server with the default ports |

Both keep every room in memory, so a restart drops every call. Both keep adding features: whiteboard, shared editor, polls, breakout rooms, ChatGPT and Whisper, live streaming, 3D avatars, 133 languages. It is a showcase grown by piling on, not an architecture to copy. Its value to us is its history. The commits behind each row are in the [appendix](#appendix-mirotalk-commits).

| What went wrong | What it cost | What Eigen does |
|---|---|---|
| The server believed whatever the browser said: which room, who is speaking, who is the host. Typing a host's name made you host. | Holes open for years. One "fix" for faked chat senders compared two fields that both came from the attacker; the real fix came 3.5 years later. | Eigen's server decides who someone is and which room they may enter, and the media server enforces it. No message from a browser can claim a name, room or role. |
| Logins guarded the web pages, not the connection behind them. Access was checked separately in each of 93 handlers, and some were missed. | People waiting in the lobby could still see and hear the call. | One socket checks before anything else, and keeps checking. Someone who waits has no socket and no media token, so there is nothing to hear. |
| "Private" chat was sent to everyone and hidden on arrival by name. | Anyone with the browser's developer tools reads every private message. Still true today. | A call has no private messages. The server passes each message on and says who wrote it. |
| Web pages were built from strings that contained people's names and messages. | About twenty cross-site scripting holes from 2022 to 2026. | React shows text as text. |
| Default secrets, a TLS key in the repository, a login token broadcast to the whole room. | Anyone could make themselves host on a default install. | The media server's secret is generated at setup and read only by the API and the media server. The media server sees an id per person that names nobody. |
| Features that fetch a URL on the server (streaming out, whiteboard images). | Five rounds of fixes for one of them. | A call does audio, video and screen sharing. Nothing else. |
| One malformed message crashed the whole server. | Every call on the server dropped. | The media server runs in its own container, apart from the API. |
| No way to recover a dropped connection. | Switching from Wi-Fi to 4G means leaving and rejoining. | LiveKit's client reconnects by itself. |
| Safari and iPhone audio. | The same part rewritten three times; one fix broke echo cancellation. | LiveKit's client carries this list, not us. |
| Running a media server: finding the public address, ports, upgrades. | It asks three web services for its own address at every start, and stops if they fail. Fifteen media-library upgrades in 2026, some breaking. | Setup asks for the address once. LiveKit upgrades are planned like any image Eigen ships. |

## How others added calls

| Product | What they did | What happened |
|---|---|---|
| Nextcloud Talk | Mesh by default | Slows down past a handful of people. The fix is a second stack (a media server, a signalling server, a message bus, TURN). |
| Mattermost | Built 1:1 video calls | Removed them in 2018 in favour of plugins. Came back in 2022 with a funded team, and group calls only in paid plans. |
| Element | Mesh, 7 to 10 people | Moved to LiveKit in 2023. |
| Slack | Its own media stack | Moved to Amazon's in 2020. Huddles launched audio-only, tied to a channel, with a thread for notes. |
| BigBlueButton | Its own mediasoup stack | Version 4.0 made LiveKit the default. |
| Proton Meet | End-to-end encrypted calls | Built the encryption and the product; the web app runs on LiveKit. |
| La Suite Meet (French state) | Django and React | On LiveKit. |
| Microsoft Teams | A meeting is a chat | Every scheduled meeting gets its own chat, whose members are the invitees. |
| Teams' PowerPoint Live and Excel Live | A deck or a workbook opens inside the meeting instead of as a video of a screen. Everyone can page through a deck, and edit a workbook | Two features for two file types. Excel Live gives the participants edit rights, and they keep them after the meeting |
| Google Meet | A meeting is a link. Colleagues and calendar guests join directly, others ask to join; a Restricted meeting lets in only the calendar guests without asking | The model this proposal follows |
| Google Docs | A Meet panel inside the document | Multi-page like Eigen: the call lives in one tab at a time, and "Bring the call here" moves it. |

The small teams that built media moved off it. The ones that kept it are funded teams whose product it is. The newest suites (Element, Proton, La Suite) run their own product, with their own access rules, on LiveKit. Slack and Teams tie a call to a conversation. Google Meet ties it to a link, as this proposal does.

## Is it a good idea?

**Our own media server or a MiroTalk clone: no.** The media layer is a product of its own. The small teams that tried to own it moved off it, and MiroTalk shows what it costs one person who stays: two products, about 58,000 lines of browser code, 6,500 commits, and a 2026 spent closing old holes.

**Eigen calls on LiveKit: yes.** Starting a call and sending someone the link works as it does in Google Meet. The access check is one function over facts Eigen already has: accounts, teams, guests and an event's guest list. New are a small database, a waiting room, a socket, a small app, the Call button in chat and contacts, and Add call in the calendar. The stage is where it can be better than both big suites: one mechanism for five kinds of documents, for little work, because every editor is already live and shares one address.

What it costs, honestly:

- Open UDP and a public IP rule out some installs, and strict company networks can't join in v1. Calls are an option, not part of every Eigen.
- The waiting room is access code of our own, and it lets strangers onto a socket once a colleague says yes. It is where MiroTalk had its worst hole, so it gets a cold security review of its own.
- Media shares the machine with everything else Eigen does, so a busy call can slow a small server down.
- Safari gets no floating window, and phones get no "talk while editing".
- Every call problem becomes a support question for one maintainer.
- LiveKit's company is venture-funded (a $100M round in January 2026) and moving toward voice AI. The hedge is the Apache-2.0 server that Element, BigBlueButton, Proton and La Suite all depend on: a fork would have a community. LiveKit sees no names or accounts, so replacing it would touch the call window and the socket, not the access check.
- It covers part of the eighteen video rows of the [checklist](../FTM-CHECKLIST.md#video-meetings), to be scored again when it is built. Recording, transcription, dial-in and webinars stay out.

## Size and order

| Step | What | Size |
|---|---|---|
| 0 | A trial, thrown away: LiveKit in Docker with one published UDP port on a real server, joined from an office network, a home network, 4G, and the network the server itself stands in, where a router may not send traffic for its own public address back inside. Rootless Docker too. It decides whether the rest is worth building | S |
| 1 | The `calls` profile, setup's question and the image; `calls.db`, knocking, the socket, and the rule that colleagues join and everyone else knocks; Meet and its call window, with audio and the call's chat | L |
| 2 | The stage: showing a document to everyone, the notice and Ask for access, the lock with its Share dialog, New whiteboard, the hidden top bar, and a dev server on one address | M |
| 3 | Start a call from a document, with its list of people, and the notification that rings | S–M |
| 4 | The Call button in chat and the contacts menu | S |
| 5 | Follow me, in Slides and Vector first, then Docs, Sheets and Stickies | M |
| 6 | Join from a document that is in a call | S |
| 7 | The calendar: Add call, the live guest check and Join. Closed calls and the list of people come with it, as two columns in `calls.db` | M |
| 8 | Screen sharing, the camera, and the floating window | M |

Step 1 is a useful release by itself: New call, a link, and people who knock. Step 7 is the only one that needs rules 3 and 4 of the check, so it can wait until people ask for it.

## What needs the owner's yes

Decided on 17 Dec 2026: the app is called Meet, and a document on the stage opens only for those who may open it in Drive.

Product choices:

- Colleagues join any call with the link, unless it is closed. Everyone else knocks.
- Someone outside needs no account and no code, only a name and a colleague who lets them in.
- Only colleagues let people in and remove them, and a call runs only while a colleague is in it.
- The call's chat is gone when the call ends.
- You can ring only a team you are in, of at most 25 people. From a document you tick at most 24 colleagues by name, and nobody is ticked beforehand.
- Everyone who has a document open sees that a call is going on about it, and who is in it.
- Any colleague in the call may put a document on the stage, and someone outside may not.
- Others in the call see who can't open the document on the stage.
- A knock shows up a few seconds late, because someone outside gets no socket until they are let in.
- The public links switch also decides whether someone without a login may knock.

Each of these as its own question right before it is built (AGENTS.md Critical Rules):

- **A new database,** `calls.db` in a user's or team's Home, and in step 7 its two extra columns and **a migration of `calendar.db`:** the `callId` column on `resources`, with its index.
- **New routes:** make, list, change and delete a call, ring people, a team or a chat for it, knock on it without a login, and the call socket, which also takes someone without a login who was let in. The stage needs no route of its own.
- **A new image:** LiveKit server 1.14 or newer, built as `docker/livekit/` under an optional `calls` profile. Go, Apache-2.0.
- **A new package:** `livekit-client` (about 611 kB minified, 159 kB gzipped, 11 dependencies, to be measured again at the time), loaded only by the call window.
- **A LiveKit binary for dev and CI tests,** so the socket and its removals can be tested against the real thing.
- **Outward-facing changes:** Eigen's first published UDP port, the `/livekit/rtc*` forward in Caddy, and camera and microphone allowed under `/meet/*`.
- **The ROADMAP change:** the calendar-pack row "A video meeting link on an event" in [ROADMAP.md](../ROADMAP.md#calendar-pack) drops the outside video server an admin sets, and keeps Join buttons for incoming Google Meet and Teams invitations. A new ROADMAP-POST-1 row for calls, with this proposal as its spec. The "Connect, don't build" line for video in [FTM-CHECKLIST.md](../FTM-CHECKLIST.md) changes with it.

## Open questions

1. Is a separate call window good enough on a laptop with Safari, where there is no floating mini window? Google lives with the same gap.
2. Should someone who knocks while nobody is in the call reach the owner with a notification? It helps an early guest, and it lets anyone with the link ring you. The proposal says no.
3. Should a call ring the members' phones when no Eigen tab is open? That is the planned web-push service worker, not a new mechanism.
4. Which of these ideas are worth building after the steps above? The cursor of whoever is talking lights up in the document. After the call, its chat or event gets the list of what was shown, with a link to each document's history. A notes doc is made from a calendar event, with its guests filled in.

## Appendix: MiroTalk commits

Hashes are in github.com/miroslavpejic85/mirotalk (P2P, HEAD `62468dff`) unless marked SFU (github.com/miroslavpejic85/mirotalksfu, HEAD `dff53efa`).

- **The server believed the browser.** The `message` relay (`2e635da2`, 2023) let any connection inject events into any room until `9f3f8d45` (August 2026). `relaySDP` and `relayICE` forwarded to any connection until `4e40471a` (October 2026). Host rights by display name: `5eba541a`; SFU `a40392de`, really fixed 5.5 months later in SFU `245c9d4b`. The chat impersonation "fix" `c21d5818` (April 2023, cited for CVE-2024-44730) compared two attacker fields; the real fix is `3a4899db` (November 2026). An access check without `await` always passed: SFU `9cd85c7d`.
- **Logins on the page, not the connection.** `fdf0444a`, `be551d63`. Lobby peers could send and receive media: GHSA-6268-rqrh-9rf3, about 12 handlers patched, centralised five months later in SFU `3b850618`.
- **Private chat.** `handleDataChannelChat` in `public/js/client.js`: `if (msgPrivate && msgTo != myPeerName) return;`.
- **Cross-site scripting.** About twenty fixes, among them `04b544f3`, `6bbc7843`, `34758f28`.
- **Defaults and secrets.** Public default token secrets: SFU `bf5563ae`, `94263cfd`. A login token broadcast to the room: SFU `5a5ff401`, still leaking until SFU `23c7398c` (8 December 2026). Tokens and the room password sent to a webhook: `015bd251`.
- **Server-side URL fetching.** SFU `db03de02`, `72dbbf79`, `eed9ba2b`, `5252413e`; whiteboard images `4ab51eea`.
- **One message crashed the server.** `4547493d`, SFU `eefc116f`. Keeping healthy media workers alive when one dies was tried and rolled back the same day: SFU `29c70ac3`, `50c7730b`.
- **Reconnect.** Early connection candidates queued only from `035e2497` (May 2026); no ICE restart.
- **Safari and iPhone.** `87482738`, `2d7ca42a`; echo cancellation broken by `57504cb9`; SFU `a3fc400a`, `4120f937`; Chrome 148 broke SDP bundling: SFU `4c810378`.
- **Running a media server.** Wrong network card: SFU `3c630234`. One-port mode broke for several workers the day it shipped: SFU `8477707c`. mediasoup API breaks: SFU `fedde944`, `90d01c7e`, `71a7c69a`.

## Sources

- LiveKit self-hosting, ports and Docker networking: docs.livekit.io/transport/self-hosting/deployment/, /ports-firewall/, /vm/, /benchmark/. In github.com/livekit/client-sdk-js: `appendUrlPath` in `src/api/utils.ts` (address under a path), `RTCEngine.ts` (a leave the server asked for closes the client). In github.com/livekit/livekit: `tokenRefreshInterval`, `tokenDefaultTTL`, `RemoveParticipant` and the duplicate identity in `pkg/service/roommanager.go`, admin grants in `pkg/service/roomservice.go`, `isTokenRevoked` in `pkg/service/auth.go`, `revoke_token_ts` in `livekit_room.proto` of github.com/livekit/protocol, `node_ip`, `use_external_ip`, `auto_create`, `max_participants` and `token_revocation` in `config-sample.yaml` at v1.14.0.
- mediasoup on Bun: mediasoup.discourse.group/t/running-mediasoup-on-server-with-bun/5558 and /t/is-bun-compatible-with-mediasoup/6818.
- Nextcloud Talk: nextcloud-talk.readthedocs.io/en/latest/scalability/. Mattermost: github.com/mattermost/mattermost-webrtc (archived) and docs.mattermost.com/deployment-guide/calls/calls-deployment-guide.html.
- Element: element.io/blog/element-call-beta-3/. Proton: proton.me/blog/meet-security-model and `applications/meet/package.json` in github.com/ProtonMail/WebClients. La Suite Meet: github.com/suitenumerique/meet.
- Excel Live: support.microsoft.com/office/excel-live-in-microsoft-teams-meetings-a5790e42-7f75-4859-8674-cc3d07c86ede. PowerPoint Live: support.microsoft.com/en-us/topic/28b20e74-7165-499c-9bd4-0ad975d448ad.
- Slack huddles: slack.com/help/articles/4402059015315 and engineering.salesforce.com/iterating-towards-perfection-designing-slack-huddles-new-video-experience/. Google Meet in Docs: support.google.com/docs/answer/10540294.
- Browsers: w3c.github.io/webrtc-pc/ (calls only in windows); html.spec.whatwg.org/multipage/nav-history-apis.html (popup window features); wicg.github.io/document-picture-in-picture/ and developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/151; w3c.github.io/web-locks/; iPhone capture in hidden tabs: WebKit bugs 172200 and 198307 and `InterruptAudioOnPageVisibilityChangeEnabled` in WebKit's `UnifiedWebPreferences.yaml`.
- Calendar: rfc-editor.org/rfc/rfc7986.html; icscalendar.com/no-one-wants-to-adhere-to-a-standard/; workspaceupdates.googleblog.com/2025/09/meet-link-visible-other-calendar-apps-outlook.html.
- Google Meet's access types and knocking: support.google.com/meet/answer/9302870, support.google.com/a/users/answer/12172260, workspaceupdates.googleblog.com/2023/06/simplified-access-controls-for-google-meet.html.
- Eigen: `apps/api/src/routes/collab.ts` (`checkAccess`, `holdHome`), `apps/api/src/routes/auth.ts` (`optionalAuth`, `linkAuth`), `apps/api/src/lib/home/home.ts`, `apps/api/src/lib/home/get-home.ts` (`loadedHome`), `apps/api/src/lib/home/home-relay.ts` (`pushToHomes`), `packages/lib/src/types/drive-access.ts` (`isReference`, `readerRefs`), `apps/api/src/lib/user/references.ts` (`acceptReference`), `apps/api/src/lib/drive/drive.ts` (`getEffectiveMembers`), `apps/api/src/routes/drive-sharing.ts` (`permissions`, `request-access`), `packages/ui/src/components/drive/drive-access-dialog.tsx` (`requester`), `packages/lib/src/core/drive/drive-actions.ts` (`DRIVE_ACTIONS`), `packages/ui/src/components/layout/toolbar/file-menu.tsx`, `packages/ui/src/components/layout/app/app-shell.tsx`, `packages/ui/src/components/layout/app/request-access-view.tsx`, `apps/api/src/lib/core/window-limiter.ts`, `apps/api/src/lib/auth/access.ts` (`clientIpKey`), `apps/api/src/lib/config/server-settings.ts` (`arePublicLinksEnabled`), `apps/api/src/lib/calendar/schema.ts`, `apps/api/src/lib/calendar/events.ts`, `apps/api/src/lib/ical/ical-component.ts` (`restampResource`), `packages/lib/src/core/calendar/hooks/use-save-occurrence.ts`, `apps/api/src/lib/backup/archive-layout.ts`, `apps/api/src/lib/config/release.ts`, `docker/caddy/site.Caddyfile`, `packages/lib/src/types/public.ts`, [ACL.md](../ACL.md), [CALENDAR.md](../CALENDAR.md), [CHAT.md](../CHAT.md), [COLLAB.md](../COLLAB.md), [GUEST-ACCESS.md](../GUEST-ACCESS.md), [IDENTITY.md](../IDENTITY.md), [SELF-HOSTING.md](../SELF-HOSTING.md).
