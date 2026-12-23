import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import MailComposer from 'nodemailer/lib/mail-composer';
import { getOrgName } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { buildMailOptions, composeRfc822, createTransport, sendMail } from '../../lib/mailer/mailer';
import { restoreEnvAfterEach } from '../env-test-helpers';

// nodemailer's Transporter type does not surface the resolved options the factory built, so the
// suite reads them through this one cast.
function transportOptions(transport: ReturnType<typeof createTransport>): Record<string, unknown> {
    return (transport as unknown as { options: Record<string, unknown> }).options;
}

describe('createTransport', () => {
    restoreEnvAfterEach([
        'MAIL_ENABLED',
        'SMTP_HOST',
        'SMTP_PORT',
        'SMTP_RELAY_HOST',
        'SMTP_RELAY_PORT',
        'SMTP_RELAY_USER',
        'SMTP_RELAY_PASSWORD',
    ]);

    const relay = (port: string, user?: string, password?: string) => {
        process.env['MAIL_ENABLED'] = '0';
        process.env['SMTP_RELAY_HOST'] = 'smtp-relay.brevo.com';
        process.env['SMTP_RELAY_PORT'] = port;
        if (user === undefined) delete process.env['SMTP_RELAY_USER'];
        else process.env['SMTP_RELAY_USER'] = user;
        if (password === undefined) delete process.env['SMTP_RELAY_PASSWORD'];
        else process.env['SMTP_RELAY_PASSWORD'] = password;
    };

    test('hosting mail, it hands mail to postfix anonymously, whatever relay Postfix itself uses', () => {
        process.env['MAIL_ENABLED'] = '1';
        process.env['SMTP_HOST'] = 'postfix';
        process.env['SMTP_PORT'] = '25';
        process.env['SMTP_RELAY_HOST'] = 'smtp-relay.brevo.com';
        process.env['SMTP_RELAY_USER'] = 'relay-user';
        process.env['SMTP_RELAY_PASSWORD'] = 'relay-secret';
        const opts = transportOptions(createTransport());
        expect(opts['host']).toBe('postfix');
        expect(opts['port']).toBe(25);
        expect(opts['secure']).toBe(false);
        expect(opts['auth']).toBeUndefined();
        expect(opts['requireTLS']).toBe(false);
        expect(opts['tls']).toEqual({ rejectUnauthorized: false });
    });

    test('without hosted mail it sends through the relay, and verifies the certificate once it authenticates', () => {
        relay('587', 'relay-user', 'relay-secret');
        const opts = transportOptions(createTransport());
        expect(opts['host']).toBe('smtp-relay.brevo.com');
        expect(opts['port']).toBe(587);
        expect(opts['auth']).toEqual({ user: 'relay-user', pass: 'relay-secret' });
        expect(opts['secure']).toBe(false);
        expect(opts['requireTLS']).toBe(true);
        expect(opts['tls']).toEqual({ rejectUnauthorized: true });
    });

    test('an anonymous relay keeps opportunistic TLS', () => {
        relay('1025');
        const opts = transportOptions(createTransport());
        expect(opts['auth']).toBeUndefined();
        expect(opts['requireTLS']).toBe(false);
        expect(opts['tls']).toEqual({ rejectUnauthorized: false });
    });

    test.each([
        ['Postfix', '1'],
        ['the relay', '0'],
    ])('gives up on %s after ten seconds without a connection', (_server, mailEnabled) => {
        relay('587');
        process.env['MAIL_ENABLED'] = mailEnabled;
        process.env['SMTP_HOST'] = 'postfix';
        expect(transportOptions(createTransport())['connectionTimeout']).toBe(10_000);
    });

    test('without hosted mail and without a relay it refuses to send, naming the missing key', () => {
        process.env['MAIL_ENABLED'] = '0';
        delete process.env['SMTP_RELAY_HOST'];
        expect(() => createTransport()).toThrow('SMTP_RELAY_HOST is unset');
    });

    test('refuses a relay user without a password', () => {
        relay('587', 'relay-user');
        expect(() => createTransport()).toThrow('SMTP_RELAY_USER is set without SMTP_RELAY_PASSWORD');
    });

    test('uses implicit TLS on port 465', () => {
        relay('465');
        expect(transportOptions(createTransport())['secure']).toBe(true);
    });

    test('with hosted mail it refuses to send when the Postfix host is missing', () => {
        process.env['MAIL_ENABLED'] = '1';
        delete process.env['SMTP_HOST'];
        process.env['SMTP_RELAY_HOST'] = 'smtp-relay.brevo.com';
        expect(() => createTransport()).toThrow('SMTP_HOST is unset');
    });
});

