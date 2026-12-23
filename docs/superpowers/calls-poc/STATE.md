# Calls: state on 2026-12-23

Branch `poc/calls`. The spec is `docs/proposals/PROPOSAL_VIDEO_CALLS.md`. The owner decided on 23 December that this code is kept and built on, and said yes to `calls.db`, the `/calls` routes, `livekit-client` and the `callId` migration of `calendar.db`.

## Run it

- `scripts/calls-poc/start.sh` starts everything on http://localhost:3010 and seeds an empty server once. `start.sh --build` builds every app first, `start.sh --build meet docs` only those. Running it again restarts the API and keeps a call going. `LAN_IP=<address>` lets others on the network join, over https. Then everyone on that network can also sign in to the accounts below, whose password is published in this repository, so use it only on a network you trust and keep nothing real in it.
- `scripts/calls-poc/stop.sh` stops it and keeps the data.
- Data, secrets and logs are in the gitignored `.calls-poc/`. For a clean server: stop, delete `.calls-poc/stack`, start.
- Accounts: `anna@eigen.localhost` (admin), `tom@eigen.localhost`, `kim@eigen.localhost`, all with password `calls-poc-123`. Anna and Tom share the document "Budget 2027", and Kim has no access to it.

## Not built

- In Meet: the list of meetings on its home, the menu with a Meeting's title, type and Delete (the API has them, and the event form sets the type and removes a call), turning knocking off, the chime for a knock, messages (option A or B is open) and Follow.
- Elsewhere: huddles, ringing, and what calls add in Mail, Contacts and Space.
- The `calls` Compose profile, setup's question, our own LiveKit image and the test in Admin. The settings in `scripts/calls-poc/` are for trying it out.
- `calls.db` does not count toward storage. Meet is missing from the command palette.

## Not proven

- Safari, Firefox, a real phone, sharing a real screen, a network with a strict firewall, TURN, and more than three people.
- LiveKit's published ports on a real server, reached from outside its network.

## Before this goes to develop

- This file goes, and its two lines in `.gitignore`.
- `scripts/calls-poc/` and the `/.calls-poc/` lines in `.gitignore` go once the `calls` profile replaces them.
- `docs/FTM-CHECKLIST.md`, the row "A video meeting link on an event" in `docs/ROADMAP.md`, and `CHANGELOG.md` are brought up to date.

## Learned

- The page must keep asking the API while the browser waits for "Allow microphone", or it counts as silent and is put out after 45 seconds.
- When access is lost, LiveKit drops the page while its question is still on its way. Only one of the two may ask again.
- Plain http allows six connections per host in a browser, and every Eigen tab holds one for its event stream. Production uses HTTP/2.
