// The setup questions of ./eigen setup, and the .env.production they write: the web address, the mail domain,
// the web server, mail, the spam filter and the relay, a Docker subnet no other network uses, and the secrets the
// services share, such as rspamd's password. A rerun asks again with the current answers as defaults and keeps every
// key it does not know. With --backfill, as an update runs it, it only adds what a new release needs. --demo makes
// the server a public demo, which hosts and sends no mail.

import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { parseArgs } from 'node:util';
import { APP_URLS } from '@workspace/lib/constants/app-urls';
import { DEFAULT_RELAY_PORT } from '@workspace/lib/constants/mail';
import { isRecord } from '@workspace/lib/guards';
import { isStringList, parseJson, validateDomainName, validateEmailAddress } from '@workspace/lib/validation';
import { isMailEnabled } from '../lib/config/env';
import { SERVER_DIR, SERVER_FILES } from '../lib/config/paths';
import { PIN_KEYS } from '../lib/config/release';
import { readEnvFile, writeEnvFile } from './env-file';
import { DATA, ENV_PATH, installOwner, ownAs, ROOT } from './install';
import type { Ui } from './ui';
import { createUi } from './ui';

export type ConfigureAnswers = {
    domain: string;
    mail: boolean;
    spamFilter: boolean;
    mailDomain: string;
    behindProxy: boolean;
    staticAddress: string;
    contactEmail: string;
    relay: { host: string; port: string; user: string; password: string } | null;
    subnet: string | null;
    demo: boolean;
};

export type DockerNetwork = {
    Name: string;
    Labels: Record<string, string> | null;
    IPAM: { Config: { Subnet?: string }[] | null };
};

const DEFAULT_SUBNET = '172.20.0.0/24';
// Enough for a host that runs a few Eigen stacks side by side.
const SUBNET_CANDIDATES = [
    DEFAULT_SUBNET,
    '172.30.0.0/24',
    '172.31.0.0/24',
    ...[20, 21, 22, 23].map((n) => `10.${n}.0.0/24`),
];
const PROXY_SNIPPETS = join(ROOT, 'docker/proxy');
export const CONFIGURE_OPTIONS = {
    domain: { type: 'string' },
    mail: { type: 'boolean' },
    'no-mail': { type: 'boolean' },
    'spam-filter': { type: 'boolean' },
    'no-spam-filter': { type: 'boolean' },
    'mail-domain': { type: 'string' },
    proxy: { type: 'string' },
    'no-proxy': { type: 'boolean' },
    'contact-email': { type: 'string' },
    relay: { type: 'string' },
    'no-relay': { type: 'boolean' },
    'relay-user': { type: 'string' },
    'relay-password-env': { type: 'string' },
    demo: { type: 'boolean' },
    yes: { type: 'boolean' },
    backfill: { type: 'boolean' },
} as const;
export const CONFIGURE_USAGE = `Usage: ./eigen setup [flags]

Asks the setup questions and writes ${ENV_PATH}. Any flag but --demo makes the run non-interactive:
questions no flag answers are read from stdin, one line each. An empty line keeps the answer
in brackets; - clears an optional answer; a choice is answered with its number.

  --domain <name>              Web address, like eigen.example.com
  --mail-domain <name>         The domain of every user's address, like example.com
  --proxy <host:port>          Run behind your own web server, which forwards to host:port
  --no-proxy                   Let Eigen's own web server take ports 80 and 443
  --contact-email <address>    Contact address for Let's Encrypt
  --mail | --no-mail           Host email on this server
  --spam-filter | --no-spam-filter
                               Check incoming mail for spam, with hosted email
  --relay <host:port>          Send outgoing mail through this relay
  --no-relay                   No relay
  --relay-user <name>          Relay user name
  --relay-password-env <VAR>   Read the relay password from this environment variable
  --demo                       Make this empty server a public demo that resets every hour. Never asked,
                               and a rerun keeps it. A demo hosts and sends no mail
  --yes                        Keep the current or default answer for every flag not given
  --help                       Show this help`;

