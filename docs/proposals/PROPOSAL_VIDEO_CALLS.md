# Proposal: Calls in Eigen

How Eigen gets its own calls: talk while you work in a document, start a call from a document, a chat, a comment thread, a person or a meeting, and decide who may join with the access check chat already has. Every part a person sees is Eigen. A media server runs underneath as a Docker service, the way Postfix runs under mail.

**Status:** proposal. Nothing built. It changes the calendar-pack row "A video meeting link on an event" in [ROADMAP.md](../ROADMAP.md), which says Eigen hosts no video, and the "Connect, don't build" line for video in [FTM-CHECKLIST.md](../FTM-CHECKLIST.md).

## In short

1. **A call is a chat room's live mode.** Every call happens in a chat room: a room in the chat app, a comment thread, a meeting's room. The room is the call's file. Its people are the call's people, its messages are the call's chat, and posting a document in it is how you share a document in the call.
2. **Who may join is chat's own check.** Whoever may read the room joins the call; whoever may post in it speaks. Inviting someone is sharing the room. Unsharing removes them within 15 seconds. No call list, no host, no lobby.
3. **A call stays open while everyone works in a document.** Each app switch in Eigen loads a new page, which would end a call on that page. So the call lives in its own small window. Someone posts a document in the room, everyone clicks Open, and they edit together while the call keeps going.
4. **Calls start everywhere.** A document's Call button opens the chat with the document's people, found or made as **Start chat** does, and calls there. A comment thread is already a room. Calling a person goes through your chat with them. A calendar meeting gets its own room, shared with its guests. Outsiders join as Eigen guests, with an emailed sign-in code.
5. **The media layer is not ours to write.** LiveKit, an open-source media server (Apache-2.0), moves the audio and video. Eigen owns everything else: the button, the window, the people, the rules. Writing our own media server is the path MiroTalk shows the cost of ([below](#what-mirotalk-teaches)).

**Recommendation:** build it after 1.0, as a ROADMAP-POST-1 row with this proposal as its spec, once the network setup has been tried on a real small-office network.

## Words used here

- **WebRTC:** the browser's built-in way to send live audio and video.
- **Media server (SFU):** every browser sends its audio and video once to a server, which forwards it to the others. What every call service with more than a few people uses. LiveKit, Jitsi and mediasoup are media servers.
- **Mesh:** every browser sends to every other browser, with no media server. Fine for two people, falls over at four to six.
- **TURN:** a relay for people whose network blocks a direct connection, common on company networks.
- **UDP:** the kind of network traffic live media uses. A web server's reverse proxy doesn't carry it, so a media server needs its own open ports.

## Contents

- [Why a call needs its own window](#why-a-call-needs-its-own-window)
- [A call is a chat room's live mode](#a-call-is-a-chat-rooms-live-mode)
- [What the user sees](#what-the-user-sees)
- [How it works](#how-it-works)
- [Meetings in the calendar](#meetings-in-the-calendar)
- [What changes in what exists](#what-changes-in-what-exists)
- [What the operator pays](#what-the-operator-pays)
- [Shapes we rejected](#shapes-we-rejected)
- [What MiroTalk teaches](#what-mirotalk-teaches)
- [How others added calls](#how-others-added-calls)
- [Is it a good idea?](#is-it-a-good-idea)
- [What needs the owner's yes](#what-needs-the-owners-yes)
- [Open questions](#open-questions)
- [Appendix: MiroTalk commits](#appendix-mirotalk-commits)
- [Sources](#sources)

## Why a call needs its own window

Moving between Eigen apps loads a new page: the app switcher is a list of links (`packages/ui/src/components/layout/app/topbar.tsx`), and `openDocument()` sets `window.location.href`. Nothing on a page survives that.

A call belongs to one page and dies with it. Browsers allow a call only in a window, never in a background worker, and a running call can't be handed to the next page. Slack, Teams and Discord avoid this by being one page that never reloads. Turning Eigen into that (one outer page with every app in a frame) would rebuild every app for one feature.

What survives is **another window**. A window opened from a click keeps running while your main tab moves between apps. It holds the call, the microphone and the controls, and browsers keep its audio and video running in the background.

Chrome, Edge and desktop Firefox (from version 151) can also float a small always-on-top window (Document Picture-in-Picture). Opened from the call window, it stays over every app and every other program. That is how Google Meet does it. Safari and phones don't have it: there the call window is a small window or a tab, as Meet is in a separate tab, and closing it hangs up.

## A call is a chat room's live mode

A chat room in Eigen is a file in Drive: a container named like `Project.eigenchat`, with its messages in its own database ([CHAT.md](../CHAT.md)). Drive's sharing decides who is in it. Teams, guests, folders above it, trash and public links all come from Drive, and the room adds no access model of its own. That is already the answer to "who is in this call". So calls add no access model either:

> **Every call happens in a chat room. Whoever may read the room may join its call. Whoever may post in it may speak.**

The two halves are the checks the chat routes run today: reading a room goes through `SharedDrive.getChat`, which needs read and refuses a room in the trash; posting needs write (`drive.canWrite` in `apps/api/src/routes/chat.ts`). A call grants nothing a room's messages don't already give. Someone who may read the room's history may hear its call; someone who may post in it may speak in it. A room readable by link follows the same rule for the call as for its messages, so the room's own sharing is the one place to decide.

What this gives for free:

- **No call list to keep.** Inviting someone is sharing the room, or `/invite` in it. Removing someone is unsharing them.
- **No host, no lobby, no roles of its own.** Readers and posters, as in the room. A lobby exists to keep strangers out of a link anyone may hold. An Eigen call link only names a room, and the room's sharing decides.
- **Guests for free.** A room shared with an outside address is open to that guest, who signs in with an emailed code ([GUEST-ACCESS.md](../GUEST-ACCESS.md)).
- **A chat beside every call.** The links someone posts, "you're muted", the notes afterwards. The call's chat is the room, and it stays when the call ends.

Where a call starts:

| Start a call from | The room | Its people |
|---|---|---|
| A chat room | The room itself | The room's members |
| A comment thread | The thread, which is a room inside its document | The document's people |
| A document, sheet, deck, drawing or board | The chat with the document's people, found or made as **Start chat** does, with the document posted in it | The people you pick, starting from the document's |
| A person (the contacts menu, a profile card) | Your chat with them, as **Start chat** does | The two of you, or whoever that chat holds |
| A team | A chat of the team, as **Start chat** does | The team |
| A calendar meeting | The meeting's own room ([below](#meetings-in-the-calendar)) | The meeting's guests |

A document's Call button opens the new-chat wizard (`ChatCreateWizard`) with the document's people filled in. Its open-don't-duplicate rule applies: when a chat with exactly those people exists, the primary button opens it and calls there. Otherwise it makes the room, named after the document, posts the document in it and calls. So a quick call about a document is one click most of the time, and two people can still have a private call about a document thirty people share.

## What the user sees

- **A Call button** in every chat room's header, every comment thread, every document's toolbar, the contacts menu and the event detail. On a room with a running call, it shows the faces of the people in it and says Join. The chat app's room list shows which rooms have a call running.
- **A small call window.** It opens on a short check of microphone and camera, then joins. It shows the people in the call and, beside them, the room's messages. On Chrome, Edge and Firefox a Float button turns it into an always-on-top mini window with the faces and the mute button. On Safari it stays a small window.
- **The people in a call are Eigen people**: names, photos and colours come from `usePerson`, as in chat and the collab cursors.
- **Share a document by posting it.** In the call window's chat, attach a document as in any room. Everyone sees the card and clicks Open; it opens in a new tab, and they edit together while the call carries on. The card checks access as chat's cards do, so someone without access sees Request access. People who join later see the card too. Nobody's tab is moved for them, so a half-written mail is never lost.
- **A call rings.** Starting a call in a room notifies its members: "Reinder started a call in Project", with Join. When the call ends, the same notification becomes "Call in Project ended" or "Missed call from Reinder".
- **One call at a time.** Joining a second call asks "Leave your other call and join this one?". Opening the same call in another window moves it there, and the old window says "This call moved to another window".
- **Readers listen.** Someone who may read the room but not post in it joins with a microphone they can't turn on, as they read a room they can't post in.
- **Audio first,** then screen sharing, then camera. Desktop browsers. Up to about 25 people. No recording, no end-to-end encryption, no phone dial-in, no AI.
- **Phones** can join as a call tab, nothing more: iPhone Safari mutes the microphone and camera while the tab is hidden, so "talk while editing" can't work there.

## How it works

### LiveKit as a Docker service, Eigen as the app

LiveKit is one Go binary, Apache-2.0, with reconnect, quality layers and TURN built in. It runs under a `calls` compose profile, chosen in `./eigen setup` as the `spam` profile is for rspamd and Valkey. It is to calls what Postfix is to mail: it moves the bytes, and knows nothing about people, rooms or rules. The browser talks to it through `livekit-client`, its protocol library. Every screen is built from `packages/ui`; LiveKit's ready-made React components are not used.

A LiveKit room's name is derived from the chat room's key, `{ownerId, mountId, chatId}`, the triple every chat route already uses. Nothing about a call is stored in Eigen, so there is no migration.

### One socket per call window, built like collab's

The collab socket already solves "keep checking that this person may still be here" (`apps/api/src/routes/collab.ts`): it lives in the Home its URL names, checks the session and the access when it opens and every 15 seconds after, holds the Home while it is open, and closes with its own code when access is gone. A call uses the same shape:

- **`WS /call/:ownerId/:mountId/:chatId`.** The call window opens it. The route opens the Home its URL names, runs chat's checks (read to join, write to speak) and answers with a LiveKit join token for that one room. There is no separate token route.
- **The token** is a standard signed JWT, a few lines of code; the API needs no JWT library. It names the person as `referenceOfUser(user)` and nothing else about them, because LiveKit shows a person's attributes to everyone in the room; a session id there would be the broadcast-token hole MiroTalk had. It grants subscribe, publish only to someone who may post, and nothing more. The person can't change their own name or attributes (`canUpdateOwnMetadata: false`). It is short-lived, since it only has to get the person in; LiveKit renews it while they stay.
- **Every 15 seconds** the socket checks the session and the room's access again, as collab's does. When either is gone, the Home removes the person from LiveKit (`RemoveParticipant` on LiveKit's admin API) and closes the socket. Signing out ends the call. Losing write mutes them (`UpdateParticipant`).
- **The socket is the presence.** The Home keeps, per room, the people with an open socket. A person whose socket closes is removed from LiveKit, unless another window of theirs still holds one. While a room has sockets, the same 15-second tick asks LiveKit who is in the room and removes anyone without a socket, so a reused token, or a client that skipped the socket, is out within 15 seconds.
- **A restart drops the sockets, not the call.** Media keeps flowing through LiveKit while the API restarts; the call windows reconnect their sockets, as collab's reconnect.

The Home holds itself open while a call's socket is open (`drive.holdHome`, as collab does). Everything runs in the Home that owns the room, so nothing reaches another owner's data outside `home-relay.ts`. LiveKit's admin API is plain JSON over HTTP on the internal Docker network, with short-lived admin tokens per room, signed the same way.

### Who is in a call, and ringing, travel like chat messages

When a room's set of people changes, the Home sends a `call:` event over SSE to the room's members (`getEffectiveMembers`, then `broadcastToOwnerAndMembers`), the way a chat post reaches them ([SSE.md](../SSE.md)). A page that opens reads the current faces from `GET /call/:ownerId/:mountId/:chatId`, behind the same read check, answered from the Home's set. One hook, `useCall(room)` in `packages/lib/src/core/call/hooks/`, does both, and every Call button and the room list use it. The faces are exact, since they are the open sockets.

Ringing comes from the same place. When the first person who may post opens a socket on an empty room, the Home sends one notification to the room's members through `pushToHomes`, as chat's notifications go, tagged with the room. When the last socket closes, a notification with the same tag replaces it, since a repeat of a tag always replaces the older one (`notification-center.ts`). A reader can't ring a room.

### The call window is a page of the chat app

The call window is a route of the chat app, `/chat/call/:ownerId/:mountId/:chatId`: the tiles and the room's messages, without the sidebar. A Call button opens it as a popup with a size (`window.open(url, '_blank', 'popup,width=…,height=…')`); a link in a mail or a calendar opens it as a normal tab, which works the same. It is a page in an app that exists, so there is no new build, image or release step for it.

Its first screen exists because the microphone, screen sharing, sound and the floating window all need a click inside this window. It checks the microphone and camera locally. A failed join names its cause from LiveKit's error, such as "Your network blocks calls; ask your administrator", instead of a generic failure. Permission errors arrive sorted by cause (`MediaDeviceFailure`), so only their wording is ours. What a component library would have given, we write in `packages/ui`: a device picker (`Room.getLocalDevices`, `switchActiveDevice`), the "click to hear sound" button (`room.startAudio()`), the speaking ring (`ActiveSpeakersChanged`) and the tiles (`track.attach`).

### One call per person, without tabs talking to each other

Two windows in the same call share an identity, so LiveKit drops the older one with the reason `DUPLICATE_IDENTITY`, and that window shows "This call moved to another window" instead of reconnecting. That is Meet's "Bring the call here", for free. A window for a different call checks a browser lock (`navigator.locks.request('eigen-call', { ifAvailable: true }, …)`). If another call window holds it, it asks before taking it over (`steal: true`). The old window's lock request then fails, and on that it leaves its call. Locks are shared by every window of one site, popups included, and every call window lives under `/chat/call/`, so this also works in dev, where each app has its own port.

## Meetings in the calendar

**A meeting has its own room.** **Add call** on an event makes a chat room named after it in the organiser's `chats` folder, one per event or per repeating series, and shares it with the guests through the share route that exists: a member by account, an outside address as a guest. The organiser owns the room, so they hold the right to share it. The event points at the room, and from then on the meeting's call is that room's call, with every rule above. The room is never an existing chat or document: then everyone in it is there for this meeting, and nobody needs write on an agenda to speak.

**Guest changes ask; nothing syncs in the background.** When the organiser saves new guests from the web, Eigen asks "Share the call with these 2 guests?"; a removed guest, "Also remove Anna from the call?". The room is the meeting's own, so the answer is never ambiguous. A guest added another way, such as from Apple Calendar or Thunderbird, meets the room's Request access when they try to join, which reaches the organiser. A guest list and a room's sharing are different kinds of list (guests per date of a series, replies from other servers, edits from clients Eigen hears nothing from), so they are kept apart on purpose, with the organiser as the bridge.

**Outside guests are Eigen guests.** Sharing the room with an address makes them a guest, as sharing a document does. They open the Join link, sign in with an emailed code, and they are in. On a server with closed guest signup, an admin admits them first (`needsGuestAdmission` in `apps/api/src/lib/drive/sharing.ts`); an organisation that forbids outside sharing gets no outside guests in its calls either. Meet and Teams ask nothing of an invitee; Eigen asks for one code. That is the price of no anonymous door, and it is the door guests already use.

**The link is a standard property.** The call is the event's `CONFERENCE` property (RFC 7986): `https://<domain>/chat/call/<ownerId>/<mountId>/<chatId>`. It only names the room; the room's sharing decides who gets in, so an editor who points it elsewhere gains nothing. Almost no other calendar reads `CONFERENCE`: Google writes `X-GOOGLE-CONFERENCE`, Outlook `X-MICROSOFT-*`, and both repeat the link in the description. So every write of an event with a call puts the link in three places, from the one `CONFERENCE` line:

1. `CONFERENCE;VALUE=URI;FEATURE=AUDIO,VIDEO;LABEL=Join call:<url>`, for clients that follow the standard.
2. `DESCRIPTION`: a first line `Join: <url>`. Every client shows it.
3. `LOCATION`: the link, when the organiser typed no place. Phones show it on the lock screen.

Three writers need it: the stored event (`apps/api/src/lib/ical/ical-component.ts`, which writes `URL` today), the mailed invitation, which is built fresh from rows (`serializeEventForImip`, `apps/api/src/lib/calendar/imip.ts`), and members' in-app copies, whose data today carries only the organiser and the guest list (`requestedEvent`, `invite-propagation.ts`). Google, Apple and Outlook show their own Join button only for domains they know, so for them it stays a plain link.

**Reading other people's invitations.** An invitation from Google or Outlook carries a Meet or Teams link. Eigen reads `CONFERENCE`, `X-GOOGLE-CONFERENCE` and the `X-MICROSOFT-*` fields, looks for known meeting links in `LOCATION` and `DESCRIPTION`, and shows one Join button, which opens their meeting. That is reading what others send, like opening a `.docx`. The match is on the parsed hostname, so `meet.google.com.evil.example` gets no button. This part needs no calls and belongs in the calendar pack, together with making links in events clickable.

## What changes in what exists

- `docker/caddy/site.Caddyfile`: `Permissions-Policy` blocks camera and microphone on every page today. Pages under `/chat/call/*` allow them for the site itself; every other page keeps the block. This limits damage but is not a wall: once a person allowed the microphone, a script on any page of the site could open a call window.
- Caddy forwards `/livekit/*` to the container. The LiveKit client builds its address from that base and talks only there, so the content security policy stays `connect-src 'self'`. Media is not covered by that policy. The access log for `/livekit/*` drops the query string, because the client sends its token there. Operators on the `static` profiles, who run their own web server, add the same forward, and setup says so.
- `docker/livekit/`: Eigen builds every image it ships (`ghcr.io/eigen-is/eigen/<name>`), so an eighth image means a Dockerfile, `IMAGE_NAMES` in `apps/api/src/lib/config/release.ts`, `IMAGES` and `ADDED_IMAGES` in `eigen`, the publish workflow and the release gate.
- `docker-compose.yml`: the `livekit` service under the `calls` profile, with 7881/tcp and one UDP port (7882) published from the container. Its public address is `rtc.node_ip`, which must be an IP address.
- `./eigen setup`: one question, "Offer calls?". It adds the profile, generates LiveKit's key and secret into `.env.production` as it does `RSPAMD_PASSWORD`, looks up `DOMAIN`, shows the IP and asks the operator to confirm it, since a domain behind Cloudflare points at Cloudflare. An operator on a changing IP chooses "look it up at every start" instead, which asks a public STUN server. Changing `COMPOSE_PROFILES` recreates Postfix ([SELF-HOSTING.md § Compose profiles](../SELF-HOSTING.md#compose-profiles)), which is known and harmless.
- `PublicConfig` gets `callsEnabled`, next to `mailEnabled`. Without the profile no Call button shows, and an event's Add call is hidden.
- Chat: the room list and the room header read `useCall`. The wizard learns a "call" intent: filled with a document's people, and with Call as its primary action.

## What the operator pays

Calls ask for things the rest of Eigen never needs:

- **Open UDP on the host.** 7881/tcp and 7882/udp, published straight from the container. Today Eigen publishes no UDP port at all. LiveKit's own guide recommends host networking under Docker; publishing one multiplexed UDP port from a bridge network is what we'd ship, and the first thing to test. Rootless Docker's port driver needs its own test for UDP.
- **A public IP.** An install behind Cloudflare Tunnel or any proxy that passes only web traffic cannot offer calls. Setup says so, and a failed join names the cause. A changing home IP breaks calls until the address is looked up again.
- **IPv4 only.** Eigen's Docker network has no IPv6.
- **No TURN on port 443 in v1.** People on company networks that block everything but web traffic can't join. Port 443 is Caddy's, and stock Caddy can't hand a connection on by name without a plugin, so TURN on 443 needs a second IP. TURN on its own port helps networks that are strict but not that strict.
- **Bandwidth.** A 10-person call with every camera on is roughly 20 to 40 Mbit/s of server upload (an estimate). Audio-only, the default, is a small part of that.
- **A new kind of support question.** "I can't hear anyone" depends on the user's network, browser and firewall, none of which Eigen controls.
- **LiveKit upgrades,** like every image Eigen ships.

An operator who says no to "Offer calls?" pays nothing, and their users see no Call button.

## Shapes we rejected

- **Calls on any Drive path** (a document, a folder, a team drive). Then a document's call holds everyone the document is shared with, so there is no private call about a shared document; it needs its own ringing rule, its own presence for thirty people and a second way to chat beside it. A room is the call's natural home, and a document's Call button reaches one.
- **A `.eigencall` file per call, temporary or kept.** A call stores nothing, so the file would be an empty container carrying only its sharing: a chat room without messages. It costs a new Eigen file type (a frozen extension and MIME type, Drive menus, copy and move rules, search, WebDAV), and "temporary" needs a cleanup job and breaks links mailed days before a meeting. A sharing list copied from a document drifts, and inside the document it can only add people, never narrow them, since access in Drive is additive. The chat room already is the call's file.
- **A call rule of its own,** such as "only those it is shared with by name". It would be a third rule beside chat's and collab's, and a link member of a room would see a call they can't join.
- **"Readers listen" on a document.** A client you share a deck with read-only could never speak. In a room the mapping holds, because posting is speaking.
- **A call list, hosts or a lobby.** A second access model beside the ACL, with its own invites, its own revocation and its own bugs. That is where most of MiroTalk's holes were.
- **A meeting whose access follows the guest list, or a meeting pointing at an existing chat or document.** A guest list changes from places Eigen never hears from, an ACL entry doesn't record who added it, and an existing room has people who aren't there for the meeting. The meeting's own room, with the organiser asked on each change, has none of these.
- **A loop that polls LiveKit and checks every person through the home relay.** It asks each owner's Home a different question, keeps Homes awake by polling them, drops a slow Home's answer without saying whether that means kick or keep, and only knows the faces 15 seconds late. The socket in the room's Home knows exactly, at once.
- **Sharing a document over LiveKit's data channel.** People who join later never see it, and it duplicates what a chat post with a document card already does.
- **A separate call app.** A new build, image and release step, and a chat to rebuild beside the tiles. The chat app's room page in call mode has both.
- **Linking out to Jitsi, Zoom or BigBlueButton as Eigen's calls.** Another product's screens, and no say over who is in the call. An organiser can still paste any meeting link into an event; it shows as a link.
- **Our own media server inside the API**, on mediasoup or a TypeScript WebRTC library. Media in the same process as every request, and signalling, rooms and reconnect to write ourselves: the code where MiroTalk's bugs lived. mediasoup also needs a Node process beside Bun.
- **LiveKit's ready-made React components.** Their look, their device pickers, their CSS, and a JWT library in the bundle. The parts we'd take are a few dozen lines each on `livekit-client`.
- **The call in a side panel of the document,** as in Google Docs. It dies on the first click into another app and then needs a pop-out that reconnects. Two mechanisms for one feature.
- **Rejoining on every page load.** About a second of silence and a fresh microphone each time you switch apps.
- **One outer page with every app in a frame.** It survives navigation, but frames every app: history, focus, clipboard, fullscreen and permissions all get a second path.
- **A named call window** (`window.open(url, 'eigen-call')`). Opening a URL into an existing named window reloads it, which drops the call.
- **Mesh with no media server.** Free only until the fourth camera, and it still needs TURN, which is a server anyway.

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
| Logins guarded the web pages, not the connection behind them. Access was checked separately in each of 93 handlers, and some were missed. | People waiting in the lobby could still see and hear the call. | One socket checks before anything else, and keeps checking. |
| "Private" chat was sent to everyone and hidden on arrival by name. | Anyone with the browser's developer tools reads every private message. Still true today. | The call's chat is the room, whose whispers the server routes. |
| Web pages were built from strings that contained people's names and messages. | About twenty cross-site scripting holes from 2022 to 2026. | React shows text as text. |
| Default secrets, a TLS key in the repository, a login token broadcast to the whole room. | Anyone could make themselves host on a default install. | The media server's secret is generated at setup and read only by the API and the media server. Nothing about a person but their reference reaches the room. |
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
| Google Docs | A Meet panel inside the document | Multi-page like Eigen: the call lives in one tab at a time, and "Bring the call here" moves it. |

The small teams that built media moved off it. The ones that kept it are funded teams whose product it is. The newest suites (Element, Proton, La Suite) run their own product, with their own access rules, on LiveKit. Slack and Teams both tie a call to a conversation, as this proposal does.

## Is it a good idea?

**Our own media server or a MiroTalk clone: no.** The media layer is a product of its own. The small teams that tried to own it moved off it, and MiroTalk shows what it costs one person who stays: two products, about 58,000 lines of browser code, 6,500 commits, and a 2026 spent closing old holes.

**Eigen calls in chat rooms, on LiveKit: yes.** The part that makes calls good is the part only Eigen can do: a call that belongs to a conversation about the work, whose people are that conversation's people, with no second access model. The code we own stays small and reuses what is tested: chat's checks, collab's socket shape, chat's notifications and document cards, SSE, guests and identity. New are one socket route, one read, one hook, one button, one page in the chat app, and the calendar's Add call.

What it costs, honestly:

- Open UDP and a public IP rule out some installs, and strict company networks can't join in v1. Calls are an option, not part of every Eigen.
- Safari gets no floating window, and phones get no "talk while editing".
- Every call problem becomes a support question for one maintainer.
- LiveKit's company is venture-funded (a $100M round in January 2026) and moving toward voice AI. The hedge is the Apache-2.0 server that Element, BigBlueButton, Proton and La Suite all depend on: a fork would have a community. LiveKit sees only room keys and references, so replacing it would touch the call page and the socket, not the access model.
- It covers about eight of the eighteen video rows of the checklist (158, 162 to 164, 166, 173, 175, plus chat's row 196), more with guests in meetings. Recording, transcription, dial-in and webinars stay out.

## What needs the owner's yes

Product choices:

- Every call happens in a chat room, with chat's checks: read to join, post to speak.
- A document's Call button opens the chat with the document's people.
- A meeting gets its own room, shared with its guests on the organiser's yes.

Each of these as its own question right before it is built (AGENTS.md Critical Rules):

- **The ROADMAP change:** the calendar-pack row drops "Eigen hosts no video" and keeps clickable links and Join buttons for incoming Meet and Teams invitations. A new ROADMAP-POST-1 row for calls, with this proposal as its spec. The checklist's "Connect, don't build" line for video changes with it.
- **A new image:** LiveKit server, built as `docker/livekit/` under an optional `calls` profile. Go, Apache-2.0.
- **A new package:** `livekit-client` (about 611 kB minified, 159 kB gzipped, 11 dependencies, to be measured again at the time), loaded only by the call page.
- **A LiveKit binary for dev and CI tests,** so the socket and its removals can be tested against the real thing.
- **Two new routes:** the call socket and the read of who is in a call.
- **Outward-facing changes:** Eigen's first published UDP port, the `/livekit/*` forward in Caddy, and camera and microphone allowed under `/chat/call/*`.

No migration: a call is a room's live mode, nothing about it is stored, and a meeting's call is a `CONFERENCE` line in the event Eigen already stores.

## Open questions

1. Is a separate call window good enough on a laptop with Safari, where there is no floating mini window? Google lives with the same gap.
2. A small mute and leave control in every Eigen page's top bar, kept in step with the call window over `BroadcastChannel`. It works in production, where every app is one site, but not in dev, where each app has its own port. Worth it, or is the floating window enough?
3. Should a meeting's room stay after the meeting, as in Teams, or go to the trash with the event? Keeping it keeps the notes and links people posted.
4. Should a room's call ring the members' phones when no Eigen tab is open? That is the planned web-push service worker, not a new mechanism.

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

- LiveKit self-hosting, ports and Docker networking: docs.livekit.io/transport/self-hosting/deployment/, /ports-firewall/, /vm/, /benchmark/. In github.com/livekit/client-sdk-js: `appendUrlPath` in `src/api/utils.ts` (address under a path), `RTCEngine.ts` (`DUPLICATE_IDENTITY`). In github.com/livekit/livekit: `tokenRefreshInterval` in `pkg/service/roommanager.go`, admin grants in `pkg/service/roomservice.go`, `node_ip` and `use_external_ip` in `config-sample.yaml`.
- mediasoup on Bun: mediasoup.discourse.group/t/running-mediasoup-on-server-with-bun/5558 and /t/is-bun-compatible-with-mediasoup/6818.
- Nextcloud Talk: nextcloud-talk.readthedocs.io/en/latest/scalability/. Mattermost: github.com/mattermost/mattermost-webrtc (archived) and docs.mattermost.com/deployment-guide/calls/calls-deployment-guide.html.
- Element: element.io/blog/element-call-beta-3/. Proton: proton.me/blog/meet-security-model and `applications/meet/package.json` in github.com/ProtonMail/WebClients. La Suite Meet: github.com/suitenumerique/meet.
- Slack huddles: slack.com/help/articles/4402059015315 and engineering.salesforce.com/iterating-towards-perfection-designing-slack-huddles-new-video-experience/. Google Meet in Docs: support.google.com/docs/answer/10540294.
- Browsers: w3c.github.io/webrtc-pc/ (calls only in windows); html.spec.whatwg.org/multipage/nav-history-apis.html (popup window features); wicg.github.io/document-picture-in-picture/ and developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/151; w3c.github.io/web-locks/; iPhone capture in hidden tabs: WebKit bugs 172200 and 198307 and `InterruptAudioOnPageVisibilityChangeEnabled` in WebKit's `UnifiedWebPreferences.yaml`.
- Calendar: rfc-editor.org/rfc/rfc7986.html; icscalendar.com/no-one-wants-to-adhere-to-a-standard/; workspaceupdates.googleblog.com/2025/09/meet-link-visible-other-calendar-apps-outlook.html.
- Eigen: `apps/api/src/routes/chat.ts` (read and post checks), `apps/api/src/lib/drive/shared-drive.ts` (`getChat`), `apps/api/src/routes/collab.ts` (`checkAccess`, `holdHome`), `apps/api/src/lib/chat/chat.ts` (who a post notifies), `apps/api/src/lib/drive/drive.ts` (`getEffectiveMembers`), `apps/api/src/lib/drive/sse-events.ts` (`broadcastToOwnerAndMembers`), `apps/api/src/lib/notification-center/notification-center.ts` (a tag replaces), `apps/api/src/lib/drive/sharing.ts` (`needsGuestAdmission`), `apps/api/src/lib/ical/ical-component.ts`, `apps/api/src/lib/calendar/imip.ts`, `apps/api/src/lib/calendar/invite-propagation.ts`, `apps/api/src/lib/config/release.ts`, `docker/caddy/site.Caddyfile`, `packages/ui/src/components/chat/chat-create-wizard.tsx`, `packages/lib/src/types/public.ts`, [CHAT.md](../CHAT.md), [ACL.md](../ACL.md), [COLLAB.md](../COLLAB.md), [COMMENTS.md](../COMMENTS.md), [CALENDAR.md](../CALENDAR.md), [GUEST-ACCESS.md](../GUEST-ACCESS.md), [IDENTITY.md](../IDENTITY.md), [SSE.md](../SSE.md), [STORAGE.md](../STORAGE.md), [SELF-HOSTING.md](../SELF-HOSTING.md).
