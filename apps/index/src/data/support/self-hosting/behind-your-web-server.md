---
title: "Run Eigen behind your own web server"
description: "Let nginx, Apache, Caddy, Traefik, or a tunnel handle HTTPS and forward to Eigen, with the settings live editing and sign-in limits need."
type: how-to
category: Install
tags: [self-hosting, install, nginx, apache, caddy, traefik, proxy, https, tunnel]
related: [self-hosting/install, self-hosting/troubleshooting]
order: 35
updated: 2026-12-23
---

If your server already runs a web server for other sites, it keeps ports 80 and 443 and forwards Eigen's traffic to Eigen. A tunnel like Cloudflare Tunnel works the same way, with no public ports at all.

## Choose it at setup

When `./eigen setup` asks **How do people reach Eigen over HTTPS?**, pick **My web server forwards to Eigen**. Then give the address Eigen should listen on, `127.0.0.1:8080` by default, which only the machine itself can reach.

Setup writes a ready-made configuration for three web servers into the install folder, filled in with your web address:

- `eigen.nginx.conf`: link it into `/etc/nginx/sites-enabled/` and reload nginx.
- `eigen.apache.conf`: copy it to `/etc/apache2/sites-available/eigen.conf`, run `a2ensite eigen`, and reload Apache.
- `eigen.Caddyfile`: import it in your `Caddyfile` and reload Caddy.

The nginx and Apache files expect a certbot certificate for your web address. Caddy gets its own.

## What the web server must do

The files setup writes do four things. A web server you set up by hand must do the same:

- **Forward everything** for your web address to the address Eigen listens on, with the original host name.
- **Keep live connections open and unbuffered**, for live editing in Docs, Sheets, Slides, and Stickies.
- **Set `X-Real-IP` to the visitor's address.** Eigen limits sign-in attempts per visitor by that header, and reads only that one. Without it, every visitor shares one limit, and one person guessing passwords locks everyone out.
- **Let large uploads through.** A backup you upload in Admin can be up to 1 GB. nginx refuses a request over 1 MB unless you raise its limit, as `eigen.nginx.conf` does.

### Apache

The top of `eigen.apache.conf` lists the modules to turn on (`a2enmod proxy proxy_http proxy_wstunnel rewrite ssl headers`), and the commands to switch from `mpm_prefork` to `mpm_event`. Eigen's live connections use up prefork's processes fast.

## When your web server runs in Docker

Inside Docker, `127.0.0.1` is the web server's own address, not your machine's. Two ways to reach Eigen:

- **Join Eigen's Docker network** (the better one). Eigen's network is `<project>_eigen`, which is `eigen_eigen` for an install in `/opt/eigen`. Attach your web server to it, and forward to `eigen-static:8080`. The traffic stays inside Docker. For example, in the Compose file of your web server:

  ```yaml
  services:
    nginx-proxy-manager:
      networks: [default, eigen]
  networks:
    eigen:
      external: true
      name: eigen_eigen
  ```

- **Listen on Docker's own address.** Answer `172.17.0.1:8080` when setup asks where Eigen should listen. Your web server in Docker can reach that address, other machines on your network cannot.

**Nginx Proxy Manager:** in the edit dialog of the proxy host, switch on **Websockets Support**, or live editing fails to connect.

## Traefik

Traefik finds Eigen through Docker labels. Put these in `docker-compose.override.yml` in the install folder, which an update leaves alone:

```yaml
services:
  eigen-static:
    networks: [eigen, traefik]
    labels:
      traefik.enable: "true"
      traefik.docker.network: traefik
      traefik.http.routers.eigen.rule: Host(`eigen.example.com`)
      traefik.http.routers.eigen.entrypoints: websecure
      traefik.http.routers.eigen.tls.certresolver: letsencrypt
      traefik.http.services.eigen.loadbalancer.server.port: "8080"
networks:
  traefik:
    external: true
```

Replace `eigen.example.com` with your web address, and `traefik` (the Docker network Traefik is on), `websecure` (its HTTPS entry point) and `letsencrypt` (its certificate resolver) with the names from your own Traefik setup. Then run `./eigen restart`.

Traefik runs outside Docker? Add Eigen to its file configuration instead:

