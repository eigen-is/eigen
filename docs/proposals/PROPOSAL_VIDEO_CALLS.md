# Proposal: Calls in Eigen

How Eigen gets audio and video calls: start a meeting with one click, send its link or put it on a calendar event, and work together in a real document while you talk. Every part a person sees is Eigen. A media server runs underneath as an optional Docker service, the way Postfix runs under mail.

**Status:** a proposal, partly built. The `poc/calls` branch holds the first part, which is kept and built on. The rest of this text describes the whole plan, so check this list before you count on something:

- **Built:** `calls.db` and the three types, Ready to join?, knocking, visitors, removing someone, audio, camera and screen sharing, a shared document with the faces floating or in a sidebar, the window above other programs, the page after the call, and [an event's call in the calendar](#meetings-in-the-calendar).
- **Not built in Meet:** the menu with the title, who can join and Delete, turning knocking off, the chime and notification for a knock, messages, Follow, and Meet in the command palette.
- **Not built elsewhere:** huddles, rings, Insert meeting link in Mail, Call in Contacts, default devices in Space, and starting from a document.
- **Not built for the operator:** the `calls` Compose profile with setup's question, our own LiveKit image and the test in Admin, and counting `calls.db` toward storage.

## In short

1. **Every call is a Meeting:** a small stored row with a link. You make one for now, for later, or on a calendar event, as in Google Meet.
2. **The Meeting says who walks in.** It is Open, Trusted or Restricted. Everyone else knocks, and a visitor only types a name.
3. **The call lives in Meet's own tab.** Start an instant meeting starts it right there. During a call, every link to another app opens a new tab, so the call goes on.
4. **You share a document, not a picture of it.** The real editor opens inside the call for everyone, with the faces floating over it. Sharing it in a call gives nobody access to it.
5. **A huddle is a Meeting that belongs to a chat.** The chat's tab becomes the call, with the chat beside the faces, and whoever is in the chat walks in.
6. **A huddle's messages are its chat, and stay.** In any other call they are gone when it ends, and look and work as in Chat, emotes included ([how](#messages-in-a-call-that-is-not-a-huddle)).
7. **Little is stored.** Meetings are rows in a small `calls.db`. Who is in a call now lives in the media server, never in a database.
8. **The media layer is not ours to write.** LiveKit, an open-source media server (Apache-2.0), moves the audio and video, under a `calls` Compose profile that setup asks about. Without it Meet is hidden.

**Before the built part can ship** it needs the trial on a real server and the operator's side: the `calls` Compose profile, setup's question, the image and the test in Admin (steps 0 and 1 of [Size and order](#size-and-order)).

## Words used here

- **Meeting:** a small stored row with a random link. It can hold a call now, next week and again after that.
- **Call:** the people who are in a Meeting at this moment.
- **Huddle:** a Meeting that belongs to a chat.
- **Colleague:** anyone with an account on this server that is not a guest account.
- **Guest account:** an outside person who signed in with an emailed code ([GUEST-ACCESS.md](../GUEST-ACCESS.md)).
- **Visitor:** someone who is not signed in.
- **Knock:** ask the people in the call to let you in.
- **Meet:** Eigen's app for calls, `eigen|meet>`. Google's product is always written as Google Meet here.
- **WebRTC:** the browser's built-in way to send live audio and video.
- **Media server (SFU):** every browser sends its audio and video once to a server, which forwards it to the others. LiveKit, Jitsi and mediasoup are media servers.
- **TURN:** a relay for people whose network blocks a direct connection, common on company networks.
- **UDP:** the kind of network traffic live media uses. A web server's reverse proxy doesn't carry it, so a media server needs its own open ports.

## Contents

- [What the user sees](#what-the-user-sees)
- [Who gets in](#who-gets-in)
- [Meetings in the calendar](#meetings-in-the-calendar)
- [Huddles](#huddles)
- [Rings and notifications](#rings-and-notifications)
- [Later: start from a document](#later-start-from-a-document)
- [What calls add in each app](#what-calls-add-in-each-app)
- [Better than Google Meet and Teams](#better-than-google-meet-and-teams)
- [How it works](#how-it-works)
- [What the proof of concept showed](#what-the-proof-of-concept-showed)
- [What changes in what exists](#what-changes-in-what-exists)
- [What the operator pays](#what-the-operator-pays)
- [Alternatives, and why not](#alternatives-and-why-not)
- [What MiroTalk teaches](#what-mirotalk-teaches)
- [How others added calls](#how-others-added-calls)
- [Size and order](#size-and-order)
- [What needs the owner's yes](#what-needs-the-owners-yes)
- [Weak points and open questions](#weak-points-and-open-questions)
- [Appendix: MiroTalk commits](#appendix-mirotalk-commits)
- [Sources](#sources)

## What the user sees

The owner asked on 23 December 2026 that these screens copy Google Meet: the same parts and words, built from Eigen's own components, shapes, colors and layout. Where the two differ, Eigen's other apps win, so New is in the sidebar and no field or button is a pill. Only the round microphone and camera buttons are Google's. What Google has and Eigen doesn't is left out, such as notes by an AI and backgrounds.

### Meet's home

Meet's home is for colleagues. A guest account has no calendar and makes no Meeting, so it goes on to Drive, and uses Meet only through a call's link. The sidebar holds **New**, as in every app. **New** opens a menu:

- **Create a meeting for later** makes a Meeting and shows its link in a dialog, "Here's your joining information", with a copy icon. Nobody is in it yet. The link works whenever you want.
- **Start an instant meeting** makes a Meeting and takes you into its call at once, in the same tab.
- **Schedule in Calendar** opens a new event that already has a call ([Meetings in the calendar](#meetings-in-the-calendar)).
- **Join with a link** opens a dialog with a field for the link. A link of a call on this server opens its "Ready to join?" screen, and anything else says so under the field. Google Meet keeps this field on the page, but a link is mostly clicked where it was sent, so here it takes no room.

The page itself shows the meetings from your calendar for the coming week, or for other days, as Calendar's schedule does and under the same toolbar, each with Join ([CALENDAR.md](../CALENDAR.md#an-events-call-is-a-meeting-in-the-calendars-home)). One that is on now stands out, and so does one with people in its call, whom it names. Without any, the page shows the same sentence as an empty folder in Drive. The page doesn't list Meetings without an event. You come back to one of those through its link, as in Google Meet.

### Ready to join?

Eigen's top bar stands over this screen, the call and the page after it. Every link opens this screen first. Only an instant meeting skips it, since its maker just asked to start. The tab remembers that once, and the link never says it. Nobody in the call sees or hears you here.

- **Left, your own picture:** a large preview of your camera with your name at its top, and the microphone and camera buttons on it at the bottom, with the live level of your microphone. Both start on, as in Google Meet, and you join as you set them. Under the preview stand three menus: microphone, speaker and camera.
- **Right, the call:** "Ready to join?", the faces and names of who is in the call, or "No one else is here", and one large button. Only a colleague sees who is there, since nobody in the call can see who looks. It reads **Join now** for whoever walks in, **Ask to join** for whoever knocks, **Wait to join** while the call hasn't started, **Switch here** when you are in this call in another tab or on another device, **Leave and join** when this browser is in another call, and **Try again** when the call is full or nobody can take the knock. A new visitor to an Open meeting reads Ask to join too, since the server knows them only once they gave a name, and walks in as they click.
- **Someone who has to knock** learns nothing of the call before they are in: not its title and not who is there.
- **A visitor** types their name above the button, and finds **Log in** at the right of the top bar, where everyone else has their account.
- **While you wait** to be let in, or for the call to start, your preview stays and the right side says what you wait for. Once you are let in, you join at once. The page has one microphone and one camera, which this screen and the call share, so what you set in one is what the other shows. Both are turned off when you leave, are refused or close the page.
- **When the browser blocks the camera or the microphone,** the preview says so and you can still join.

### After the call

**Leave** shows "You've left the meeting" with **Rejoin** and **Return to home screen**. A ring at the top left counts down from 60 seconds, "Returning to home screen", and then goes there. Rejoin opens "Ready to join?" again. A guest account or a visitor has no home screen, so they see only Rejoin. The same page, with its own words and no countdown, tells you that you were refused, that the call ended, that it never started or that you joined in another tab. Someone who was refused gets no Rejoin.

### A call that just started

You see yourself, and a card "Your meeting is ready" with the link and a copy icon, who can join, and **Share a document**. Only a colleague gets the card. It goes away when you close it or when someone comes in, and doesn't come back when they leave.

### The call

- **Eigen's top bar stays:** the logo, the app switcher, the title and your account.
- **The call buttons sit in a footer, in the center:** microphone, camera, Share, More and Leave. They never hide, move or cover anything. The time and the meeting's name are at the left, the number of people at the right.
- **Every link to another app opens a new tab,** the app switcher included, so reading your mail doesn't end the call. The other tabs show nothing of the call. Closing or reloading the call's own tab asks first.

Under More, whoever may change the Meeting finds its title, who can join, and Delete.

### Share a document

**Share** offers your screen, and to a colleague also a document. A phone's browser can't share its screen, so there it offers only the document. You pick a document from Drive, and it opens for everyone in the call: the real editor, where everyone sees each other's cursors and can work as far as their own access allows. The document fills the page, without its own Eigen top bar.

The faces float over it in a small panel. You drag it to any corner, or drop it on the left or right edge to make it a sidebar. A button does the same, and picks the right side. The messages share that sidebar, under the faces. Floating is the default, because a sidebar makes a slide about 30% narrower on a laptop. A phone has no room for one, so there they only float.

**Sharing never gives access.** Someone who may not open the document gets Eigen's normal "You need access" page in its place, with **Request access** and without the title. A visitor reads "Sign in to Eigen to see it". So before you show something to a client who has no access, share it with them or share your screen.

**Back to the people** hides the document for you and keeps it open. One document is shared at a time, and a shared screen goes in front of it.

Later, **Follow** makes your view go where the presenter's goes, and a click on a face jumps to that person's cursor.

### In every call

- **Audio, camera and screen sharing.** A shared screen favours sharp text over smooth motion.
- **Your devices are remembered.** You join as you set the microphone and the camera on [Ready to join?](#ready-to-join), and an instant meeting starts with both on. When five or more people are there already, that screen starts with the microphone off. You always see a live level for your own microphone, so "can you hear me?" has an answer on screen.
- **You can see who is really who.** A colleague shows with their name and photo. A guest account shows its name with "guest" beside it, and a visitor the name they typed with "visitor" beside it, always.
- **Messages** are gone when the call ends, and the box says so. Only a huddle keeps them. Someone who comes late sees what was written before.
- **Writing takes a login, as in a document.** A guest account writes like everyone else. A visitor talks and listens, and reads "Sign in with a code to write". Signing in loads the page again, so the page offers it before they join too.
- **Float above other programs.** On Chrome, Edge and Firefox the faces can move to a small window that stays on top of every program. Safari has no such window.
- **One call at a time in a browser.** Joining a second one asks "Leave your other call and join this one?". Opening the same call in another tab offers **Switch here**, and only that click moves it.
- **At most 25 people,** of whom at most 10 visitors from one internet address, so one visitor with many names can't fill a call. No recording, no end-to-end encryption, no phone dial-in, no AI.
- **Phones** join in a browser tab. A shared document takes the phone's layout, with one face over it.

## Who gets in

**One rule: if the Meeting is open to you, you walk in. Otherwise you knock.**

| Type | Who walks in | Who knocks |
|---|---|---|
| **Open** | Anyone with the link | Nobody |
| **Trusted** (the default) | Colleagues, and whoever is invited | Everyone else |
| **Restricted** | Only whoever is invited | Everyone else |

**Invited** means the Meeting's owner, or the members of the team that owns it, and the guests of its calendar event. A Meeting without an event has no other list: when it is Restricted, everyone but its owner knocks.

Its owner, or any member of the team, picks the type when making it or at any later moment, also during a call. For the Meeting of an event that is whoever may write the event. That removes nobody and decides only about who comes next. Open needs the server's public links switch, because an organization that turns that off wants nobody without a login inside. A visitor can't knock there either and is asked to sign in.

**A call runs while a colleague is in it.** Any colleague who may walk in starts it. Until then everyone else reads "The call hasn't started yet". When the last colleague leaves, the others get a minute, in case a connection dropped, and then the call ends. So nobody outside ever holds a call on your server by themselves.

**Knocking.** A visitor types a name and clicks Ask to join. Every colleague in the call sees "Jan wants to join" with **Let in** and **Refuse**, and can turn knocking off for the rest of the call. The first answer counts, and lets them in for this call only. For a guest account the proven address is shown too. Someone who comes early types their name as well, and the page knocks for them once the call has started. After five minutes of waiting for that, it adds "Check the link and the time with the person who invited you", and after an hour it stops asking and shows "The call hasn't started" with **Try again**.

**Being in a call gives no other access,** not to a document that is shared in it, nor to the calendar event, nor to a huddle's chat. The call's own temporary messages are the one thing you can read by being there.

**Removing someone.** Any colleague in the call can remove someone who was let in. Removing a colleague takes the Meeting's owner or a member of its team. Whoever was removed must knock again until the call is over, whatever the type. A visitor can come back as somebody else, with a new browser window and another name, so after any removal an Open Meeting is open to nobody new: whoever is neither a colleague nor invited knocks for the rest of that call, or until the API restarts, which forgets it. Someone who was in the call already can come back without a knock.

A leaked link is cured by deleting the Meeting, which also ends its call, and making a new one.

## Meetings in the calendar

**Status:** built on the `poc/calls` branch: the Meeting of an event, its link, the live guest check, the split, the row in the event form, Schedule in Calendar, Join on the event's card and the list on Meet's home ([CALENDAR.md](../CALENDAR.md#an-events-call-is-a-meeting-in-the-calendars-home)).

**Add call** in the event form makes a Meeting in the Home that owns the calendar, and puts its link in Location, or on the first line of the description when Location is taken. Every calendar app and every mailed invitation already carries those two, so nothing new is written for Google, Apple or Outlook. **Schedule in Calendar** in Meet opens the same form with the call already on. The form shows who can join: Trusted by default, with Open and Restricted beside it.

**The guest list is read live, never copied.** The event's stored text gets one line of Eigen's own, `X-EIGEN-CALL`, with the Meeting's id, projected to an indexed `callId` column on `resources` in `calendar.db`. To check a guest, the server finds the event in this Home that names the Meeting and reads its guests. A guest added on a phone counts as soon as the phone syncs. The line follows the rules of every line of Eigen's own ([CALENDAR.md](../CALENDAR.md#eigens-own-facts-ride-as-x-eigen--lines-no-client-can-write)): an invitation, an imported file or a phone can't set it, and `restampResource` puts it back after a phone's save.

- **How a guest is matched:** a colleague by the stamp on their line ([CALENDAR.md](../CALENDAR.md#a-person-stamp-belongs-to-its-address-in-the-whole-event)), a guest account by its address. An address on one of the server's own domains without a stamp lets nobody in, so nobody gets in with an address that was someone else's.
- **A series has one Meeting.** Its guests are those of the whole series, and those of the date closest to now. So someone invited once can't walk into every later session. Where the server can't work out every date of a series, only the guests of the whole series count.
- **"This and following"** makes a second event, and that one gets a Meeting of its own with the same type, and the new link in place of the old one. The server does this in the save that splits the series. A series split on a phone arrives as a new event without the line: both halves keep the old link, and guests who are only in the new half knock when they come from outside or the Meeting is Restricted. Adding a call to the new half puts its link in place of the old one.
- **An event that loses its line,** such as when it moves to another owner, still carries the link as text. The link works on, but the server can't tell who the guests of the event are.
- **Deleting the event keeps the Meeting,** since the link may be in other people's mail. No screen can delete it after that yet. The menu in the call is planned to, for whoever owns it.
- **Whoever may write the event decides about its call.** They can add it, pick its type and remove it. Remove call deletes the Meeting and takes the line and the link out.
- **The server makes the Meeting in the same request as the save.** A save may ask for a new one, keep its own or remove it, so no save can point an event at somebody else's. A removed Meeting goes after the event is written. When the save is refused, a new row goes again. A crash in between leaves one unused row.

**Join is one reader of links.** The event card, and Meet's home for today and the coming week, show Join when Location or the description holds a link to a call on this server, or to one on Google Meet, Teams or Zoom, matched on the parsed address. On the event card the last three work on a server without calls too.

## Huddles

**Huddle**, in the top bar of a chat, starts a call for the people in that chat. It is one window: the tab you are in becomes the call, so there is no second window to lose.

- **The same chat stays open beside the faces,** with its whole history. When someone shares a document or a screen, that takes the large area, the faces move to their small panel, and the chat stays at the side.
- **Another chat or app opens in a new tab,** as in every call. **Leave** brings you back to the chat, in the same tab.
- **In the chat** one line says "Anna started a huddle", with the faces and **Join**. Afterwards the same line reads "Huddle, 25 min, with Anna and Tom", also when nobody wrote anything. While it runs, the button reads Join too, so a chat has one huddle at a time.

**Whoever is in the chat walks in,** read live. Someone who is added can join at once, and someone who is taken out of the chat is out of the call within 15 seconds. So a huddle has no Open, Trusted or Restricted to choose: it says "Members of this chat". Everyone else knocks, colleagues too. A guest account that is in the chat can join a huddle, and only a colleague can start one.

**Someone let in by a knock joins the talk and can't read the chat.** The panel says that it is for the chat's members. Letting them in never adds them, because that would show them everything ever written there. To exchange text with an outsider, start a new meeting, or add them to the chat in Share.

## Rings and notifications

A person can be rung. A group gets a quiet sign.

| When | What people get | Afterwards |
|---|---|---|
| Huddle in a chat of two | It rings for the other person for 30 seconds, with Join and Decline | "Missed call" in the bell |
| Huddle in a group | The line in the chat with Join, and a mark in the chat list. No sound | The line |
| Ring chosen people into a call | It rings for them only | "Missed call" in the bell |
| Someone knocks | One chime and a notification from the call's tab, for the colleagues in the call | Nothing |

- **A ring stops everywhere at once:** when it is answered or declined on any device, when the caller leaves, when the call ends, or after 30 seconds. Decline tells the caller "Can't join now".
- **It rings once,** however many Eigen tabs are open. Each tab shows the card, and a browser lock picks the one that makes the sound.
- **Someone in another call** hears nothing and sees a quiet card. The caller reads "In another call".
- **Outside the page,** a notification from the browser itself shows on a computer once you allowed it. Eigen asks after a click on a button, never when a page loads.
- **A switch in Space** turns the sound off. It is on by default.
- **A ring opens nothing.** Someone who may not walk in still knocks.

**What a browser doesn't allow.** It may refuse sound in a tab nobody clicked in yet. Join and Decline on the notification itself don't exist in Safari. And without an open Eigen tab nothing arrives at all, so a phone in a pocket stays silent.

**Web push, a later step, changes that last one.** It goes through the servers of Google, Mozilla or Apple, which can't read the message and do see when one is sent and to which browser. An iPhone needs Eigen on its home screen. It is off until the operator turns it on.

## Later: start from a document

**Start a meeting** beside Share, in a document, makes a Meeting that belongs to that document, opens it in a new tab and shares the document in it. The tab you were in stays as it was.

It works by the huddle's rule: whoever the document is shared with by name walks in, read live, and everyone else knocks. A public link is no invitation. Joining, or being let in, never changes who may open the document. Its messages are temporary, as in any Meeting that isn't a huddle.

## What calls add in each app

| App | What it gets |
|---|---|
| Meet | New with its three ways to make a meeting and one to join by a link, and the meetings from your calendar |
| Calendar | Add call on an event, and Join on its card |
| Mail | **Insert meeting link** when you write |
| Space | Your default microphone, camera and speaker, and the sound of a ring |
| Admin | Whether the server offers calls, and a test that says whether media gets through |
| Chat | Huddle, with Join and the line in the chat |
| Contacts | **Call** beside Start chat, which starts a huddle in your chat with that person |
| Docs, Sheets, Slides, Vector, Stickies | Later: Start a meeting beside Share |

## Better than Google Meet and Teams

What people complain about and love, from forum threads, vendor support pages and a few studies ([Sources](#sources)). Reddit could not be read, so this leans on Hacker News, whose readers are technical.

| What people say | What Eigen does |
|---|---|
| Guests get stuck in lobbies, with the wrong account, or because the host isn't there | No lobby for people who already have access, no host to wait for, no account for a visitor. Any colleague in a Meeting can let someone in |
| Audio devices reset between calls, and "you're on mute" | Remembers your devices, and shows your microphone level and Mute all the time, in one fixed place |
| The call sits in one tab and hides the work, or the work hides the call | The document opens inside the call, with the faces over it or beside it. For other programs the faces can float on top |
| A shared screen blurs text | Open the real document and work in it. When you do share a screen, text stays sharp |
| Loved: walking into a Discord channel or a huddle with one click | An instant meeting starts at once, and later so does a button in the document or chat you are in |
| Loved: small faces beside the work, as Around had | The floating faces |

One honest limit: we found no proof that people ask for a real document inside a call. Teams has it for PowerPoint and Excel only, so that part is our own bet.

## How it works

### `calls.db` holds Meetings and nothing else

A `Calls` class in `apps/api/src/lib/call/` joins the parts of a `UserHome` and a `TeamHome`, over `eigen.calls/calls.db`. The database opens on first use, so a Home that never made a Meeting has no file and no open handle. A guest account has no such part. One table:

| Column | What it holds |
|---|---|
| `id` | `crypto.randomUUID()`, 122 random bits |
| `title` | What the maker typed, the event's title when it was made, or empty |
| `access` | `open`, `trusted` or `restricted` |
| `createdBy` | Who made it, which matters in a team's Home |
| `createdAt` | When |

Huddles and meetings from a document add two columns, `mountId` and `pathId`, for the chat or document the Meeting belongs to. They aren't there yet.

New's two choices and Add call all make the same row. A Meeting has no date of its own: the calendar event holds that. New puts it in your own Home, and an event puts it in the Home that owns the calendar. A chat's or a document's Meeting is in the Home that owns the chat or document. There is one for each, used again every time, so two people who click at once meet in the same call.

**A Meeting that belongs to a chat or a document reads that access list live.** The server asks the owning Home whether this person is on it by name, over the home relay, at every question the call page asks. Nothing is copied, so nothing gets out of step.

The link is `https://<domain>/meet/<ownerId>/<meetingId>`. The owner in it names the Home to open, as in every other Eigen URL. A row is small, so nothing sweeps old ones, and a link works until someone deletes the Meeting, or the account or team that owns it goes.

### LiveKit moves the media and holds who is in a call

LiveKit is one Go binary, with reconnect, quality layers and TURN built in. It knows nothing about people or rules. The browser talks to it through `livekit-client`, its protocol library, and every screen is built from `packages/ui`.

The API makes a LiveKit room when the first colleague joins a Meeting, under a fresh random name, with the Meeting and the shared document in the room's metadata. It makes one at a time per Meeting, so two people who click at once end up in the same room. The API keeps a list of the live calls in memory. After a restart it reads that list back from LiveKit's rooms before it lets anyone in, so a call and everyone in it goes on. Everyone in a room can read its metadata, so it holds ids, the document's type and the name of who shares it, never a title.

- **The token** is a standard signed JWT, a few lines of code. It is valid for one minute and for one room, which is enough to connect, and LiveKit renews it while the person stays. Someone who turns up in the room after they lost their place is taken out at the next look, so an old token gets nobody past the limits. It carries an issue time, allows a microphone, a camera and a screen, and doesn't let the person change what it says about them (`canUpdateOwnMetadata: false`).
- **What others can read about a person** is their name and whether they are a colleague, a guest or a visitor, and for a colleague the reference that finds their photo. LiveKit shows this to everyone in the room, so a guest's address or a session id is never in it. The identity is a hash keyed with a server secret, the same after a restart.
- **Settings that must not stay at their defaults:** `auto_create` off, so a token opens nothing once a call has ended, and after a LiveKit restart people come back through Eigen instead of into a room it knows nothing about; `departure_timeout` at a minute, because an empty room closes after 20 seconds; `token_revocation` on, which needs LiveKit 1.14 or newer; its own TURN over UDP on, which also serves as the STUN server, because without one it sends every browser to Google's and Twilio's; and in the browser `adaptiveStream` and `dynacast` on, which keep video from using far more bandwidth than the screen shows.
- **LiveKit's admin API stays inside.** It shares a port with the browser's connection, so Caddy forwards only `/livekit/rtc*`. The API reaches the rest on the internal Docker network, as JSON over HTTP.

### One request does everything

The call page asks the API one thing, again and again: "may I be in this call?" The answer is one of:

| Answer | Who gets it | Asks again |
|---|---|---|
| **Ready** | Someone who may walk in and only looks, from "Ready to join?", with whether they are in the call already, and for a colleague the title and who is there. It starts no call, takes no place and gives no token | Every 5 seconds |
| **Ask first** | Someone who has to knock and hasn't yet | Every 5 seconds |
| **Not started** | Anyone who may not start the call, while it isn't going on | Every 15 seconds, for an hour. Then the page stops, and asks again on Try again |
| **Sign in first** | A visitor, while public links are off | After they signed in |
| **Waiting** | Someone who knocked. Their place goes when they stop asking for 30 seconds | Every 5 seconds |
| **Can't knock now** | Someone who knocks while no colleague is there to let them in, too many wait or, once that is built, knocking is off. The page says which | When they click |
| **Refused** | Someone who was refused | Not by itself |
| **Full** | Someone who may join a call with 25 people in it, or a visitor when 10 from their address are in it | Every 5 seconds, which only looks. They join when they click |
| **Come in** | Someone who may join, with a LiveKit token, the title, the type, who waits (for a colleague) and what is shared | Every 15 seconds while they are in the call |
| **Ended** | Someone in a call whose Meeting was deleted, or who may no longer be in it | Not by itself |

- **Every answer checks again.** It reads the session, so Sign out everywhere and Deactivate end a call, and then the Meeting's own rule. Whoever fails is taken out of LiveKit there and then, so losing access ends the call within 15 seconds. Only the window that is in the call can fail this way: a question from another window or device of the same person puts nobody out. Someone whose window has not asked for 45 seconds is taken out too, counted from the API's start after a restart, which is the most a tampered window can win. So there is no call socket and no second list to keep in step.
- **An error is not a no.** While a Home is being restored it answers 503, and then the person stays and the window asks again. Meet's start page asks about all of today's meetings of one owner in one request, and there one that fails leaves the others their answer.
- **The people who can let someone in get the waiting list in their answer.** When someone knocks, the API sends their windows a message through LiveKit that says only "ask now", addressed to them alone. If it gets lost, the next question brings the list. LiveKit names the sender of a message from a person and none for the API's, so a window ignores one that has a sender.
- **Knocks are answered on the server, once.** The first answer counts, and a later one changes nothing.
- **Whoever was in a Meeting's call may come back into it.** The API remembers who was let in and whom it saw in LiveKit's room, for as long as the call goes on. That works after a reload, and after an API restart for whoever is in the room then. Removing the person ends it. So a stricter type removes nobody. It also means that someone who leaves the team that owns the Meeting stays in the call they are in. In a huddle it counts only for someone who was let in, and a member is checked by the rule every time, or they would stay in after they left the chat.
- **Removing is final.** The API calls `RemoveParticipant` with `revoke_token_ts` one second ahead, because LiveKit otherwise spares tokens made in the last minute, and compares whole seconds.

Accepted, because both are rare in the middle of a call:

- **An API restart** forgets who waits, who was refused or removed, and that knocking was off. People who wait knock again by themselves. Someone who was removed may come back where the type lets them walk in, and has to be removed again.
- **A LiveKit restart** ends every call. The windows ask again and people who may walk in are back in a new call. Everyone else knocks again.

### Messages in a call that is not a huddle

A huddle shows its own chat, with the panel Chat uses. In every other call the messages are plain ones that go over LiveKit (owner, 24 December 2026). They travel over its data channel, where the server fills in who sent them, and the API keeps them in memory for people who come late. Nothing is stored and nothing has to be cleaned up. An API restart loses what was written.

**The panel is Chat's own, not a copy that looks like it:**

- **The box and the list** are `ChatMessageInput` and `ChatMessageList`. The files around the box become optional, since a call takes none. The list already works without them.
- **Emotes work exactly as in Chat.** `validateCommand` reads `/wave` or `/hug @Anna`, the message holds `$wave` or `$hug:<person>`, and `emoteSentence` writes the line for each reader. In Chat the server calls that function, in a call each browser does.
- **The / list** offers the emotes, `/me` and `/help`. It leaves out `/whisper` and `/reply`, since a call has no private messages, and `/invite` and `/inspect`.
- **The @ list** holds everyone in the call. A mention rings no bell.
- **A person is named by their place in the call, not by their Eigen reference.** A guest's reference is their address, which nobody else in the call may read ([who can read what](#livekit-moves-the-media-and-holds-who-is-in-a-call)). So a message, a mention and an emote hold a short id made from the person's LiveKit identity, and the names come from the call. This also lets you wave at a visitor, and lets a visitor read every name without looking anyone up. The API keeps the names with the messages, for people who come late and people who left.
- **A visitor reads everything,** and writes once they are signed in.

There are no files, no editing and no whispers. Whoever wants those, or wants to keep the conversation, starts the call from a chat.

### Who is in a call

The API learns who came and left by asking LiveKit every five seconds while a call is going on. In the call itself a face is gone at once. No other page shows who is in a call, except the chat of a huddle, and later a document. When somebody comes or goes there, the API sends a `call:` event with ids only to the people on that access list whose Home is loaded, as a chat post does, and the tab asks for the rest.

A ring is kept in memory beside the live calls and goes out the same way. The missed call is an ordinary notification through `pushToHomes`. An API restart loses a ring that is going on, which is accepted.

### The call and the document share one tab

Moving between Eigen's apps loads a new page, and a call dies with its page. So the call keeps its tab, and everything else goes to another one, as Google Meet does.

- `apps/meet` is a small app served at `/meet/`. A path of its own lets only its pages use the camera and microphone, and keeps `livekit-client` out of every other app. The call page sits outside `_auth`, since visitors open it, and must never be reloaded by Eigen during a call ([messages](#messages-in-a-call-that-is-not-a-huddle)).
- **A shared document is an `<iframe>` with the document's normal address.** All apps share one origin, which the security headers already allow to frame itself. The faces and the footer are part of Meet's page and lie on top of the frame or beside it.
- **The document knows it is in a call by the name of its frame.** Meet sets the name, and `AppShell` then leaves out the top bar. The name is there before the first paint and survives a move to another page inside the frame.
- **The frame is never moved in the page,** since a browser reloads an `<iframe>` that gets another parent. Floating, docking and hiding only change what lies around it, so the editor keeps its place and its undo.
- **Full screen is off inside the frame,** or a presentation would cover Mute and Leave. Present in Slides fills the frame instead.
- **The shared document's id sits in the room's metadata.** The name of who shares it stands beside it. Everyone in the room can read that, so it never holds the title. Each window asks the API what it may know about it.
- **They share one main thread,** so a document that blocks its page blocks the call's buttons too. The sound goes on, because the browser plays it elsewhere. Sheets calculates in a worker, which keeps this small ([measured](#what-the-proof-of-concept-showed)).
- A browser lock (`navigator.locks`) makes sure one tab holds the call.
- **Joining never waits for the microphone.** The page keeps asking the API while the browser waits for "Allow", or it counts as silent and is put out.
- When a join fails, the page names the cause, such as "Can't reach the call server: your network or the server's firewall blocks it".
- **In development** every app has a port of its own, which makes each a different origin, and the frame is refused. A dev server that serves all apps on one address comes with the first step.

A move inside the frame joins the tab's history, so Back can go back in the document first and out of the call after that. Meet's question before leaving catches the second.

Two edges of the frame are still open:

- **Edits that are not saved yet.** When another document is shared, or sharing stops, the frame goes without asking "Leave this page?". Meet doesn't know whether the document has sent everything, which matters after a dropped connection.
- **Links inside the document** to another Eigen page can load a second app inside the frame. They have to open a new tab, as those in Meet do.

### What a stranger can reach

- **A visitor's knock opens no Home.** The API looks only in its list of live calls. For a guest account it opens the Home that keeps the Meeting, to see whether they are invited, and only while the call is going on. A link that doesn't exist, was deleted or whose call hasn't started gives the same answer.
- **Waiting is bounded:** 20 visitors per call, at most 10 from one address, and 20 people who are signed in beside them, so visitors can't take their places, and a `WindowLimiter` on new knocks per address. Someone refused can't knock on that call again from that browser for ten minutes.
- **They learn nothing** about a call before they are in it: not its title, nor who is there. Once in, a visitor sees the names, the video and the text, and that a document is shown, but not its title.
- **In demo mode there are no calls.**

## What the proof of concept showed

Built on `poc/calls` and run on 22 December 2026, with real LiveKit and three people in headless Chrome with fake cameras. The owner tried it with a real camera on the same Mac.

What worked: New meet in the same tab, sharing a document, typing that arrives at the others, dragging and docking the faces, going back to the people and finding the same editor, the "You need access" page without a title, another app in a new tab while the call goes on, Present in Slides, a phone-sized window, and leaving and rejoining. An earlier round proved knocking, visitors, removing someone, the three types and an API restart during a call.

**A heavy sheet doesn't freeze the call.** Two workbooks of 210,000 cells and 126,000 formulas each, and the longest time the call's page was stuck:

| | This Mac | Slowed down four times |
|---|---|---|
| A small document opens | 0.12 s | 0.57 s |
| The heavy sheet opens | under 0.1 s | 0.40 s |
| Editing the one cell that all formulas use | under 0.1 s | under 0.1 s |

The sound kept arriving in every step. A block of one second made on purpose showed up as one second, so the meter works.

**Not tried:** Safari, Firefox, a real phone, sharing a real screen in this layout, a network with a strict firewall, and more than three people.

## What changes in what exists

- `docker/caddy/site.Caddyfile`: `Permissions-Policy` allows camera and microphone for the site itself under `/meet/*`, and blocks them on every other page.
- Caddy forwards `/livekit/rtc*` to the container, and nothing else of it. The client connects under that path, so the content security policy stays `connect-src 'self'`. Operators on the `static` profile need no change when their web server forwards everything to `eigen-static`, WebSockets included, as our example does. The client sends its token in the query string, which an operator's own web server may log: it works for ten minutes in one room.
- `docker/livekit/`: Eigen builds every image it ships, so an eighth image means a Dockerfile, `IMAGE_NAMES` in `apps/api/src/lib/config/release.ts`, `IMAGES` and `ADDED_IMAGES` in `eigen`, the publish workflow and the release gate.
- `docker-compose.yml`: the `livekit` service under the `calls` profile, with 7881/tcp, 7882/udp for the media and 3478/udp for TURN and STUN published from the container.
- `./eigen setup`: one question, "Offer calls?". It adds the profile, generates LiveKit's key and secret into `.env.production`, looks up `DOMAIN`, shows the IP and asks the operator to confirm it, since a domain behind Cloudflare points at Cloudflare. An operator on a changing IP chooses "look it up at every start" instead, which asks a public STUN server. Changing `COMPOSE_PROFILES` recreates Postfix ([SELF-HOSTING.md § Compose profiles](../SELF-HOSTING.md#compose-profiles)), which is known and harmless.
- `PublicConfig` gets `callsEnabled`, next to `mailEnabled`. Without the profile Meet and Add call are hidden, as is every later button that starts a call, and a call link says that this server offers no calls.
- `AppShell` leaves out its top bar when the page is a call's shared document.
- Backup: `calls.db` is in `HOME_DATABASES` (`apps/api/src/lib/backup/archive-layout.ts`). It still has to count toward the Home's storage as `calendar.db` does. A restored Home has the Meetings it had at the backup, so a link made after it is gone.
- An app is a folder plus a line in each list of apps, such as `APP_URLS`, `vite.shared.config.ts` and `site.Caddyfile`, and ships inside the frontend image that exists.

## What the operator pays

- **Open ports.** 7881/tcp, 7882/udp and 3478/udp, published straight from the container. Eigen publishes no UDP port today. LiveKit's own guide recommends host networking under Docker, so published UDP ports are the first thing to test, rootless Docker included.
- **A public IP.** An install behind Cloudflare Tunnel or any proxy that passes only web traffic can't offer calls. A changing home IP breaks calls until the address is looked up again.
- **The office where the server stands.** Browsers there may have to reach it through the router's public address, which not every router allows.
- **IPv4 only,** because Eigen's Docker network has no IPv6.
- **Strict company networks.** When only UDP is blocked, the media goes over 7881/tcp. A network that lets only web traffic through needs TURN on port 443, which is Caddy's. An operator can name an outside TURN server, and LiveKit hands it to the browsers (`rtc.turn_servers`). Sharing port 443 is possible with a second hostname and a Caddy plugin, which Eigen doesn't ship.
- **Bandwidth.** A 10-person call with every camera on is roughly 20 to 40 Mbit/s of server upload (an estimate). Audio is a small part of that.
- **Load.** Media shares the machine with everything else Eigen does. LiveKit's published test used 16 cores for 150 people on video. A small call should be light, but nobody has measured it on a small server.
- **A new kind of support question.** "I can't hear anyone" depends on the user's network, browser and firewall. The test in Admin runs from a real browser, and setup asks the operator to try it from a phone on 4G, because calls that work in the office and fail outside are the main complaint about self-hosted calls.

An operator who says no runs nothing extra. They still download the LiveKit image with every release, as a server without mail pulls Postfix.

## Alternatives, and why not

- **Storing nothing, with a call as only a random link.** Nothing to clean up, but then nobody can say who may join, an event's outside guests always knock, and a leaked link can't be taken back.
- **Letting someone into a call shares the chat or document with them.** It makes a yes at the door a permission that stays, and shows a stranger everything ever written in a chat.
- **A copy of the chat's members when a huddle starts.** Someone who left the chat could still walk in.
- **A huddle in a window of its own,** as in Slack. People lose the window.
- **The messages of a call as a real chat in a hidden, temporary mount.** A trial in the API worked, with four small changes, and gave files, editing and whispers for free. But a file per call has to stay out of Drive, search, the chat list, WebDAV, backups and the storage count, has to be deleted when the call really ends, and can stay on the disk after a crash. Commit `8b49e2cfa` holds the trial.
- **A lasting chat for every Meeting.** Someone invited to one week of a series could read all the others, someone who dropped in for five minutes would keep a chat, and with a new chat per call the list fills up. Whoever wants to keep the conversation starts the call from a chat.
- **The call in a small window of its own, with a bar on every page.** It survives every move between apps. But a popup gets lost behind other windows, a page can bring it forward only from the tab that opened it, and the call and the document are never on one screen. The proof of concept had it first.
- **A shared document opens in everyone's own tab.** No frame is needed, but then everybody has to find both tabs, and the faces are gone while you look at the document.
- **The call buttons in the top bar, or floating.** At the top they mix with the app's own, and floating they cover text and cells.
- **An event, or a person, as the place of a call.** An event can move, split and hold different guests per date, and a personal room has one address for good, so last month's client can knock during today's call. A Meeting's random link has neither problem.
- **A copy of the event's guests on the Meeting.** It drifts at the first guest added on a phone.
- **A list of your Meetings in Meet.** Most are used once, so it fills with rows nobody opens again. The calendar holds the ones that matter.
- **Rejoining on every page load.** A silence and a fresh microphone each time you switch apps.
- **One outer page with every app in a frame.** It rebuilds history, focus, clipboard and permissions in every app for one feature.
- **A socket per call window.** It would hold in memory what LiveKit already knows, forget it at a restart, and give a stranger a socket whose messages may be 128 MB, the one limit Bun has for all of them.
- **LiveKit's webhooks for who came and left.** LiveKit retries them but doesn't guarantee them, so the regular check is needed anyway.
- **Our own media server inside the API,** on mediasoup or a TypeScript WebRTC library. Bun has no WebRTC of its own, and signalling, rooms and reconnect would be ours: the code where MiroTalk's bugs lived.
- **Galène.** A small MIT-licensed server, and the one real rival. It has its own protocol and a much smaller community, so more of the client would be ours.
- **Mesh, or a direct connection for two people.** Mesh holds only until the fourth camera, and a direct call needs a second media path with a handover when the third person joins.
- **LiveKit's ready-made React components.** Their look and their CSS. The parts we'd take are a few dozen lines each on `livekit-client`.
- **Linking out to Jitsi, Zoom or BigBlueButton as Eigen's calls.** Another product's screens, and no say over who is in the call. An organizer can still paste any meeting link into an event.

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
| Logins guarded the web pages, not the connection behind them. Access was checked separately in each of 93 handlers, and some were missed. | People waiting in the lobby could still see and hear the call. | One request decides, and keeps checking. Someone who waits has no media token, so there is nothing to hear. |
| "Private" chat was sent to everyone and hidden on arrival by name. | Anyone with the browser's developer tools reads every private message. Still true today. | A call has no private messages. The media server says who wrote each one. |
| Web pages were built from strings that contained people's names and messages. | About twenty cross-site scripting holes from 2022 to 2026. | React shows text as text. |
| Default secrets, a TLS key in the repository, a login token broadcast to the whole room. | Anyone could make themselves host on a default install. | The media server's secret is generated at setup and read only by the API and the media server. No secret, session or address is ever in what others in the call can read. |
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
| Proton Meet | End-to-end encrypted calls | Built the encryption and the product; its web app uses LiveKit's client. |
| La Suite Meet (French state) | Django and React | On LiveKit. |
| Microsoft Teams | A meeting is a chat | Every scheduled meeting gets its own chat, whose members are the invitees. |
| Teams' PowerPoint Live and Excel Live | A deck or a workbook opens inside the meeting instead of as a video of a screen. Everyone can page through a deck, and edit a workbook | Two features for two file types. Excel Live gives the participants edit rights, and they keep them after the meeting |
| Google Meet | A meeting is a link. Colleagues and calendar guests join directly, others ask to join; a Restricted meeting lets in only the calendar guests without asking | The model for Eigen's Meetings |
| Google Docs | A Meet panel inside the document | Multi-page like Eigen: the call lives in one tab at a time, and "Bring the call here" moves it. |

The small teams that built media moved off it. The ones that kept it are funded teams whose product it is. The newest suites (Element, Proton, La Suite) run their own product, with their own access rules, on LiveKit. Slack and Teams tie a call to a conversation, and Google Meet ties it to a link. Eigen ties it to a link too, and lets you start one from a document or a chat later.

## Size and order

| Step | What | Size |
|---|---|---|
| 0 | A trial, thrown away. LiveKit in Docker with its published ports on a real server, joined from an office network, a home network, 4G and the network the server itself stands in, and with rootless Docker. In Chrome, Edge, Firefox and Safari, and on an iPhone and an Android phone: join, share a screen, and share a heavy sheet. It decides whether the rest is worth building | S |
| 1 | The `calls` profile, setup's question, the image and the test in Admin. `apps/meet` with its home, Ready to join?, `calls.db`, the three types, visitors who knock, removing someone, audio, camera and screen sharing, the chime for a knock, and a dev server on one address | L |
| 2 | Messages | S–M |
| 3 | Share a document, with the floating and docked faces, and the window above other programs | M |
| 4 | Huddles in Chat, ringing, missed calls and browser notifications, Call in Contacts, and default devices in Space | M–L |
| 5 | The calendar: Add call, Schedule in Calendar, the live guest check, Join, the meetings on Meet's home, and Insert meeting link in Mail | M |
| 6 | Start a meeting from a document | S–M |
| 7 | Web push | M |
| 8 | Follow and jump to a cursor, in Slides and Vector first, then Docs, Sheets and Stickies | M |

Step 1 is a useful release by itself. It lets visitors in, so it gets a cold security review of its own: a waiting room is where MiroTalk had its worst hole. Every step brings its help articles.

## What needs the owner's yes

Settled by the owner on 22 December 2026: the call in Meet's own tab, a shared document inside it, the top bar that stays, the call buttons in the center of a footer, floating faces with a sidebar as the other choice, other apps in a new tab, no list of running or past calls, a stored Meeting that you make for now, for later or on an event, with the three types, and a huddle that follows the chat's access list in one window.

Product choices in this proposal that are still open:

- A new Meeting is Trusted, also on a calendar event, where Restricted is one click away.
- Any colleague in a call lets people in, and removes who was let in.
- A call holds at most 25 people, and runs only while a colleague is in it.
- Messages are gone when the call ends, except in a huddle.
- A visitor talks and listens, and signs in with a code to write. **Under review** ([Visitors as guests](#visitors-as-guests)).
- Someone let into a huddle can't read or write in its chat.
- A huddle in a chat of two rings at once. In a group you ring chosen people, and there is no Ring all.
- The sound of a ring is on by default.
- Web push comes later, and is off until the operator turns it on.
- A Meeting made for later is in no list. You keep its link yourself.

Each of these is its own question right before it is built (AGENTS.md Critical Rules). On 23 December 2026 the owner said yes to `calls.db`, the `/calls` routes, `livekit-client` and the `callId` migration of `calendar.db`.

- **A new database,** `calls.db` in a user's or team's Home, in step 1.
- **A migration of `calendar.db`** in step 5: the `callId` column on `resources`, with its index.
- **Web push** in step 7: a service worker, a route to subscribe, a migration of `notifications.db`, and either the `web-push` package or our own signing and encryption.
- **New routes:** ask to be in a call, answer a knock, remove someone, share a document, and make, read, change and delete a Meeting. The first also answers someone without a login. Step 4 adds ringing and declining, and the calls going on.
- **A new image:** LiveKit server 1.14 or newer, built as `docker/livekit/` under an optional `calls` profile. Go, Apache-2.0.
- **A new package:** `livekit-client` (Apache-2.0, 656 kB minified, 167 kB gzipped, 11 dependencies at 2.26.3), loaded only by Meet.
- **A LiveKit binary for dev and CI tests,** so joining and removing can be tested against the real thing.
- **A new app,** `apps/meet`, inside the frontend image that exists.
- **Outward-facing changes:** Eigen's first published UDP ports (7882 and 3478) and 7881/tcp, the `/livekit/rtc*` forward in Caddy, and camera and microphone allowed under `/meet/*`.
- **The ROADMAP change:** the calendar-pack row "A video meeting link on an event" in [ROADMAP.md](../ROADMAP.md#calendar-pack) drops the outside video server an admin sets, and keeps Join buttons for incoming Google Meet, Teams and Zoom invitations. A new ROADMAP-POST-1 row for calls, with this proposal as its spec. The "Connect, don't build" line for video in [FTM-CHECKLIST.md](../FTM-CHECKLIST.md) changes with it.

## Weak points and open questions

### Visitors as guests

The owner is thinking about making visitors real guest accounts (24 December 2026), or maybe not. A guest signs in with a code sent to their address ([GUEST-ACCESS.md](../GUEST-ACCESS.md)). Not decided.

**What it gives.** Whoever answers a knock sees an address that was checked, not only a name somebody typed. An invited client walks in instead of knocking. Someone who was removed can't come back under another name. A guest can write, and can open a shared document that is shared with them.

**What it costs.** One more step in the minute before a call: type an address, find the mail, type the code. It needs working mail on the server. With open signup off, a stranger can't get a code at all, and an event's guest can't either, because an invitation is not a share. Each one-time client leaves a guest account until the daily cleanup.

| Way | Who types only a name |
|---|---|
| 1. Everybody signs in | Nobody |
| 2. The Meeting's type decides (recommended) | Only in an Open Meeting. In a Trusted or Restricted one a stranger signs in, and then walks in or knocks |
| 3. As it is built | Everybody. Signing in is a choice, for who wants to write |

With 2 there is no new setting, and the type means one thing more: Open is for anyone, the other two are for people whose address is known. Visitors then never knock, so the waiting list of people without a login goes. After a removal in an Open Meeting, someone without a login is asked to sign in.

Whichever way: an invitation's link carries the address (`?email=`, as a share mail's does), the sign-in happens in "Ready to join?" and not on another page, a guest types the name others see, since a new account is named after its address, and an event's guest may get a code when open signup is off.

### The rest

- **The tab is the call.** Whoever closes it is out, and a browser that runs out of memory can reload it with a heavy document inside. On a phone that is the first thing to try.
- **While you are in another tab, the call has no buttons there.** Mute means going back, or floating the faces above other programs, which Safari can't.
- **People without access see a locked page** when a document is shared, in front of everyone else who does see it. Meet could tell the person who shares it how many people can't open it. Should it?
- **A forwarded Trusted link lets any colleague in.** Everyone sees them arrive, and Restricted prevents it.
- **A Meeting made for later can't be found again without its link,** so it can't be deleted then either. Google Meet accepts the same.
- **Someone early waits, and nobody hears of it** until a colleague joins. Telling the organizer would help them, and would let anyone with the link ring you.
- **Ringing reaches only an open Eigen tab** until step 7.
- **A link someone pasted is gone after the call,** a known complaint about other products. Is a Copy messages button enough?
- **A huddle ends when its chat is moved to the trash.** Accepted.
- **The media server can hear the call.** Media is encrypted on the way, not end to end.
- **LiveKit's company** is venture-funded and moving toward voice AI. The hedge is the Apache-2.0 server that Element, BigBlueButton and La Suite depend on: a fork would have a community. LiveKit holds no accounts and no rules, so replacing it touches Meet and the calls code, not who may join.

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

- LiveKit self-hosting, ports and Docker networking: docs.livekit.io/transport/self-hosting/deployment/, /ports-firewall/, /vm/, /benchmark/. In github.com/livekit/client-sdk-js: `appendUrlPath` in `src/api/utils.ts` (address under a path). In github.com/livekit/livekit: `tokenRefreshInterval`, `tokenDefaultTTL`, `RemoveParticipant` and the duplicate identity in `pkg/service/roommanager.go`, admin grants in `pkg/service/roomservice.go`, `isTokenRevoked` in `pkg/service/auth.go`, `DefaultStunServers` in github.com/livekit/mediatransportutil, `CanPublishData` and `revoke_token_ts` in `grants.go` and `livekit_room.proto` of github.com/livekit/protocol, `node_ip`, `use_external_ip`, `auto_create`, `max_participants` and `token_revocation` in `config-sample.yaml` at v1.14.0.
- mediasoup on Bun: mediasoup.discourse.group/t/running-mediasoup-on-server-with-bun/5558 and /t/is-bun-compatible-with-mediasoup/6818.
- Nextcloud Talk: nextcloud-talk.readthedocs.io/en/latest/scalability/. Mattermost: github.com/mattermost/mattermost-webrtc (archived) and docs.mattermost.com/deployment-guide/calls/calls-deployment-guide.html.
- Element: element.io/blog/element-call-beta-3/. Proton: proton.me/blog/meet-security-model and `applications/meet/package.json` in github.com/ProtonMail/WebClients. La Suite Meet: github.com/suitenumerique/meet.
- Excel Live: support.microsoft.com/office/excel-live-in-microsoft-teams-meetings-a5790e42-7f75-4859-8674-cc3d07c86ede. PowerPoint Live: support.microsoft.com/en-us/topic/28b20e74-7165-499c-9bd4-0ad975d448ad.
- Slack huddles: slack.com/help/articles/4402059015315 and engineering.salesforce.com/iterating-towards-perfection-designing-slack-huddles-new-video-experience/. Google Meet in Docs: support.google.com/docs/answer/10540294.
- Browsers: w3c.github.io/webrtc-pc/ (calls only in windows); html.spec.whatwg.org/multipage/nav-history-apis.html (popup window features); wicg.github.io/document-picture-in-picture/ and developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/151; w3c.github.io/web-locks/; iPhone capture in hidden tabs: WebKit bugs 172200 and 198307 and `InterruptAudioOnPageVisibilityChangeEnabled` in WebKit's `UnifiedWebPreferences.yaml`.
- Calendar: rfc-editor.org/rfc/rfc7986.html; icscalendar.com/no-one-wants-to-adhere-to-a-standard/; workspaceupdates.googleblog.com/2025/09/meet-link-visible-other-calendar-apps-outlook.html.
- Google Meet's access types and knocking: support.google.com/meet/answer/9302870, support.google.com/a/users/answer/12172260, workspaceupdates.googleblog.com/2023/06/simplified-access-controls-for-google-meet.html.
- TURN beside a web server on one address: `generate/templates/caddy.go` in github.com/livekit/deploy. Webhooks: docs.livekit.io/intro/basics/rooms-participants-tracks/webhooks-events/.
- What people say about getting in: techcommunity.microsoft.com/discussions/microsoftteams/when-the-meeting-starts-we%E2%80%99ll-let-people-know/1538123 and support.google.com/meet/answer/7290456. Audio devices and mute: news.ycombinator.com/item?id=32934839, 46876094 and 32935790. The call in one tab: 46724876. Blurred text: 37111201. Lost chat: community.zoom.com/t5/Zoom-Meetings/Meeting-and-chat-history/td-p/168252.
- What people love: drop-in rooms, news.ycombinator.com/item?id=28297395 and 27692521, and one that died out, 24666789. Around: producthunt.com/p/around-co/rip-around-any-similar-alternatives-emerging-out-there.
- Studies: cameras and fatigue, news.uga.edu/cameras-not-meetings-cause-zoom-fatigue/; bad sound and how people judge you, news.yale.edu/2025/03/24/zoom-bias-social-costs-having-tinny-sound-during-video-conferences.
- Self-hosted calls that fail outside the office: help.nextcloud.com/t/nextcloud-talk-app-coturn-not-working-on-mobile-data/153360 and help.nextcloud.com/t/nextcloud-turn-is-not-healthy-talk-calls-will-not-connect-off-of-local-network/240404.
- Eigen: `apps/api/src/lib/drive/acl.ts` (`readerAccess`), `apps/api/src/lib/drive/shared-drive.ts` (`updateACLDelta`, `requireShare`), `apps/api/src/routes/drive-sharing.ts`, `apps/api/src/routes/collab.ts`, `apps/api/src/lib/home/get-home.ts` (`loadedHome`), `apps/api/src/lib/home/home-relay.ts`, `apps/api/src/lib/drive/sse-events.ts`, `apps/api/src/lib/core/window-limiter.ts`, `apps/api/src/lib/config/server-settings.ts` (`arePublicLinksEnabled`), `apps/api/src/lib/calendar/schema.ts`, `apps/api/src/lib/ical/ical-component.ts` (`restampResource`), `apps/api/src/lib/backup/archive-layout.ts`, `apps/api/src/lib/config/release.ts`, `packages/ui/src/components/layout/toolbar/document-share-cluster.tsx`, `packages/ui/src/components/layout/app/app-shell.tsx`, `packages/lib/src/core/drive/drive-actions.ts`, `packages/lib/src/core/api.ts` (`openDocument`), `docker/caddy/site.Caddyfile`.
