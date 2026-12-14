# Docker test harnesses

> **TLDR:** The Docker harnesses are shell scripts in `docker/` that install Eigen in a scratch folder, as a stranger would, and prove the install, update and release path. `./docker/test-all.sh` runs them in turn.

Read this before you run a harness or change the launcher, `apps/api/src/cli/configure.ts`, a Compose file or a Caddyfile. A harness keeps no data of its own: its scratch folder and Compose project go when it ends. The surprise: Docker's two image stores treat a moved tag differently ([§ A launcher change runs on both image stores](#a-launcher-change-runs-on-both-image-stores)).

## The Docker harnesses install Eigen as a stranger does

The scripts in `docker/` are not part of `bun run test`. Each copies the tracked files as the working tree has them into a scratch folder (`git add` a new file to include it) and runs `./eigen` there from a `docker:cli` container with no Bun, as its own Compose project on `127.0.0.1` ports 18000-18999, so it never touches your `data/` or a running stack. Every harness sources `docker/probe-lib.sh`, which runs Compose as root: a release install's `.env.production` is root's, and a Linux host's harness user can't read it (Docker Desktop hides this).

## A launcher change runs on both image stores

On a moved tag, the containerd store drops `repo@sha256:<old>` and lists the old image as dangling, while the classic store keeps it as a digest-only image that `docker image ls` shows only with `--all`. Docker Desktop and a fresh Linux install of Docker 29 use containerd (demo.eigen.is does), an older Linux install the classic store. So the launcher pulls a pinned image back by digest before it reads one, and an update pulls back every image the rollback pins before its prune, which takes dangling images, and removes no image when one cannot be pulled back (`prune_images`). A launcher change runs on both stores: the Mac gate is containerd, and `test-release.sh`'s update between two builds of main checks that every image of the first is kept.

## Each harness proves one path, and they run one at a time

Run them one at a time, since two can pick the same subnet; `./docker/test-all.sh` runs them in turn. Each script's header lists what it probes; `HARNESS_KEEP=1` leaves the scratch install up. The scratch folder is made under `$TMPDIR` and must lie outside the checkout (`docker/probe-lib.sh`). On a Mac that runs Docker through Colima, only the home folder is shared with the Docker VM, and the Mac's `$TMPDIR` is not in it, so set `TMPDIR` to a folder under the home folder.