describe('sendMail', () => {
    restoreEnvAfterEach(['MAIL_ENABLED', 'SMTP_HOST', 'SMTP_PORT']);

    test('a send the mail server refuses reports false', async () => {
        const server = Bun.listen({
            hostname: '127.0.0.1',
            port: 0,
            socket: {
                open: (socket) => {
                    socket.write('554 5.7.1 Relay refused\r\n');
                },
                data: () => {},
            },
        });
        try {
            process.env['MAIL_ENABLED'] = '1';
            process.env['SMTP_HOST'] = '127.0.0.1';
            process.env['SMTP_PORT'] = String(server.port);
            const message = { to: [{ name: '', address: 'bob@example.com' }], subject: 'Refused', text: 'body' };
            expect(await sendMail(message)).toBe(false);
        } finally {
            server.stop(true);
        }
    });
});

describe('the system sender', () => {
    restoreEnvAfterEach(['MAIL_DOMAIN']);
    afterEach(() => updateServerSettings({ mail: { senderName: '', senderAddress: '' } }));

    const systemFrom = () => buildMailOptions({ to: [], subject: 's', text: 't' }).from;

    test('unnamed, it is the org name at noreply@ the mail domain', () => {
        process.env['MAIL_DOMAIN'] = 'example.org';
        expect(systemFrom()).toEqual({ name: getOrgName(), address: 'noreply@example.org' });
    });

    test('the admin names it in the server settings', async () => {
        await updateServerSettings({ mail: { senderName: 'Acme Mail', senderAddress: 'eigen@acme.nl' } });
        expect(systemFrom()).toEqual({ name: 'Acme Mail', address: 'eigen@acme.nl' });
    });

    test('an address alone keeps the org name', async () => {
        await updateServerSettings({ mail: { senderAddress: 'eigen@acme.nl' } });
        expect(systemFrom()).toEqual({ name: getOrgName(), address: 'eigen@acme.nl' });
    });
});

describe('mail from a person', () => {
    restoreEnvAfterEach(['MAIL_DOMAIN', 'MAIL_ENABLED']);
    beforeEach(() => updateServerSettings({ mail: { senderAddress: 'eigen@acme.nl' } }));
    afterEach(() => updateServerSettings({ mail: { senderAddress: '', relaySendsAsUsers: false } }));

    const setup = (mailEnabled: boolean, relaySendsAsUsers = false) => {
        process.env['MAIL_DOMAIN'] = 'acme.nl';
        process.env['MAIL_ENABLED'] = mailEnabled ? '1' : '0';
        return updateServerSettings({ mail: { relaySendsAsUsers } });
    };
    const optionsFrom = (address: string, name = 'Alice') =>
        buildMailOptions({
            from: { name, address },
            to: [{ name: '', address: 'bob@example.com' }],
            subject: 's',
            text: 't',
            envelope: { to: ['bob@example.com'] },
        });
    const via = (address: string) => ({
        from: { name: `Alice via ${getOrgName()}`, address: 'eigen@acme.nl' },
        replyTo: { name: 'Alice', address },
        envelope: { from: 'eigen@acme.nl', to: ['bob@example.com'] },
    });
    const own = (address: string) => ({
        from: { name: 'Alice', address },
        envelope: { from: address, to: ['bob@example.com'] },
    });

    test('with hosted mail, an address on the mail domain sends as itself', async () => {
        await setup(true);
        const options = optionsFrom('alice@acme.nl');
        expect(options).toMatchObject(own('alice@acme.nl'));
        expect('replyTo' in options).toBe(false);
    });

    test('with hosted mail, an outside address goes out via the system sender', async () => {
        await setup(true);
        expect(optionsFrom('alice@gmail.com')).toMatchObject(via('alice@gmail.com'));
    });

    test('through a relay that takes the mail domain, an address on it sends as itself', async () => {
        await setup(false, true);
        const options = optionsFrom('alice@acme.nl');
        expect(options).toMatchObject(own('alice@acme.nl'));
        expect('replyTo' in options).toBe(false);
    });

    test('through a relay that takes only the system sender, every address goes out via it', async () => {
        await setup(false);
        expect(optionsFrom('alice@acme.nl')).toMatchObject(via('alice@acme.nl'));
        await setup(false, true);
        expect(optionsFrom('alice@gmail.com')).toMatchObject(via('alice@gmail.com'));
    });

    test('a person without a name is named by address', async () => {
        await setup(true);
        expect(optionsFrom('alice@gmail.com', '').from).toEqual({
            name: `alice@gmail.com via ${getOrgName()}`,
            address: 'eigen@acme.nl',
        });
    });

    test('without a per-copy envelope, the SMTP sender follows From and Reply-To lands in the headers', async () => {
        await setup(true);
        const options = buildMailOptions({
            from: { name: 'Alice', address: 'alice@gmail.com' },
            to: [{ name: '', address: 'bob@example.com' }],
            subject: 's',
            text: 't',
        });
        const node = new MailComposer(options).compile();
        expect(node.getEnvelope().from).toBe('eigen@acme.nl');
        const raw = (await node.build()).toString();
        expect(raw).toContain(`From: Alice via ${getOrgName()} <eigen@acme.nl>`);
        expect(raw).toContain('Reply-To: Alice <alice@gmail.com>');
    });
});

