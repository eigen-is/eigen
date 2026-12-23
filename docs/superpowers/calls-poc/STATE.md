# Calls: state on 2026-12-23

Branch `poc/calls`. The spec is `docs/proposals/PROPOSAL_VIDEO_CALLS.md`. The owner decided on 23 December that this code is kept and built on, and said yes to `calls.db`, the `/calls` routes and `livekit-client`.

## Run it

- `scripts/calls-poc/start.sh` starts everything on http://localhost:3010 and seeds an empty server once. `start.sh --build` builds every app first, `start.sh --build meet docs` only those. Running it again restarts the API and keeps a call going. `LAN_IP=<address>` lets others on the network join, over https.
- `scripts/calls-poc/stop.sh` stops it and keeps the data.
- Data, secrets and logs are in the gitignored `.calls-poc/`. For a clean server: stop, delete `.calls-poc/stack`, start.
- Accounts: `anna@eigen.localhost` (admin), `tom@eigen.localhost`, `kim@eigen.localhost`, all with password `calls-poc-123`. Anna and Tom share the document "Budget 2027", and Kim has no access to it.

## Not built

- Messages (option A or B is open), huddles, ringing, the calendar, turning knocking off, Follow.
- The `calls` Compose profile, setup's question, our own LiveKit image and the test in Admin. The settings in `scripts/calls-poc/` are for trying it out.
- A Meeting's title, type and Delete on screen. The API has them.
- `calls.db` does not count toward storage. Meet is missing from the command palette.

## Not proven

- Safari, Firefox, a real phone, a network with a strict firewall, TURN, and more than three people.

## Learned

- The page must keep asking the API while the browser waits for "Allow microphone", or it counts as silent and is put out after 45 seconds.
- When access is lost, LiveKit drops the page while its question is still on its way. Only one of the two may ask again.
- Plain http allows six connections per host in a browser, and every Eigen tab holds one for its event stream. Production uses HTTP/2.