export async function configure(
    flags: ReturnType<typeof parseArgs<{ options: typeof CONFIGURE_OPTIONS }>>['values'],
): Promise<void> {
    const backfill = flags.backfill === true;
    const acceptDefaults = backfill || flags.yes === true;
    // Annotated, so TypeScript sees that ui.fail never returns.
    const ui: Ui = await createUi(Object.keys(flags).some((flag) => flag !== 'demo'));
    const existing = readEnvFile(ENV_PATH);
    if (backfill && !existing.get('DOMAIN')) ui.fail(`${ENV_PATH} has no DOMAIN.`, 'Run ./eigen setup first.');
    ui.intro('Configure Eigen');
    ui.explain('A few questions. Enter keeps the suggested answer.');

    const answer = async (
        question: { message: string; help: string; flag: string; placeholder?: string },
        given: string | undefined,
        initial: string,
        validate: (value: string) => string | undefined,
    ): Promise<string> => {
        const { message, flag } = question;
        if (given !== undefined) {
            const error = validate(given);
            return error ? ui.fail(`${flag}: ${error}`, `Pass a valid ${flag}.`) : given;
        }
        // Everything a backfill does not add, the final merge puts back as it was.
        if (backfill) return initial;
        if (acceptDefaults)
            return validate(initial) ? ui.fail(`No answer for "${message}".`, `Pass ${flag}.`) : initial;
        return ui.ask({ ...question, initial, validate });
    };
    const decide = async (
        given: boolean | undefined,
        initial: boolean,
        ask: (initial: boolean) => Promise<boolean>,
    ) => {
        if (given !== undefined) return given;
        if (acceptDefaults) return initial;
        return ask(initial);
    };

    const domain = cleanDomain(
        await answer(
            {
                message: 'Where will Eigen be hosted?',
                help: 'The web address people open, like eigen.example.com. You must be able to set its DNS records.',
                flag: '--domain',
                placeholder: 'eigen.example.com',
            },
            flags.domain,
            existing.get('DOMAIN') ?? '',
            validateDomain,
        ),
    );
    const setMailDomain = readSetMailDomain();
    const givenMailDomain = flags['mail-domain'];
    if (setMailDomain && givenMailDomain !== undefined && cleanDomain(givenMailDomain) !== setMailDomain) {
        ui.fail(
            `--mail-domain: the accounts Eigen makes are on ${setMailDomain}, so the mail domain cannot change.`,
            'Leave out --mail-domain.',
        );
    }
    if (setMailDomain && !backfill) {
        ui.note(`Mail domain: ${setMailDomain}`, ['Set at the first setup; the accounts Eigen makes are on it.']);
    }
    const mailDomain =
        setMailDomain ??
        cleanDomain(
            await answer(
                {
                    message: 'Which mail domain will you use?',
                    help:
                        'Everyone signs in with an address on it, like jane@example.com.\n' +
                        'Already have email on a domain? Answer it, so everyone signs in with that address.',
                    flag: '--mail-domain',
                },
                givenMailDomain,
                existing.get('MAIL_DOMAIN') || (domain === 'localhost' ? 'eigen.localhost' : domain),
                validateMailDomain,
            ),
        );
    const behindProxy = await decide(
        flags.proxy !== undefined ? true : flags['no-proxy'] ? false : undefined,
        (existing.get('COMPOSE_PROFILES') ?? '').split(',').includes('static'),
        (initial) =>
            ui.select({
                message: 'How do people reach Eigen over HTTPS?',
                options: [
                    { value: false, label: 'Eigen handles it on ports 80 and 443', hint: 'gets its own certificate' },
                    { value: true, label: 'My web server forwards to Eigen', hint: 'nginx, Apache, Caddy, a NAS' },
                ],
                initial,
                flag: '--proxy <host:port> or --no-proxy',
            }),
    );
    const staticHost = existing.get('EIGEN_STATIC_HOST') || '127.0.0.1';
    const currentStatic = `${staticHost}:${existing.get('EIGEN_STATIC_PORT') || '8080'}`;
    const staticAddress = behindProxy
        ? await answer(
              {
                  message: 'Where should Eigen listen for your web server, as host:port?',
                  help:
                      '127.0.0.1 keeps it on this machine.\n' +
                      'For a web server in Docker, use the Docker host, like 172.17.0.1.',
                  flag: '--proxy',
              },
              flags.proxy,
              currentStatic,
              validateAddress,
          )
        : currentStatic;
    // Only the bundled Caddy asks Let's Encrypt for a certificate.
    const currentContact = existing.get('ACME_EMAIL') || `admin@${mailDomain}`;
    const contactEmail =
        !behindProxy || flags['contact-email'] !== undefined
            ? await answer(
                  {
                      message: "Which email address should Let's Encrypt use?",
                      help: 'It only writes about problems with the HTTPS certificate.',
                      flag: '--contact-email',
                  },
                  flags['contact-email'],
                  currentContact,
                  validateEmail,
              )
            : currentContact;

    // Never asked, as the demo's hourly reset wipes the server. Its entry needs no mail, and it sends none.
    const demo = flags.demo === true || existing.get('EIGEN_DEMO') === '1';
    if (demo && (flags.mail || flags.relay !== undefined)) {
        ui.fail('A demo server hosts and sends no mail.', 'Leave out --mail and --relay.');
    }
    const mail = await decide(
        demo || flags['no-mail'] ? false : flags.mail,
        isMailEnabled(Object.fromEntries(existing)),
        (initial) =>
            ui.confirm({
                message: 'Host email on this server?',
                help:
                    'Yes: Eigen hosts the mailboxes, on ports 25, 465, 587 and 993.\n' +
                    'No: Eigen hosts no mailboxes. There is no Mail app, and email stays where it is.',
                flag: '--mail or --no-mail',
                initial,
            }),
    );
    // On by default with mail. Setup writes RSPAMD_PASSWORD, so a mail install without it was never asked.
    const profiles = (existing.get('COMPOSE_PROFILES') ?? '').split(',');
    const neverAsked = profiles.includes('mail') && !existing.has('RSPAMD_PASSWORD');
    const spamFilter =
        mail &&
        (await decide(
            flags['spam-filter'] ? true : flags['no-spam-filter'] ? false : undefined,
            profiles.includes('spam') || !profiles.includes('mail') || neverAsked,
            (initial) =>
                ui.confirm({
                    message: 'Check incoming mail for spam?',
                    help:
                        'Yes: rspamd scores the mail other servers send. It takes about 120 MB of memory.\n' +
                        'No: incoming mail is not checked for spam.',
                    flag: '--spam-filter or --no-spam-filter',
                    initial,
                }),
        ));

    const currentHost = existing.get('SMTP_RELAY_HOST');
    const relayAnswer = demo
        ? ''
        : await answer(
              {
                  message: 'Which mail relay should Eigen send through, as host:port?',
                  help: mail
                      ? 'Useful when your provider blocks port 25. Leave it empty to send directly.'
                      : 'Eigen needs one to send sign-in codes, invitations and notifications.',
                  flag: '--relay',
              },
              flags['no-relay'] ? '' : flags.relay,
              currentHost ? `${currentHost}:${existing.get('SMTP_RELAY_PORT') || DEFAULT_RELAY_PORT}` : '',
              validateRelay,
          );
    let relay: ConfigureAnswers['relay'] = null;
    if (relayAnswer) {
        const [host = '', port = String(DEFAULT_RELAY_PORT)] = relayAnswer.split(':');
        const user = await answer(
            {
                message: "What is the relay's user name? (optional)",
                help: 'Leave it empty if the relay needs none.',
                flag: '--relay-user',
            },
            flags['relay-user'],
            existing.get('SMTP_RELAY_USER') ?? '',
            validateText,
        );
        const current = existing.get('SMTP_RELAY_PASSWORD') ?? '';
        const passwordEnv = flags['relay-password-env'];
        let password = user ? current : '';
        if (user && passwordEnv !== undefined) {
            password =
                process.env[passwordEnv] ??
                ui.fail(`--relay-password-env: ${passwordEnv} is not set.`, `Export the password as ${passwordEnv}.`);
        } else if (user && !acceptDefaults) {
            const keep = current ? ', or --yes to keep the current password' : '';
            password =
                (await ui.password({
                    message: current
                        ? "What is the relay's password? (empty keeps the current one)"
                        : "What is the relay's password?",
                    help: `Saved in ${ENV_PATH}, readable by its owner and by group 1000, the group Eigen runs as.`,
                    validate: (value) => (value || current ? validateText(value) : 'Enter the relay password.'),
                    flag: `--relay-password-env <VAR>${keep}`,
                })) || current;
        }
        if (user && !password) ui.fail('A relay user needs a password.', 'Pass --relay-password-env <VAR>.');
        if (validateText(password)) ui.fail('The relay password contains control characters.', 'Remove them.');
        relay = { host, port, user, password };
    }

    // Only the launcher's setup lists the host's networks to pick a subnet from; without the list, the default.
    const networksFile = process.env['EIGEN_DOCKER_NETWORKS'];
    let subnet = existing.get('EIGEN_SUBNET') ?? null;
    if (subnet === null && networksFile) {
        // Compose takes COMPOSE_PROJECT_NAME from the env file over the folder name, which is /install in here.
        const project =
            existing.get('COMPOSE_PROJECT_NAME') ||
            process.env['EIGEN_PROJECT'] ||
            ui.fail('EIGEN_PROJECT is not set.', 'Run configure through ./eigen setup.');
        const networks = readDockerNetworks(networksFile);
        if (!networks) ui.fail('Could not read the list of Docker networks.', 'Run ./eigen setup again.');
        subnet =
            chooseSubnet(networks, project) ??
            ui.fail(
                'Every subnet Eigen tries is taken by another Docker network on this host.',
                `Set EIGEN_SUBNET in ${ENV_PATH} to a free /24, like 10.99.0.0/24, then run ./eigen setup again.`,
            );
    }

    const entries = configureEntries(existing, {
        domain,
        mail,
        spamFilter,
        mailDomain,
        behindProxy,
        staticAddress,
        contactEmail,
        relay,
        subnet,
        demo,
    });
    // A backfill keeps every existing value but the release pins the launcher passes, and gives a mail install that was
    // never asked the spam filter, as a new setup would.
    const written = backfill ? new Map([...entries, ...existing]) : entries;
    if (backfill && neverAsked && !profiles.includes('spam')) {
        written.set('COMPOSE_PROFILES', [...profiles, 'spam'].join(','));
    }
    // Passed in release mode alone: a local build's image sets its own EIGEN_REGISTRY, which is no pin.
    if (process.env['EIGEN_VERSION']) {
        for (const key of PIN_KEYS) {
            const value = process.env[key];
            if (value) written.set(key, value);
        }
    }
    const changed = [...written.keys()].filter((key) => written.get(key) !== existing.get(key));
    if (changed.length === 0 && written.size === existing.size) {
        ui.outro('Configuration unchanged.');
        return;
    }
    writeEnvFile(ENV_PATH, written);
    ownAs(ENV_PATH, installOwner('.'));
    if (backfill) {
        ui.outro(`${ENV_PATH}: set ${changed.join(', ')}.`);
        return;
    }

    if (!mail && !relay && !demo) {
        ui.warn('No relay', [
            'Eigen sends no email: no sign-in codes, invitations or notifications.',
            'Run ./eigen setup again to add a relay.',
        ]);
    }

    if (behindProxy) {
        const [bindHost, bindPort] = staticAddress.split(':');
        const target = `${bindHost === '0.0.0.0' ? '127.0.0.1' : bindHost}:${bindPort}`;
        for (const name of ['eigen.nginx.conf', 'eigen.Caddyfile', 'eigen.apache.conf']) {
            const template = readFileSync(join(PROXY_SNIPPETS, name), 'utf8');
            writeFileSync(name, template.replaceAll('{{DOMAIN}}', domain).replaceAll('{{TARGET}}', target));
        }
        ui.note(`Point your web server at ${target}`, [
            'eigen.nginx.conf   link into /etc/nginx/sites-enabled/, reload nginx',
            'eigen.apache.conf  copy to sites-available/eigen.conf, a2ensite eigen',
            'eigen.Caddyfile    import in your Caddyfile, reload Caddy',
            `nginx and Apache expect a certbot certificate for ${domain}.`,
        ]);
    }

    // A local trial needs no DNS.
    if (!/(^|\.)localhost$/.test(domain)) {
        const server = "your server's IP address";
        const records = [['A', domain, server]];
        if (mail) {
            if (mailDomain !== domain) records.push(['A', `autoconfig.${mailDomain}`, `${server} (optional)`]);
            records.push(
                ['MX', mailDomain, `10 ${domain}.`],
                ['TXT', mailDomain, `"v=spf1 mx${relay ? " include:<your relay's SPF domain>" : ''} ~all"`],
                ['TXT', `eigen._domainkey.${mailDomain}`, 'the DKIM key from the postfix log after the first start'],
                ['TXT', `_dmarc.${mailDomain}`, `"v=DMARC1; p=quarantine; rua=mailto:postmaster@${mailDomain}"`],
                ['SRV', `_imaps._tcp.${mailDomain}`, `0 1 993 ${domain}.`],
                ['SRV', `_submission._tcp.${mailDomain}`, `0 1 587 ${domain}.`],
                ['SRV', `_caldavs._tcp.${mailDomain}`, `0 1 443 ${domain}.`],
                ['SRV', `_carddavs._tcp.${mailDomain}`, `0 1 443 ${domain}.`],
                ['TXT', `_caldavs._tcp.${mailDomain}`, '"path=/dav/"'],
                ['TXT', `_carddavs._tcp.${mailDomain}`, '"path=/dav/"'],
                ['PTR', server, `${domain}, set at your hosting provider`],
            );
        }
        const width = Math.max(...records.map(([, name = '']) => name.length)) + 2;
        ui.note(
            'Add these DNS records',
            records.map(([type = '', name = '', value]) => `${type.padEnd(5)}${name.padEnd(width)}${value}`),
        );
    }
    ui.outro('Configuration saved.');
}

