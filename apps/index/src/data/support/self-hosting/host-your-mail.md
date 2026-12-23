---
title: "Host your mail on Eigen"
description: "Add the mail DNS records, use a mail domain other than the web address, connect mail and calendar apps, and block password guessing when Eigen runs your mail server."
type: how-to
category: Mail
tags: [self-hosting, mail, dns, dkim, spf, imap, smtp]
related: [self-hosting/mail-relay, self-hosting/keep-your-mail, connect/mail-client, connect/calendar-client]
order: 40
updated: 2026-12-23
---

When you answer yes to **Host email on this server?**, Eigen runs the mail server and holds everyone's mailbox. People read their mail in the Mail app and in any mail app on their phone or computer. After the install, add the DNS records below so mail arrives and other servers trust what you send.

In the examples, Eigen runs at `eigen.example.com` and that is also the mail domain.

## Add the mail DNS records

When the mail server starts for the first time, it makes a DKIM key in `data/dkim/eigen.txt` in the install folder.

That file splits the value into several parts in double quotes, like `"v=DKIM1; h=sha256; k=rsa; "`, `"p=MIIBIjAN…"`, and the rest of the key. Most DNS panels want one value: join the quoted parts without the quotes and without spaces between them. The result starts with `v=DKIM1;` and holds the whole key after `p=` as one unbroken string.

Add these records:

| Type | Name | Value |
|---|---|---|
| MX | `eigen.example.com` | `10 eigen.example.com` |
| TXT | `eigen.example.com` | `"v=spf1 mx ~all"` |
| TXT | `eigen._domainkey.eigen.example.com` | the DKIM key |
| TXT | `_dmarc.eigen.example.com` | `"v=DMARC1; p=quarantine; rua=mailto:postmaster@eigen.example.com"` |
| SRV | `_imaps._tcp.eigen.example.com` | `0 1 993 eigen.example.com` |
| SRV | `_submission._tcp.eigen.example.com` | `0 1 587 eigen.example.com` |
| SRV | `_caldavs._tcp.eigen.example.com` | `0 1 443 eigen.example.com` |
| SRV | `_carddavs._tcp.eigen.example.com` | `0 1 443 eigen.example.com` |
| TXT | `_caldavs._tcp.eigen.example.com` | `"path=/dav/"` |
| TXT | `_carddavs._tcp.eigen.example.com` | `"path=/dav/"` |

The mail server listens on IPv4, so `eigen.example.com` needs an A record.

Sending through a relay? Add its SPF domain to the SPF record, like `"v=spf1 mx include:your-relay.com ~all"`.

Also set the **reverse DNS (PTR) record** of your server's IP address to your domain, in the panel of your hosting provider. Many mail servers check it.

<div class="eigen-callout">

Registrar forms often add your domain to the name by themselves. Enter `_imaps._tcp`, not `_imaps._tcp.eigen.example.com`, or the record lands one level too deep. Forms that split an SRV name into fields want service `_imaps`, protocol `tcp`, and name `@`.

</div>

## Use a mail domain other than the web address

Eigen can run at `eigen.example.com` while addresses are `you@example.com`. Answer `eigen.example.com` to the first setup question and `example.com` to the second.

The mail records then live on the mail domain, and point at the web address:

```
example.com.                     MX   10 eigen.example.com.
example.com.                     TXT  "v=spf1 mx ~all"
_dmarc.example.com.              TXT  "v=DMARC1; p=quarantine; rua=mailto:postmaster@example.com"
eigen._domainkey.example.com.    TXT  "<the DKIM key>"
_imaps._tcp.example.com.         SRV  0 1 993 eigen.example.com.
_submission._tcp.example.com.    SRV  0 1 587 eigen.example.com.
_caldavs._tcp.example.com.       SRV  0 1 443 eigen.example.com.
_carddavs._tcp.example.com.      SRV  0 1 443 eigen.example.com.
_caldavs._tcp.example.com.       TXT  "path=/dav/"
_carddavs._tcp.example.com.      TXT  "path=/dav/"
```

Mail apps such as Thunderbird look for their settings at `autoconfig.example.com`. Point that name at the same IP address: setup lists it as an optional A record. Eigen gets the certificate and answers there with the right servers and ports. If you add the record after the install, that can take up to six hours. If Eigen has been running for more than a month by then, run `./eigen stop` and then `./eigen restart`. Behind your own web server, [add the name there too](/support/self-hosting/behind-your-web-server#mail-settings-for-mail-apps).

## Outgoing port 25

Eigen delivers mail straight to the receiving server over port 25. Some providers block that port on new accounts. Ask them to open it, or send through a relay: see [Choose a mail relay](/support/self-hosting/mail-relay). To add a relay later, run `./eigen setup` again.

## Spam filter

Eigen checks the mail that arrives from other mail servers for spam, unless you answered no to **Check incoming mail for spam?**. To turn it off or on, run `./eigen setup` again. Without the filter, nobody's [away reply](/support/mail/away-reply) goes out.

Mail the filter marks as spam lands in the person's **Spam** mailbox instead of the inbox. **Report spam** and **Not spam** in Mail teach the filter.

The filter asks rspamd.com whether parts of a message are known spam, by encrypted hashes, and public blocklists such as Spamhaus about the sending server and the links in a message. The message itself never leaves your server. To see what the filter does, run `./eigen logs rspamd`.

## Connect mail and calendar apps

People connect their own apps with the settings on their **Integrations** page in Space. See [Set up Eigen Mail in a mail client](/support/connect/mail-client) and [Set up Eigen Calendar in a calendar client](/support/connect/calendar-client). The server is your web address, IMAP is on port 993 and sending on port 465, both with SSL/TLS.

## Block password guessing

Eigen limits failed sign-ins per account and per IP address. To block password guessing at the firewall as well, install fail2ban with the two rules Eigen comes with, one for sending and one for IMAP. Each bans an IP address after five failed sign-ins in ten minutes:

```bash
apt-get install fail2ban
cp /opt/eigen/docker/fail2ban/filter.d/*.conf /etc/fail2ban/filter.d/
cp /opt/eigen/docker/fail2ban/jail.d/eigen-mail-sasl.conf /etc/fail2ban/jail.d/
systemctl enable --now fail2ban
systemctl restart fail2ban
```

`fail2ban-client status eigen-postfix-sasl` shows what it caught. After an update, `./eigen` copies the rules again and reloads fail2ban, or prints the command to run as root. `docker/fail2ban/README.md` in the install folder has the details.
