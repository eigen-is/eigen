import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { TCPSocketListener } from 'bun';
import { sendMail, sendMailOrThrow, trySendMail } from '../../lib/mailer/mailer';
import { restoreEnvAfterEach } from '../env-test-helpers';

// A mail server that takes every recipient but the ones it is told to refuse, with a 550 as Postfix answers for a name
// it doesn't know, or a 451 for one it can't look up just now.
const UNKNOWN = '550 5.1.1 User unknown';
const TRY_LATER = '451 4.3.0 Temporary lookup failure';
let refuse = new Map<string, string>();
let server: TCPSocketListener<{ inData: boolean }>;

beforeAll(() => {
    server = Bun.listen<{ inData: boolean }>({
        hostname: '127.0.0.1',
        port: 0,
        socket: {
            open(socket) {
                socket.data = { inData: false };
                socket.write('220 test ESMTP\r\n');
            },
            data(socket, bytes) {
                for (const line of bytes.toString().split('\r\n').filter(Boolean)) {
                    if (socket.data.inData) {
                        if (line === '.') {
                            socket.data.inData = false;
                            socket.write('250 2.0.0 Queued\r\n');
                        }
                        continue;
                    }
                    const rcpt = /^RCPT TO:<([^>]*)>/i.exec(line);
                    if (rcpt) {
                        socket.write(`${refuse.get(rcpt[1]) ?? '250 2.1.5 Ok'}\r\n`);
                    } else if (/^DATA/i.test(line)) {
                        socket.data.inData = true;
                        socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
                    } else if (/^QUIT/i.test(line)) {
                        socket.write('221 2.0.0 Bye\r\n');
                        socket.end();
                    } else {
                        socket.write('250 Ok\r\n');
                    }
                }
            },
        },
    });
});

afterAll(() => server.stop(true));

describe('a send some recipients are refused for', () => {
    restoreEnvAfterEach(['MAIL_ENABLED', 'SMTP_HOST', 'SMTP_PORT']);

    beforeEach(() => {
        process.env['MAIL_ENABLED'] = '1';
        process.env['SMTP_HOST'] = '127.0.0.1';
        process.env['SMTP_PORT'] = String(server.port);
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
        refuse = new Map([['zoe@xn--mnchen-3ya.de', UNKNOWN]]);
        const zoe = { name: 'Zoe', address: 'zoe@münchen.de' };
        const to = sent ? [...message.to, zoe] : [zoe];
        expect(await trySendMail({ ...message, to, cc: [] })).toEqual({ sent, refused: ['zoe@münchen.de'] });
    });

    test('names the refused recipients and still sends to the rest', async () => {
        refuse = new Map([['bbo@test.eigen.is', UNKNOWN]]);
        expect(await trySendMail(message)).toEqual({ sent: true, refused: ['bbo@test.eigen.is'] });
        expect(await sendMail(message)).toBe(true);
        expect(await sendMailOrThrow(message)).toEqual(['bbo@test.eigen.is']);
    });

    test('names a recipient refused only for now when the rest take the message', async () => {
        refuse = new Map([['bbo@test.eigen.is', TRY_LATER]]);
        expect(await trySendMail(message)).toEqual({ sent: true, refused: ['bbo@test.eigen.is'] });
    });

    test('names nobody when the server takes every recipient', async () => {
        refuse = new Map();
        expect(await trySendMail(message)).toEqual({ sent: true, refused: [] });
    });

    test('is not sent at all when the server refuses every recipient, and names them all', async () => {
        refuse = new Map(everyone.map((address) => [address, UNKNOWN]));
        expect(await trySendMail(message)).toEqual({ sent: false, refused: everyone });
        expect(await sendMail(message)).toBe(false);
    });

    test('names nobody when the server refuses every recipient only for now', async () => {
        refuse = new Map(everyone.map((address) => [address, TRY_LATER]));
        expect(await trySendMail(message)).toEqual({ sent: false, refused: [] });
    });

    test('names nobody when one of the refusals is only for now', async () => {
        refuse = new Map(everyone.map((address) => [address, UNKNOWN]));
        refuse.set('carol@test.eigen.is', TRY_LATER);
        expect(await trySendMail(message)).toEqual({ sent: false, refused: [] });
    });

    test('names nobody when the server cannot be reached', async () => {
        process.env['SMTP_PORT'] = '1';
        expect(await trySendMail(message)).toEqual({ sent: false, refused: [] });
        expect(await sendMail(message)).toBe(false);
    });
});