describe('an invitation', () => {
    const ics = [
        'BEGIN:VCALENDAR',
        'METHOD:CANCEL',
        'BEGIN:VEVENT',
        'UID:talk@example.com',
        'END:VEVENT',
        'END:VCALENDAR',
    ];

    // Apple Mail shows each calendar part as its own invitation, so a second copy as a file reads as two.
    test('carries its calendar once, as the text/calendar alternative beside the text and the HTML', async () => {
        const raw = (
            await composeRfc822({
                to: [{ name: '', address: 'bob@example.com' }],
                subject: 'Canceled: Talk',
                text: 't',
                html: '<p>t</p>',
                icalEvent: { method: 'CANCEL', content: ics.join('\r\n') },
            })
        ).toString();
        const boundary = raw.match(/^Content-Type: multipart\/alternative;\s+boundary="([^"]+)"/m)?.[1];
        const alternatives = raw.split(`--${boundary}`).map((part) => part.match(/^Content-Type: ([^\r\n]+)/m)?.[1]);

        expect(raw.match(/^Content-Type: (text\/calendar|application\/ics)/gim)).toEqual([
            'Content-Type: text/calendar',
        ]);
        expect(alternatives).toContain('text/calendar; charset=utf-8; method=CANCEL');
        expect(alternatives).toContain('text/plain; charset=utf-8');
    });

    // A line over 998 characters gets folded by Postfix after OpenDKIM signed it, so the receiver sees dkim=fail.
    test('wraps a long calendar at 76 characters a line, and it decodes back to the event', async () => {
        const description = `DESCRIPTION:${'Agenda: budget, hiring and the roadmap. '.repeat(40)}`;
        const event = [...ics.slice(0, 4), description, ...ics.slice(4)].join('\r\n');
        const raw = (
            await composeRfc822({
                to: [{ name: '', address: 'bob@example.com' }],
                subject: 'Invitation: Talk',
                text: 't',
                html: '<p>t</p>',
                icalEvent: { method: 'REQUEST', content: event },
            })
        ).toString();
        const boundary = raw.match(/^Content-Type: multipart\/alternative;\s+boundary="([^"]+)"/m)?.[1];
        const parts = raw.split(`--${boundary}`);
        const calendar = parts.find((part) => /^Content-Type: text\/calendar/m.test(part)) ?? '';
        const [headers = '', body = ''] = calendar.split('\r\n\r\n');

        expect(event.length).toBeGreaterThan(1000);
        expect(parts.at(-2)).toBe(calendar);
        expect(headers).toMatch(/^Content-Type: text\/calendar; charset=utf-8; method=REQUEST$/m);
        expect(headers).toMatch(/^Content-Transfer-Encoding: base64$/m);
        expect(body.split('\r\n').filter((line) => line.length > 76)).toEqual([]);
        expect(Buffer.from(body, 'base64').toString('utf-8')).toBe(event);
    });
});