```yaml
http:
  routers:
    eigen:
      rule: Host(`eigen.example.com`)
      entryPoints: [websecure]
      tls:
        certResolver: letsencrypt
      service: eigen
  services:
    eigen:
      loadBalancer:
        servers:
          - url: http://127.0.0.1:8080
```

Traefik keeps connections open and sets `X-Real-IP` by itself. It does stop reading a request after 60 seconds, which cuts off a large upload on a slow line. Turn that off for the entry point Eigen uses, like `--entrypoints.websecure.transport.respondingTimeouts.readTimeout=0`.

## Cloudflare Tunnel or Tailscale Funnel

Pick **My web server forwards to Eigen** and keep `127.0.0.1:8080`. The tunnel forwards to that address.

**Cloudflare Tunnel**, in the `config.yml` of `cloudflared`:

```yaml
ingress:
  - hostname: eigen.example.com
    service: http://localhost:8080
  - service: http_status:404
```

**Tailscale Funnel:**

```bash
tailscale serve --bg --https=443 http://127.0.0.1:8080
tailscale funnel --bg 443
```

Neither tunnel sets `X-Real-IP`, so all visitors share one sign-in limit. If that matters to you, put nginx, Apache, or Caddy between the tunnel and Eigen.

## Mail settings for mail apps

Hosting mail on a domain other than your web address, like `you@example.com` with Eigen at `eigen.example.com`? Mail apps such as Thunderbird then look for their settings at `autoconfig.example.com`. When the two are the same, your web server already forwards the settings and you can skip this.

Point `autoconfig.example.com` at your server with an A record. Then let your web server forward that name to Eigen too:

- **nginx:** add the name to `server_name` in `eigen.nginx.conf`.
- **Apache:** add the line `ServerAlias autoconfig.example.com` below `ServerName` in `eigen.apache.conf`, and copy the file to `/etc/apache2/sites-available/eigen.conf` again.
- **Caddy:** put the name after your web address in `eigen.Caddyfile`, like `eigen.example.com, autoconfig.example.com {`.
- **Traefik:** make the rule ``Host(`eigen.example.com`) || Host(`autoconfig.example.com`)``.
- **Nginx Proxy Manager:** add the name to **Domain Names** of the proxy host, and give the host a certificate that covers both names.
- **Cloudflare Tunnel:** add a second `hostname` with the same `service`, above the `http_status:404` line. Instead of the A record, run `cloudflared tunnel route dns <tunnel> autoconfig.example.com`.

Tailscale Funnel serves only its own name, so there people type the servers into their mail app.

For nginx and Apache, add the name to your certbot certificate once the DNS record works. This keeps the certificate in the folder the files expect:

```bash
sudo certbot certonly --cert-name eigen.example.com -d eigen.example.com -d autoconfig.example.com
```

Then reload nginx, Apache, or Caddy. When you change an answer in `./eigen setup`, it writes the three files again, so add the name once more.

## Mail certificates without Eigen's own web server

Hosting mail behind your own web server? The mail server reads its certificate from `data/certs/cert.pem` and `data/certs/key.pem`, and makes a self-signed one when they are missing. Copy the Let's Encrypt certificate of your web address there with a certbot hook that runs after every renewal:

```bash
sudo tee /etc/letsencrypt/renewal-hooks/deploy/eigen.sh > /dev/null <<'EOF'
#!/bin/sh
set -e
live=/etc/letsencrypt/live/eigen.example.com
certs=/opt/eigen/data/certs
cp "$live/privkey.pem" "$certs/key.pem.tmp" && chmod 600 "$certs/key.pem.tmp" && mv -f "$certs/key.pem.tmp" "$certs/key.pem"
cp "$live/fullchain.pem" "$certs/cert.pem.tmp" && chmod 644 "$certs/cert.pem.tmp" && mv -f "$certs/cert.pem.tmp" "$certs/cert.pem"
cd /opt/eigen && docker compose --env-file .env.production kill -s HUP postfix dovecot
EOF
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/eigen.sh
sudo /etc/letsencrypt/renewal-hooks/deploy/eigen.sh
```

Replace `eigen.example.com` with your web address. The last line runs the hook once, to put the current certificate in place.
