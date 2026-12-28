import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { sendMail, sendMailOrThrow, trySendMail } from '../../lib/mailer/mailer';
import { restoreEnvAfterEach } from '../env-test-helpers';
import type { SmtpServer } from '../smtp-test-helpers';
import { startSmtpServer } from '../smtp-test-helpers';

// What Postfix answers for a name it doesn't know, and for one it can't look up just now.
const UNKNOWN = '550 5.1.1 User unknown';
const TRY_LATER = '451 4.3.0 Temporary lookup failure';
let smtp: SmtpServer;

beforeAll(() => {
    smtp = startSmtpServer();
});

afterAll(() => smtp.stop());

describe('a send some recipients are refused for', () => {
    restoreEnvAfterEach(['MAIL_ENABLED', 'SMTP_HOST', 'SMTP_PORT']);

    beforeEach(() => {
        process.env['MAIL_ENABLED'] = '1';
        process.env['SMTP_HOST'] = '127.0.0.1';
        process.env['SMTP_PORT'] = String(smtp.port);
    });

    const message = {
        to: [
            { name: 'Bob', address: 'bob@test.eigen.is' },
            { name: '', address: 'bbo@test.eigen.is' },
        ],
        cc: [{ name: 'Carol', address: 'carol@test.eigen.is' }],
        subject: 'Quarterly numbers',
        text: 'Attached.',
    };
    const everyone = ['bob@test.eigen.is', 'bbo@test.eigen.is', 'carol@test.eigen.is'];

    // nodemailer hands a refused address back with the `xn--` domain it sent.
    test.each([
        [true, 'a server that takes the rest'],
        [false, 'a server that takes nobody'],
    ])('names a recipient by the domain people read, sent %p by %s', async (sent) => {
        smtp.refuse = new Map([['zoe@xn--mnchen-3ya.de', UNKNOWN]]);
        const zoe = { name: 'Zoe', address: 'zoe@münchen.de' };
        const to = sent ? [...message.to, zoe] : [zoe];
        expect(await trySendMail({ ...message, to, cc: [] })).toEqual({ sent, refused: ['zoe@münchen.de'] });
    });

    test('names the refused recipients and still sends to the rest', async () => {
        smtp.refuse = new Map([['bbo@test.eigen.is', UNKNOWN]]);
        expect(await trySendMail(message)).toEqual({ sent: true, refused: ['bbo@test.eigen.is'] });
        expect(await sendMail(message)).toBe(true);
        expect(await sendMailOrThrow(message)).toEqual(['bbo@test.eigen.is']);
    });

    test('names a recipient refused only for now when the rest take the message', async () => {
        smtp.refuse = new Map([['bbo@test.eigen.is', TRY_LATER]]);
        expect(await trySendMail(message)).toEqual({ sent: true, refused: ['bbo@test.eigen.is'] });
    });

    test('names nobody when the server takes every recipient', async () => {
        smtp.refuse = new Map();
        expect(await trySendMail(message)).toEqual({ sent: true, refused: [] });
    });

    test('is not sent at all when the server refuses every recipient, and names them all', async () => {
        smtp.refuse = new Map(everyone.map((address) => [address, UNKNOWN]));
        expect(await trySendMail(message)).toEqual({ sent: false, refused: everyone });
        expect(await sendMail(message)).toBe(false);
    });

    test('names nobody when the server refuses every recipient only for now', async () => {
        smtp.refuse = new Map(everyone.map((address) => [address, TRY_LATER]));
        expect(await trySendMail(message)).toEqual({ sent: false, refused: [] });
    });

    test('names nobody when one of the refusals is only for now', async () => {
        smtp.refuse = new Map(everyone.map((address) => [address, UNKNOWN]));
        smtp.refuse.set('carol@test.eigen.is', TRY_LATER);
        expect(await trySendMail(message)).toEqual({ sent: false, refused: [] });
    });

    test('names nobody when the server refuses the connection', async () => {
        smtp.maxConnections = 0;
        expect(await trySendMail(message)).toEqual({ sent: false, refused: [] });
        smtp.maxConnections = Number.POSITIVE_INFINITY;
    });

    test('names nobody when the server cannot be reached', async () => {
        process.env['SMTP_PORT'] = '1';
        expect(await trySendMail(message)).toEqual({ sent: false, refused: [] });
        expect(await sendMail(message)).toBe(false);
    });

    test('leaves the subject out of the server log, refused by some or by all', async () => {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            smtp.refuse = new Map([['bbo@test.eigen.is', UNKNOWN]]);
            await trySendMail(message);
            smtp.refuse = new Map(everyone.map((address) => [address, UNKNOWN]));
            await trySendMail(message);
            expect(errors).toHaveBeenCalledTimes(2);
            expect(Bun.inspect(errors.mock.calls)).not.toContain(message.subject);
        } finally {
            errors.mockRestore();
        }
    });
});