const NO_CONTROL = /^\P{Cc}*$/u;

function cleanDomain(value: string): string {
    return value
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')
        .toLowerCase();
}

function isPort(value: string): boolean {
    return /^\d{1,5}$/.test(value) && +value > 0 && +value < 65536;
}

function validateDomain(value: string): string | undefined {
    const domain = cleanDomain(value);
    if (domain !== 'localhost' && !validateDomainName(domain)) {
        return 'Enter a web address, like eigen.example.com, without https:// or a path.';
    }
}

// User addresses need a dot in their domain, so a mail domain cannot be localhost.
function validateMailDomain(value: string): string | undefined {
    if (!validateDomainName(cleanDomain(value))) {
        return 'Enter a mail domain with a dot, like example.com. To try Eigen locally, use eigen.localhost.';
    }
}

function validateEmail(value: string): string | undefined {
    if (!validateEmailAddress(value) || !NO_CONTROL.test(value))
        return 'Enter an email address like admin@example.com.';
}

function validateText(value: string): string | undefined {
    if (!NO_CONTROL.test(value)) return 'Remove the control characters from this answer.';
}

function validateAddress(value: string): string | undefined {
    const [host = '', port = '', extra] = value.split(':');
    const octets = host.split('.');
    const validHost = octets.length === 4 && octets.every((octet) => /^\d{1,3}$/.test(octet) && +octet < 256);
    if (!validHost || !isPort(port) || extra !== undefined)
        return 'Enter an IPv4 address and port, like 127.0.0.1:8080.';
}

