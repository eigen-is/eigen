import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { TCPSocketListener } from 'bun';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerConfig } from '../../lib/config/server-config';
import * as recipientLookup from '../../lib/mail/recipient-lookup';
import { mailLookupSocket } from '../../routes/mail-lookup';
import { restoreEnvAfterEach } from '../env-test-helpers';
import type { TestContext } from '../setup';
import { createTeam, getTestContext } from '../setup';

const netstring = (payload: string) => `${Buffer.byteLength(payload)}:${payload},`;

function parseNetstrings(bytes: Buffer): string[] {
    const replies: string[] = [];
    let at = 0;
    for (;;) {
        const colon = bytes.indexOf(':', at);
        if (colon < 0) return replies;
        const length = Number(bytes.subarray(at, colon).toString());
        if (bytes.length < colon + 2 + length) return replies;
        replies.push(bytes.subarray(colon + 1, colon + 1 + length).toString());
        at = colon + 2 + length;
    }
}

// The lookup socket as Postfix's socketmap client meets it: netstrings in, one netstring out per request, in order.
describe('the mail lookup socket', () => {
    let ctx: TestContext;
    let server: TCPSocketListener<unknown>;
    let afterServerRead = () => {};
    // How often each read set the socket's idle timeout.
    let timeoutsPerRead: number[] = [];

    // Writes each part only once the server has read the one before, so each arrives as a read of its own, and reads
    // until `count` replies came or the server closed the connection.
    async function exchange(parts: string[], count: number): Promise<{ replies: string[]; closed: boolean }> {
        const done = Promise.withResolvers<void>();
        let received = Buffer.alloc(0);
        let closed = false;
        const client = await Bun.connect({
            hostname: '127.0.0.1',
            port: server.port,
            socket: {
                data(_socket, bytes) {
                    received = Buffer.concat([received, bytes]);
                    if (parseNetstrings(received).length >= count) done.resolve();
                },
                close() {
                    closed = true;
                    done.resolve();
                },
            },
        });
        for (const [index, part] of parts.entries()) {
            const read = Promise.withResolvers<void>();
            afterServerRead = read.resolve;
            client.write(part);
            if (index < parts.length - 1) await read.promise;
        }
        await done.promise;
        client.end();
        return { replies: parseNetstrings(received), closed };
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        server = Bun.listen({
            hostname: '127.0.0.1',
            port: 0,
            socket: {
                ...mailLookupSocket,
                data(socket, bytes) {
                    const timeout = spyOn(socket, 'timeout');
                    mailLookupSocket.data?.(socket, bytes);
                    timeoutsPerRead.push(timeout.mock.calls.length);
                    timeout.mockRestore();
                    afterServerRead();
                },
            },
        });
    });

    afterAll(() => server.stop(true));

    test('answers one request with one netstring', async () => {
        const { replies } = await exchange([netstring(`mailbox ${ctx.bob.user.email}`)], 1);
        expect(replies).toEqual([`OK ${ctx.bob.user.email}`]);
    });

    test('answers two requests in one write in their order', async () => {
        const both = netstring(`mailbox ${ctx.bob.user.email}`) + netstring('mailbox nobody@other.org');
        expect((await exchange([both], 2)).replies).toEqual([`OK ${ctx.bob.user.email}`, 'NOTFOUND ']);
    });

    test('answers a request split over three writes once', async () => {
        const request = netstring(`mailbox ${ctx.bob.user.email}`);
        const { replies } = await exchange([request.slice(0, 2), request.slice(2, 9), request.slice(9)], 1);
        expect(replies).toEqual([`OK ${ctx.bob.user.email}`]);
    });

    test("answers an alias of a team mailbox with the team's main address", async () => {
        const teamId = await createTeam(ctx, getServerConfig()?.orgId ?? '', `Socket Desk ${crypto.randomUUID()}`);
        const main = `desk-${crypto.randomUUID()}@test.eigen.is`;
        const extra = `press-${crypto.randomUUID()}@test.eigen.is`;
        getAuthDrizzleDb()
            .insert(mailAddress)
            .values([
                { address: main, teamId, mailbox: true },
                { address: extra, teamId, alias: true },
            ])
            .run();
        expect((await exchange([netstring(`alias ${extra}`)], 1)).replies).toEqual([`OK ${main}`]);
    });

    // Bun counts a socket's timeout from when it was set, not from its last read, so a busy connection would end too.
    test('counts its idle time again from each read', async () => {
        timeoutsPerRead = [];
        const request = netstring(`mailbox ${ctx.bob.user.email}`);
        await exchange([request, request, request], 3);
        expect(timeoutsPerRead).toEqual([1, 1, 1]);
    });

    // Far past Postfix's own limit, so the reply outgrows what the socket takes in one write and waits for a drain.
    test('hands over an expansion larger than one write whole', async () => {
        const members = Array.from({ length: 100_000 }, (_, i) => `member-${i}@test.eigen.is`);
        const lookup = spyOn(recipientLookup, 'lookupRecipient').mockResolvedValue(`OK ${members.join(',')}`);
        try {
            const { replies } = await exchange([netstring('alias sales@test.eigen.is')], 1);
            expect(replies).toEqual([`OK ${members.join(',')}`]);
        } finally {
            lookup.mockRestore();
        }
    });

    for (const [name, request] of [
        ['a length that is not a number', 'abc:mailbox x,'],
        ['a length longer than Postfix ever sends', '20000:'],
        ['a request without its closing comma', `${netstring('mailbox x').slice(0, -1)};`],
    ]) {
        test(`closes the connection without an answer on ${name}, and logs it`, async () => {
            const warn = spyOn(console, 'warn').mockImplementation(() => {});
            try {
                expect(await exchange([request], 1)).toEqual({ replies: [], closed: true });
                expect(warn).toHaveBeenCalledTimes(1);
            } finally {
                warn.mockRestore();
            }
        });
    }

    test('answers TEMP when a lookup fails, never that the address is unknown', async () => {
        const lookup = spyOn(recipientLookup, 'lookupRecipient').mockRejectedValue(new Error('database is locked'));
        const error = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const { replies } = await exchange([netstring(`alias ${ctx.bob.user.email}`)], 1);
            expect(replies).toHaveLength(1);
            expect(replies[0]).toStartWith('TEMP ');
            expect(error).toHaveBeenCalledTimes(1);
        } finally {
            lookup.mockRestore();
            error.mockRestore();
        }
    });

    describe('a peer outside the trusted networks', () => {
        restoreEnvAfterEach(['TRUSTED_NETWORKS']);

        test('is closed without an answer, and logged', async () => {
            process.env['TRUSTED_NETWORKS'] = '10.0.0.0/8';
            const warn = spyOn(console, 'warn').mockImplementation(() => {});
            try {
                const result = await exchange([netstring(`mailbox ${ctx.bob.user.email}`)], 1);
                expect(result).toEqual({ replies: [], closed: true });
                expect(warn).toHaveBeenCalledTimes(1);
                expect(String(warn.mock.calls[0]?.[0])).toContain('127.0.0.1');
            } finally {
                warn.mockRestore();
            }
        });
    });
});
