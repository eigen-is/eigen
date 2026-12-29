# Self-hosting Eigen

How to run Eigen on your own server. The step-by-step guide lives in the help center, in the [Self-hosting](https://eigen.is/support/self-hosting/get-started) section. This page is the quick start and the technical reference that goes with the code.

An install is one folder, `/opt/eigen` in the quick start, that holds the `eigen` launcher, `.env.production`, `data/` and `backups/`. Eigen runs from it as Docker Compose services, on release images pinned by digest. One container, `eigen-api`, runs the API on port 8000 over the data in `data/`. In front of it a web server serves the apps' files and passes the rest on: the bundled Caddy, which also gets the HTTPS certificate, or `eigen-static` behind a web server of your own. Hosted mail adds Postfix, Dovecot, the Unbound resolver and the rspamd spam filter with Valkey, its store ([MAIL.md](MAIL.md)). The operator drives all of it through `./eigen` rather than Docker Compose: the launcher writes `.env.production`, pins the images and adds the override file to every Compose command ([The commands](#the-commands)).

## Requirements

- A Linux server, amd64 or arm64, with 2 GB of RAM, 4 GB recommended
- 10 GB of disk for the images, plus your data and its backups
- Docker, with the Docker Compose plugin 2.20 or newer. Nothing else: no Bun, no Node
- A domain you control
- A mail relay when your mail stays with your current provider. When Eigen hosts your mail, you need one only when your provider blocks outgoing port 25, and it helps when your mail lands in spam

Memory, disk and ports per setup, with the measurements behind them: [What you need to run Eigen](https://eigen.is/support/self-hosting/requirements). Two numbers the article leaves out: the api image is 2.6 GB of the images, and Docker's containerd image store, which keeps the downloaded layers too, takes 4.2 GB, 4.7 GB with mail. An update keeps the previous release's images for `./eigen rollback`, so there can be two sets.

## Quick start

Point an A record for your domain at the server, then:

```bash
mkdir -p /opt/eigen && cd /opt/eigen
curl -fsSL https://eigen.is/install | sh
```

The script downloads the `eigen` command and runs `./eigen setup`. Setup asks five questions, starts Eigen and prints a one-time link that finishes the setup in your browser. The full walk-through: [Install Eigen on a server](https://eigen.is/support/self-hosting/install).

Developing Eigen? `./eigen setup` in a clone builds the images instead: [CONTRIBUTING.md § Eigen in Docker](CONTRIBUTING.md#eigen-in-docker).

## The guide

| Step | Article |
|---|---|
| nginx, Apache, Caddy, Traefik, a web server in Docker, tunnels, mail certificates without Caddy | [Run Eigen behind your own web server](https://eigen.is/support/self-hosting/behind-your-web-server) |
| Hosted mail: DNS records, a mail domain apart from the web address, fail2ban | [Host your mail on Eigen](https://eigen.is/support/self-hosting/host-your-mail) |
| Mail off: the relay, the sender, the test mail | [Keep your existing mail](https://eigen.is/support/self-hosting/keep-your-mail) |
| Which relay, and which senders it must accept | [Choose a mail relay](https://eigen.is/support/self-hosting/mail-relay) |
| `./eigen update`, breaking releases, what stays readable across releases, rollback | [Update Eigen](https://eigen.is/support/self-hosting/update) |
| The nightly backup, the backup bucket and its keys, `./eigen backup`, what a backup leaves out, `./eigen restore` | [Back up and restore the whole server](https://eigen.is/support/self-hosting/back-up-and-restore) |
| A new machine, restored from a backup with no setup first | [Move Eigen to another server](https://eigen.is/support/self-hosting/move-to-another-server) |
| Every command, the services, the logs, the install folder | [Commands, logs, and files](https://eigen.is/support/self-hosting/commands-and-files) |
| `./eigen reset-password`, `./eigen reset-2fa` | [Reset a password from the server](https://eigen.is/support/self-hosting/reset-a-password) |
| Errors, HTTPS, mail that does not arrive | [Fix common server problems](https://eigen.is/support/self-hosting/troubleshooting) |

The help center at eigen.is follows `main`, which moves only for a release, so it describes the newest release. Every install serves its own copy at `/support`, which matches the version it runs.

## The commands

`./eigen` runs in the install folder. `./eigen <command> --help` tells more about each, and `NO_COLOR=1` turns its colors off.

| Command | What it does |
|---|---|
| `setup` | Asks the setup questions, writes `.env.production`, starts Eigen and prints the setup link. Run it again to change an answer |
| `status` | The version, a waiting update, the services, disk space, the newest backup, any copy of the accounts a setup kept, what restores kept aside, the certificate and the mail queue |
| `update [version]` | Backs up the running server, then switches to the new release. `--check` only tells whether there is an update and what it brings. `--accept-breaking` goes on past breaking changes without asking, as a run without a terminal must. `--no-backup` makes no backup. `--in <time> [message]` warns every open tab first and waits, like `shutdown +10 "message"`: `--in 10m "Back at three"` ([§ An update, rollback or restore warns the open tabs first](#an-update-rollback-or-restore-warns-the-open-tabs-first)) |
| `rollback` | Goes back to the version the last update replaced. It keeps the data once that version checked it opens it, and restores the update's backup when it does not. `--yes` does not ask, `--in <time> [message]` warns and waits as `update` does. Its `--help`, and its refusal when there is no such backup, list the `server-pre-update-` archives that are kept, which `./eigen restore <file>` puts back |
| `backup` | Backs up the whole server into `backups/` while Eigen runs. `--full` (the default), `--s3`, `--wait`. Its exit codes: [BACKUP.md § The whole-server backup runs inside the API](BACKUP.md#the-whole-server-backup-runs-inside-the-api) |
| `restore <archive>` | Puts a whole-server backup back, from `backups/` or a path, on this machine or a new one. `--yes` does not ask, `--s3-from-archive` uploads an archive's S3 files under fresh keys instead of keeping each bucket as it is, `--in <time> [message]` warns and waits as `update` does |
| `restart` | Starts Eigen, and any part of it that stopped. First it writes the launcher and Compose files of the build `.env.production` pins, when an update or a restore stopped before it did |
| `stop` | Stops Eigen. When a server backup or its upload to the backup bucket is running, it waits for that to end first |
| `logs [service]` | Follows the logs of every service, or of one |
| `reset-password` | Sets a new password for an account and signs it out everywhere |
| `reset-2fa` | Turns off 2FA for an account that lost its authenticator and recovery codes, the owner's included ([SERVER-SETTINGS.md § Removing 2FA keeps the sessions and the app passwords](SERVER-SETTINGS.md#removing-2fa-keeps-the-sessions-and-the-app-passwords)) |

One command that changes Eigen runs at a time, under `.eigen/lock`. `backup` takes no lock: it changes nothing and runs inside the API. Each step writes its output to `.eigen/last-step.log`, which a failure points at; the launcher makes it anew for each step, readable by you alone. What the backup and restore do, and why, is in [BACKUP.md](BACKUP.md).

## An update, rollback or restore warns the open tabs first

An update or a restore reloads every open tab onto the new code or data, and a tab loses what it had not saved ([SSE.md § A restore reloads every tab of the home](SSE.md#a-restore-reloads-every-tab-of-the-home)). So before it stops Eigen, the launcher tells the running API through the CLI's `restart-notice` command, which reaches the control socket, and every open tab shows the notice ([SSE.md § The restart notice goes to every open stream](SSE.md#the-restart-notice-goes-to-every-open-stream)). Without `--in` the notice says the restart comes now. With `--in` the launcher waits first, counting down in the terminal, and the message after the time goes with the notice, as with `shutdown`. A restore announces itself as `rollback`, since to a user both put back data from before.

A time is digits with `s`, `m` or `h`, or `0`, and an hour at most. A bare `10` is refused, so nobody waits ten seconds who meant ten minutes; so are `--in` with `--check` and a message over 200 characters, all before anything is pulled. The message is the one argument right after the time, so a version goes before `--in`: `./eigen update 0.3.2 --in 10m "Back at three"`. A message that is a version, `latest` or `main`, or for a restore an archive, is refused with that hint, since it was meant as the target. The wait comes after the pulls and the breaking question, and before the backup, so what the backup misses, the changes made between it and the stop, stays as little as without a wait. A restore waits after its stage and question, right before the stop. A rollback that keeps the data stages nothing, so it waits after its data check and question; one that restores the backup waits after its stage. With Eigen stopped there is nobody to tell, and nothing waits.

Ctrl+C, a lost SSH session and a failed step each take the notice back. The take-back sits in `AT_EXIT`, and a HUP trap exits so that the EXIT trap runs, which dash skips on an untrapped hangup. A launcher killed with `-9` takes nothing back; the API drops a notice whose restart has not come five minutes after its time. The update repeats its notice after the backup, which starts those five minutes over for the handover and the stop. So does every wait for a server backup before the stop (`before_stop`), since a nightly one can outlast the five minutes. The first update from a launcher that predates an image, such as rspamd, pulls that image in the new launcher after the handover, before the stop, and repeats the notice after it. Accepted: that notice, and the one `before_stop` repeats, carry no `--in` message, since the handover passes none. Reopen if operators miss their message on the banner. An operator who wants the update to outlive the SSH session runs it in tmux or screen.

The new version's launcher talks to the old version's CLI until the stop, so `restart-notice --in <seconds> --reason <reason> [--message]` and `--clear` are a contract between versions, like `backup --level --reason --wait`. The notice for now and the take-back are best-effort, so their failure fails no update; a notice with a wait is a step, since a wait that warned nobody is pointless.

A setup that finds accounts in `users3.db` copies the database to `data/server/users3.backup-<ms>.db`, 0600 from the start, since it is written in a 0700 folder and moved there, before it clears them (`resetAuthDatabase` in `apps/api/src/lib/setup/setup.ts`). Most often those are the half-made admin of an attempt that failed. But when `config.json` lost `setupCompleted` while `users3.db` survived, the copy is the only one of real accounts, so nothing deletes it and no backup holds it. `./eigen status` shows a yellow Setup copy row for each, newest first, until you delete it with `sudo rm` (`listSetupCopies` in `apps/api/src/lib/config/setup-copies.ts`, which spells the name and reads it back, and skips one whose time no date holds).

The backup `update` makes is Full, files and mail included. Its name starts with `server-pre-update-`. Eigen keeps the two newest good ones and the one `rollback` needs ([BACKUP.md § Retention keeps good scheduled archives and every manual one](BACKUP.md#retention-keeps-good-scheduled-archives-and-every-manual-one)), and they never go to the backup bucket: they exist for `rollback` on this machine. A rollback first keeps the data and only starts the version before, once that version checked it opens every database; when it cannot, the rollback restores the backup ([BACKUP.md § A rollback keeps the data when the build before opens it](BACKUP.md#a-rollback-keeps-the-data-when-the-build-before-opens-it)).

The update to 0.5.0 is breaking. `./eigen rollback` still runs after it, but going back is not guaranteed ([Update Eigen § Going back after 0.5.0](https://eigen.is/support/self-hosting/update#going-back-after-050)). Its first start runs the update pass, which converts every Home's databases before the API listens. When a database can't be converted, the API logs the file with a line that starts with `[update]` and exits, so Eigen does not start. Two other prefixes in the API's log are about speed, not errors. `[timing] <step> <ms>ms` names a step of the server's own work, such as opening a database or parsing a message, that took over 100 ms. `[loop] lag=<ms> last=<label>` says the event loop was blocked over 50 ms, with the label of the last work that started before it, such as a request or a collab frame; it is written at most once a second, with the worst lag of that second. An occasional line is normal under load; many in a row point at the step to report. What a self-hoster sees and does: [Update Eigen § The update to 0.5.0](https://eigen.is/support/self-hosting/update#the-update-to-050). How the pass works: [DATABASE.md § The update pass converts every home once](DATABASE.md#the-update-pass-converts-every-home-once-before-the-server-listens).

## backups/ is outside data/

Whole-server and per-home backups go to `backups/` in the install folder, mounted into the API as `/app/backups` (`EIGEN_BACKUPS_DIR`). It sits beside `data/`, so a wipe of the data folder cannot take the backups with it. Setup creates both folders and gives an empty one to uid 1000, the user Eigen runs as. A folder Docker creates for a bind mount is root's, so a stack started by hand needs `mkdir -p data backups && chown -R 1000:1000 data backups` first, and `chgrp <your group> backups && chmod 2750 backups` to close `backups/`. Every start of the API closes `data/` to other users of the host (mode 0700, set by the image's entrypoint when uid 1000 owns the folder), and each archive in `backups/` is 0600. So a `./eigen setup` run as a user who is neither root nor uid 1000 cannot read the mail domain setup recorded, and leaves its check to the API's start. `./eigen` reads `backups/` as you, so every start gives it the install folder's group with setgid and mode 2750 (`share_env` in `eigen`): you list it, other users of the host do not. A `backups/` that uid 1000 does not own is left as it is, since 2750 could lock the API out of it. When other users share that group, a system group such as `users`, one that lists other members or one that is the primary group of another user with a uid of 1000 or above, `./eigen` leaves the folder as it is and says so on every start; give the install folder a group of its own. Docker Desktop is left alone. `data/` and `backups/` on NFS with `root_squash` are not supported: setup gives an empty folder to uid 1000 as root (`prepare_data` in `eigen`), every start sets the group of `.env.production` and `backups/` as root, and a restore's swap renames `data/` as root. `backups/` is not in any backup: copy archives off the server, or turn on the backup bucket on Admin's Backups page.

## Compose profiles

`COMPOSE_PROFILES` picks the bundled services. `./eigen setup` writes it from the answers to "How do people reach Eigen over HTTPS?", "Host email on this server?" and "Check incoming mail for spam?", which setup asks only with mail: yes at first, then the last answer. Run setup again to change it. The `spam` profile runs rspamd and Valkey. Postfix reads `COMPOSE_PROFILES` to leave rspamd out of port 25 without it, and the API to file marked mail in Junk and teach rspamd only with it. Changing any profile recreates Postfix, since it gets the whole value. The spam filter is on by default with mail: an update (`configure --backfill`) adds `spam` to an install that hosts mail and has no `RSPAMD_PASSWORD`, so it was never asked.

| Setup | Profiles | Services | Published ports |
|---|---|---|---|
| All-in-one (default) | `edge,mail,spam` | caddy, eigen-api, postfix, dovecot, unbound, rspamd, valkey | 80, 443, 25, 465, 587, 993 |
| Bundled mail, your web server | `static,mail,spam` | eigen-static, eigen-api, postfix, dovecot, unbound, rspamd, valkey | `EIGEN_STATIC_HOST:EIGEN_STATIC_PORT`, 25, 465, 587, 993 |
| Bundled mail without the spam filter | `edge,mail` or `static,mail` | as above, without rspamd and valkey | as above |
| Bundled web server, mail kept elsewhere | `edge` | caddy, eigen-api | 80, 443 |
| Your web server, mail kept elsewhere | `static` | eigen-static, eigen-api | `EIGEN_STATIC_HOST:EIGEN_STATIC_PORT` |

`eigen-api` publishes no port. Every other service reaches it on the Docker network as `eigen-api:8000`, and with the `mail` profile Postfix also asks it who is behind an address on `eigen-api:8001` ([MAIL.md](MAIL.md#postfix-asks-the-api-who-is-behind-an-address)).

The mail ports listen on IPv4 only. Eigen's Docker network has no IPv6, so every IPv6 client would arrive from the Docker gateway's one address and share its limits ([MAIL.md § Submission is held to the login's own address](MAIL.md#submission-is-held-to-the-logins-own-address)). Mail servers and mail apps fall back to the A record. Under rootless Docker, set the `slirp4netns` port driver together with the `slirp4netns` network (`DOCKERD_ROOTLESS_ROOTLESSKIT_NET=slirp4netns` and `DOCKERD_ROOTLESS_ROOTLESSKIT_PORT_DRIVER=slirp4netns`), or pasta with the `implicit` port driver: with the default `builtin` one, Postfix and Dovecot see every client as the gateway, and all clients share one limit on sign-in attempts.

## `.env.production`

Setup writes it, readable by its owner and by group 1000 ([The API reads three secrets as group 1000](#the-api-reads-three-secrets-as-group-1000)). A rerun of setup keeps every key it does not know. [`.env.example`](../.env.example) documents each key. In short:

| Keys | Written by | What they are |
|---|---|---|
| `DOMAIN`, `MAIL_DOMAIN`, `ACME_EMAIL` | setup | The web address, the domain of the accounts Eigen makes (fixed after the first setup), the Let's Encrypt contact |
| `COMPOSE_PROFILES`, `MAIL_ENABLED` | setup | The deployment shape ([Compose profiles](#compose-profiles)) |
| `EIGEN_STATIC_HOST`, `EIGEN_STATIC_PORT` | setup | Where `eigen-static` listens for your web server (`127.0.0.1:8080` by default) |
| `SMTP_RELAY_HOST`, `SMTP_RELAY_PORT`, `SMTP_RELAY_USER`, `SMTP_RELAY_PASSWORD` | setup | The relay. Postfix sends through it with hosted mail, the API without. Details in [SERVER-SETTINGS.md § Hosted mail and the relay are environment, not settings](SERVER-SETTINGS.md#hosted-mail-and-the-relay-are-environment-not-settings) |
| `EIGEN_SUBNET`, `EIGEN_UNBOUND_IP` | setup | Eigen's Docker network and the resolver's address in it, on a /24 no other network uses |
| `RSPAMD_PASSWORD` | setup and update | The password of rspamd's controller, made once, which the API sends when it teaches rspamd ([MAIL.md § Only rspamd's controller is on the network, behind a password](MAIL.md#only-rspamds-controller-is-on-the-network-behind-a-password)) |
| `DOVEADM_API_KEY` | setup and update | The key of Dovecot's doveadm API, made once, which the API sends to end the open IMAP sessions on a person's or a team's mailbox ([IMAP.md § Only doveadm's HTTP API is on the network, behind a key](IMAP.md#only-doveadms-http-api-is-on-the-network-behind-a-key)) |
| `API_URL`, `VITE_*` | setup | Derived from `DOMAIN` |
| `EIGEN_DEMO` | setup | A public demo, written only by `./eigen setup --demo` ([DEMO_MODE.md](DEMO_MODE.md)) |
| `EIGEN_REGISTRY`, `EIGEN_VERSION`, `EIGEN_*_IMAGE` | setup and update | The release or channel the install follows, and every image pinned by digest |
| `EIGEN_METRICS_TOKEN` | you | The key a monitor such as Prometheus sends as a bearer token to read `/eigen/metrics`; unset or empty, the route answers 404 ([SERVER-SETTINGS.md § A monitor reads the status at /metrics, behind its own key](SERVER-SETTINGS.md#a-monitor-reads-the-status-at-metrics-behind-its-own-key)). Make it with `openssl rand -hex 32`, then run `./eigen restart` |
| `EIGEN_SCIM_TOKEN` | you | The key a login system such as authentik sends as a bearer token to `/eigen/scim/v2`, to create members and deactivate those it disables; unset or empty, the routes answer 404 ([SSO.md § A login system deactivates the people it removes, over SCIM](SSO.md#a-login-system-deactivates-the-people-it-removes-over-scim)). Make it with `openssl rand -hex 32`, then run `./eigen restart` |
| `COMPOSE_PROJECT_NAME`, `QUEUE_CHECK_INTERVAL`, `QUEUE_ALERT_THRESHOLD`, `QUEUE_ALERT_COOLDOWN`, `EIGEN_DEMO_ADMIN_PASSWORD`, `EIGEN_SSO_PRIVATE_ORIGINS` | you | Advanced: the Compose project, the mail queue alert, the password a [demo](DEMO_MODE.md)'s reset gives its admin, the origins of a sign-in provider on a private network, such as `https://auth.home.lan`, comma-separated; an entry that is not a bare origin stops the start. Add the key, then run `./eigen setup` again |

The owner adds a sign-in provider, a company login system such as authentik or Keycloak, in Admin, with no restart ([Set up single sign-on](https://eigen.is/support/admin/single-sign-on)). The login system must keep two rules Eigen cannot check ([SSO.md](SSO.md#an-sso-login-belongs-to-the-provider-and-its-sub-never-to-the-address)). The redirect address the login system needs is built from the API's public address and path (`API_URL` and `VITE_API_HOST`, which setup derives from `DOMAIN`), so a new domain needs it changed at the login system too. `EIGEN_SSO_PRIVATE_ORIGINS` joins better-auth's trusted origins, which govern the provider's address check, redirects after sign-in and the origin check on better-auth's routes, and never the API's own list ([SERVER-SETTINGS.md § Another site's page can't use a person's login](SERVER-SETTINGS.md#another-sites-page-cant-use-a-persons-login)). Which addresses of a provider the server fetches, and why a private one must be listed there, is [SSO.md § The owner adds a provider from its settings page](SSO.md#the-owner-adds-a-provider-from-its-settings-page).

## The API reads three secrets as group 1000

The whole-server backup runs in the API, as uid 1000, and archives three files the API does not write. Each is readable by group 1000:

| File | Given group 1000 by | When |
|---|---|---|
| `.env.production` | The launcher (`share_env` in `eigen`), mode 0640 | Every `./eigen` command that starts Eigen |
| `data/dkim/` | The Postfix entrypoint, the key mode 0640 | Every Postfix start |
| `data/certs/key.pem` | The Dovecot entrypoint, mode 0640 | Every Dovecot start and every new certificate |

The API mounts `.env.production` read-only at `EIGEN_ENV_FILE`, as the one file, so it reads the inode it started with. An editor or `sed -i` writes a new file, and the API keeps the old one until its container starts again, which an up does only when a value changed. So `restart` compares the file eigen-api reads with the one in the install folder by their `cksum`, and stops eigen-api first when they differ (`env_mounted` in `eigen`). After a hand edit run `./eigen restart`, which also gives the new file group 1000, where `docker compose up` does not. Until then a backup takes the old file on Linux and fails on Docker Desktop, where the read fails ENOENT, and `./eigen backup` and `./eigen update` refuse before their backup by the same comparison. What the API cannot read, the backup leaves out and says so ([BACKUP.md § A server archive is a plain tar of home archives, manifest last](BACKUP.md#a-server-archive-is-a-plain-tar-of-home-archives-manifest-last)).

## `docker-compose.override.yml`

Extra Compose settings go in `docker-compose.override.yml` in the install folder. That is the one place for them: `./eigen` adds it to every Compose command, and an update leaves it alone. An override that uses Compose's `!override` tag needs Compose 2.24.4 or newer. The Traefik labels in the help center are one example. Your own Caddyfile is another:

```yaml
services:
  caddy:
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
```

Or the API on a host port for debugging (`curl http://127.0.0.1:8000/health`):

```yaml
services:
  eigen-api:
    ports: ["127.0.0.1:8000:8000"]
```

Then `./eigen restart`.

Accepted: the API takes the client address for its rate limits from `X-Real-IP` and `X-Forwarded-For` (`clientIpKey` in `apps/api/src/lib/auth/access.ts`), whoever sends them. Behind Caddy that is safe, because Caddy overwrites both, and the API has no host port by default. Reopen if the API port is ever published beyond `127.0.0.1`.

Don't attach `postfix` or `eigen-api` to another network that wins the container's default route (before Docker Engine 28 it goes alphabetically, so a `backend`, `caddy` or `default` network beats `eigen`): both then fail closed, so outbound mail stops, IMAP sign-in fails and inbound mail defers; set `gw_priority` on the `eigen` network (Engine 28 or newer) or leave them unattached ([MAIL.md](MAIL.md#submission-is-held-to-the-logins-own-address)).

## Proxy snippets

With the `static` profile, setup fills in the templates in `docker/proxy/` (`{{DOMAIN}}` and `{{TARGET}}`, the listen address) and writes `eigen.nginx.conf`, `eigen.apache.conf` and `eigen.Caddyfile` next to `.env.production`. `docker/test-host-proxies.sh` runs all three in front of a real install.

Each one forwards everything to `eigen-static`, upgrades WebSockets, turns off buffering for SSE, and sets `X-Real-IP` to the visitor. `eigen-static` (`docker/static/Caddyfile`) trusts `X-Real-IP` from private ranges only and ignores `X-Forwarded-For`, which a client can prepend to, so rate limits, login lockout and OTP throttling key on the real visitor. Behind a proxy the socket address the API sees is the proxy's, the same for every visitor, so IP-keyed logic in the API goes through `clientIpKey` (`apps/api/src/lib/auth/access.ts`: `X-Real-IP`, then `X-Forwarded-For`, then the socket). It sets `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` and `Permissions-Policy` itself, as the bundled Caddy does. The Content-Security-Policy rides in each app's HTML. The dev server's policy allows inline scripts, so check a change to `script-src` on the built `dist/` HTML.

In a Caddyfile, `redir /x/ 301` reads `/x/` as a matcher, not as the target. Write `redir * /dav/ 301`, as `docker/caddy/site.Caddyfile` does.

## A mail app looks for its settings at the mail domain's autoconfig name

A mail app such as Thunderbird asks the domain of an address which servers to use, first at `autoconfig.<mail domain>/mail/config-v1.1.xml` and then under `/.well-known/` on the mail domain itself. It does not read the SRV records. When the mail domain is not the web address, the mail domain often points at another site, so only the `autoconfig.` name can answer. The `(autoconfig)` snippet in `docker/caddy/site.Caddyfile` holds that answer once, filled in from `autoconfig.xml`. The web address imports it above the apps, because Mail answers all of `/mail/*`. The bundled `Caddyfile` also gives `autoconfig.<mail domain>` a site of its own, where every other path is a 404. Behind your own web server the owner adds the name by hand, since the [proxy snippets](#proxy-snippets) name only the web address.

With hosted mail off (`MAIL_ENABLED=0`) the snippet matches nothing. Thunderbird trusts this answer over its own list of providers, so a server without mailboxes that named itself would break mail that lives elsewhere.

Accepted: the `autoconfig.` site is on every install with the bundled Caddy, so without its DNS record Caddy asks for a certificate in vain and logs the errors, as it does for `www.`: less and less often, up to six hours apart, and it gives up 30 days after its start. Each name has its own certificate, so the web address does not wait for it. An on-demand certificate would avoid the attempts, but Caddy does not renew those in the background, and Thunderbird waits only five seconds for an answer. Reopen if the failed attempts delay another name's certificate or operators keep reporting the log lines.

## Firewall

```bash
ufw allow 22/tcp     # SSH
ufw allow 80/tcp     # HTTP (redirects to HTTPS)
ufw allow 443/tcp    # HTTPS
ufw allow 25/tcp     # SMTP (incoming)
ufw allow 465/tcp    # SMTPS
ufw allow 587/tcp    # SMTP submission
ufw allow 993/tcp    # IMAP
```

Ports 25, 465, 587 and 993 are for hosted mail. If your mail stays with your current provider, leave them closed. Behind your own web server, 80 and 443 are that server's.