function validateRelay(value: string): string | undefined {
    if (value === '') return;
    const [host = '', port = String(DEFAULT_RELAY_PORT), extra] = value.split(':');
    if (!/^[a-z0-9][a-z0-9.-]*$/i.test(host) || !isPort(port) || extra !== undefined) {
        return 'Enter the relay as host:port, like smtp-relay.brevo.com:587.';
    }
}

// The server config that setup wrote, read straight from its file. The server-config module would open its store.
const SERVER_CONFIG = join(DATA, SERVER_DIR, SERVER_FILES.config);

// Setup records the mail domain. The accounts Eigen makes are on it, so it can't change; an unreadable data folder
// leaves the check to the API's boot.
function readSetMailDomain(): string | undefined {
    try {
        return JSON.parse(readFileSync(SERVER_CONFIG, 'utf8')).mailDomain || undefined;
    } catch {
        return undefined;
    }
}

// The launcher's `docker network inspect` output: another program's, so its shape is checked. Undefined when the file
// can't be read or holds something else.
function readDockerNetworks(file: string): DockerNetwork[] | undefined {
    let text: string;
    try {
        text = readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
    const networks = parseJson(text);
    return Array.isArray(networks) && networks.every(isDockerNetwork) ? networks : undefined;
}

function isDockerNetwork(value: unknown): value is DockerNetwork {
    if (!isRecord(value) || typeof value['Name'] !== 'string') return false;
    const { Labels: labels, IPAM: ipam } = value;
    if (labels !== null && !(isRecord(labels) && isStringList(Object.values(labels)))) return false;
    if (!isRecord(ipam)) return false;
    const config = ipam['Config'];
    return config === null || (Array.isArray(config) && config.every(isSubnetConfig));
}

function isSubnetConfig(value: unknown): value is { Subnet?: string } {
    return isRecord(value) && (value['Subnet'] === undefined || typeof value['Subnet'] === 'string');
}

function cidrRange(cidr: string): [number, number] {
    const [ip = '', prefix = '32'] = cidr.split('/');
    const start = ip.split('.').reduce((sum, octet) => sum * 256 + Number(octet), 0);
    return [start, start + 2 ** (32 - Number(prefix)) - 1];
}

// A rerun reuses the live network's subnet, or the running containers are orphaned. Undefined when all are taken.
export function chooseSubnet(networks: readonly DockerNetwork[], project: string): string | undefined {
    const live = networks.find(
        (network) => network.Name === `${project}_eigen` && network.Labels?.['com.docker.compose.project'] === project,
    );
    const liveSubnet = live?.IPAM.Config?.[0]?.Subnet;
    if (liveSubnet) return liveSubnet;
    const occupied = networks
        .flatMap((network) => network.IPAM.Config ?? [])
        .flatMap((config) => (config.Subnet && /^[\d.]+\/\d+$/.test(config.Subnet) ? [cidrRange(config.Subnet)] : []));
    return SUBNET_CANDIDATES.find((candidate) => {
        const [start, end] = cidrRange(candidate);
        return !occupied.some(([takenStart, takenEnd]) => start <= takenEnd && takenStart <= end);
    });
}

export function configureEntries(
    existing: ReadonlyMap<string, string>,
    answers: ConfigureAnswers,
): Map<string, string> {
    const entries = new Map(existing);
    const [staticHost = '', staticPort = ''] = answers.staticAddress.split(':');
    entries.set('DOMAIN', answers.domain);
    entries.set('MAIL_DOMAIN', answers.mailDomain);
    entries.set('ACME_EMAIL', answers.contactEmail);
    const profiles = [answers.behindProxy ? 'static' : 'edge'];
    if (answers.mail) profiles.push('mail');
    if (answers.spamFilter) profiles.push('spam');
    entries.set('COMPOSE_PROFILES', profiles.join(','));
    entries.set('MAIL_ENABLED', answers.mail ? '1' : '0');
    entries.set('EIGEN_STATIC_HOST', staticHost);
    entries.set('EIGEN_STATIC_PORT', staticPort);
    // Compose has no default for either, whether or not the mail profile runs unbound: this is their one default.
    const subnet = answers.subnet ?? DEFAULT_SUBNET;
    entries.set('EIGEN_SUBNET', subnet);
    if (!entries.has('EIGEN_UNBOUND_IP')) entries.set('EIGEN_UNBOUND_IP', subnet.replace(/\.0\/\d+$/, '.254'));

    // Postfix relays through these with hosted mail, the API without it.
    const relay = answers.relay ?? { host: '', port: '', user: '', password: '' };
    for (const [key, value] of [
        ['SMTP_RELAY_HOST', relay.host],
        ['SMTP_RELAY_PORT', relay.port],
        ['SMTP_RELAY_USER', relay.user],
        ['SMTP_RELAY_PASSWORD', relay.password],
    ] as const) {
        if (value) entries.set(key, value);
        else entries.delete(key);
    }

    // rspamd refuses to start without a password for its controller. Made with or without the spam filter, so the filter
    // turned on later finds one.
    if (!entries.get('RSPAMD_PASSWORD')) entries.set('RSPAMD_PASSWORD', randomBytes(24).toString('base64url'));
    // Dovecot's doveadm API takes it, and the API sends it to end a person's IMAP sessions. Made with or without mail,
    // so mail turned on later finds one.
    if (!entries.get('DOVEADM_API_KEY')) entries.set('DOVEADM_API_KEY', randomBytes(24).toString('base64url'));
    if (answers.demo) entries.set('EIGEN_DEMO', '1');

    entries.set('API_URL', `https://${answers.domain}`);
    for (const [key, value] of Object.entries(APP_URLS)) {
        if (!entries.has(key)) entries.set(key, value);
    }
    return entries;
}