| Harness | What it proves |
|---|---|
| `test-launcher.sh` | The launcher alone under dash, BusyBox and the host `sh`, with a stub `docker`, and the installer `apps/index/public/install`. No stack. |
| `test-cli.sh` | The operator commands and their refusals, on installs made as another uid and as root. |
| `test-interactive.sh` | The questions as a person answers them, typed by `expect`. |
| `test-deployments.sh` | Every `COMPOSE_PROFILES` shape and a custom subnet. Run it before merging a change to `eigen`, `apps/api/src/cli/configure.ts`, a Compose file or a Caddyfile. |
| `test-host-proxies.sh` | nginx, Caddy and Apache in front of `eigen-static` with the snippets setup writes. |
| `test-release.sh` | The release gate: the previous published release is installed, seeded, updated to this one and rolled back, then update, rollback and breaking releases run in a registry of its own. |
| `test-boot.sh` | The arm64 gate: the candidate images answer `/eigen/health`. Needs a candidate on ghcr.io, so `test-all.sh` skips it. |
| `test-mail-hardening.sh` | The mail hardening of [MAIL.md § Submission is held to the login's own address](MAIL.md#submission-is-held-to-the-logins-own-address), and the spam filter of [MAIL.md § rspamd scores only what other servers send on port 25](MAIL.md#rspamd-scores-only-what-other-servers-send-on-port-25), probes 17 to 28: probe 23 checks that no sender can write the Authentication-Results iMIP trusts, probe 24 routes spam to Junk, probe 25 teaches rspamd through a move, probe 26 delivers a DKIM-signed invitation, probe 27 checks that doveadm's API answers only the key, runs only kick and is on no host port, and probe 28 checks that a password reset cuts off that person's IMAP client on IDLE and nobody else's. Probes 29 to 33 test the addresses the API answers Postfix for ([MAIL.md § Postfix asks the API who is behind an address](MAIL.md#postfix-asks-the-api-who-is-behind-an-address)): a name nobody holds refused at RCPT, a team's address reaching each member once, an internal-only one refusing outside mail, and mail waiting at RCPT while the API is down. Probe 34 checks that deactivating a user cuts off their IMAP client on IDLE, refuses their unchanged password at IMAP and SMTP and keeps delivering their mail, and that reactivating lets the same password in. Probe 35 checks that a folder deleted over IMAP leaves search and the storage count ([IMAP.md § A read answers from the index](IMAP.md#a-read-answers-from-the-index)). Probes 36 to 41 test a team mailbox: its mail lands once in the team's Maildir and in no member's, only a member's app password opens it, a member sends as the team only when signed in as the team, 12 IMAP clients from one IP stay open on it, two IMAP clients and the API write it at once without losing or doubling a message, and leaving the team, a deactivation, a deleted app password, a changed address and switching the mailbox off each cut off an open client and refuse its next login. `PROBES=2,3,4` runs a subset. |
| `test-sso.sh` | Single sign-on through Caddy under `/eigen` with authentik: the owner adds the provider, a DNS check before the TXT record is in Unbound answers 409 and the one after it proves the domain, a person signs in on the provider's own redirect address and becomes a member, and a refused sign-in lands on Space's login page, which loads and carries the refusal's code. Needs the authentik and postgres images it pins, so `test-all.sh` leaves it out. |
| `soak/soak.sh` | Hours of simulated users on Drive, Mail, Calendar, Documents and Chat while MinIO pauses and eigen-api restarts or dies, then a check that nothing was lost (a file's row or bytes, a mail, an event or a guest's copy, an acknowledged document edit or chat message), eigen-api never crashed, and nothing leaked to an outsider or a neighbour. Runs alone, so `test-all.sh` leaves it out ([§ The soak runs alone, for hours](#the-soak-runs-alone-for-hours)). |

## The soak runs alone, for hours

The soak (`docker/soak/`, its README has the knobs and the run folder) is the one harness that finds what only time and load find: a row whose bytes went missing after a kill, a queue that never drains after an S3 pause, a leak under concurrency. It installs a git ref (`REF`, default `HEAD`) from a fresh export, so a dirty tree doesn't run. Its stack works the machine for hours, so ask the other live sessions before you start one and tell them when it ends; it refuses to start while another soak's Docker objects exist. Its logs go to `SOAK_LOGS`, outside the checkout, and survive the stack. `KEEP=1` leaves the stack up after the run, `./docker/soak/soak.sh final <run dir>` runs the final check on it again, and `./docker/soak/soak.sh down <run dir>` removes it; without `KEEP=1` every Docker object goes on success, failure and Ctrl-C.

## A local gate run of a new release needs its version in the tree

`test-release.sh` takes the release from the root `package.json`. When that version is published already, the gate treats the candidate as the next patch. Between releases the tree holds the last published version, and the breaking lines of the coming release sit under `## [Unreleased]`, where they count for nothing. So a local run takes the non-breaking path, and with `ACCEPT_BREAKING=1` it fails at once. To gate a release before its version is set, run the gate in a throwaway worktree. In that worktree, set the root `package.json` version to the release and rename `## [Unreleased]` to `## [<version>]` in `CHANGELOG.md`, and commit neither edit. Remove the worktree after the run.

## See also

- [TESTING.md](TESTING.md): the test suites, CI and the release gates
- [SELF-HOSTING.md](SELF-HOSTING.md): the install, update and rollback the Docker harnesses probe
