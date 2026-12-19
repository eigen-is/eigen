// What the mail tests share when they reach past the API: the Maildir paths of a user's mail, messages and folders
// written the way Dovecot or another delivery agent leaves them, the message routes that take a list of ids, waits
// that change a folder until an open tab hears it, and the outbound mail a test catches instead of sending, such as a
// share's or an invitation's. Tests call them against the suite's own server.

import { afterAll, beforeAll, spyOn } from 'bun:test';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EmailSummary, MailboxPage } from '@workspace/lib/types/mail';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { homeDirUnder } from '../lib/config/paths';
import { mailTransformRunner } from '../lib/document/transform/runner';
import { sanitizeForReader } from '../lib/mail/mail-sanitize';
import { getMailIDfromFileName, maildirFolder } from '../lib/mail/mailutils';
import type { OutboundMail } from '../lib/mailer/mailer';
import * as mailer from '../lib/mailer/mailer';
import type { SSECollector } from './setup';
import { assertJson, authedRequest } from './setup';
import { TEST_DATA_DIR } from './test-env';
import { findOrFail } from './wait-test-helpers';

// One spelling of the mail layout for every mail test that reaches past the API and touches the files.
export const mailRootOf = (ownerId: string) => join(homeDirUnder(TEST_DATA_DIR, ownerId), 'eigen.mail');
export const maildirOf = (ownerId: string) => join(mailRootOf(ownerId), 'Maildir');
export const boxDir = (ownerId: string, mailbox: string) => maildirFolder(maildirOf(ownerId), mailbox);

// For a file that reads many HTML messages back and isn't about the child: the same cleaning, without a process each.
export function cleanMailInProcess(): void {
    let run: { mockRestore: () => void } | undefined;
    beforeAll(() => {
        run = spyOn(mailTransformRunner, 'run').mockImplementation(async (request) => {
            if (request.kind !== 'mail-body') throw new Error(`the mail runner got a ${request.kind} job`);
            return { ok: true, result: { html: sanitizeForReader(request.html) }, warnings: [] };
        });
    });
    afterAll(() => run?.mockRestore());
}

// The name of a message's file in its folder's cur/, which carries its flags. Only the server's own rows know it.
export function fileNameOf(userId: string, mailbox: string, id: string): string {
    const names = readdirSync(join(boxDir(userId, mailbox), 'cur'));
    return findOrFail(names, (name) => getMailIDfromFileName(name) === id, `no file for ${id} in ${mailbox}`);
}

// The message routes that take a list of ids, for a test that changes one message or a few. Each answers the ids it
// changed.
export function moveMessages(token: string, ownerId: string, ids: string[], mailbox: string) {
    return sendMessageIds(token, `/mail/${ownerId}/message/move`, 'PUT', { ids, mailbox });
}

export function deleteMessages(token: string, ownerId: string, ids: string[]) {
    return sendMessageIds(token, `/mail/${ownerId}/message/delete`, 'POST', { ids });
}

export function setMessageFlags(
    token: string,
    ownerId: string,
    ids: string[],
    flags: { read?: boolean; flagged?: boolean },
) {
    return sendMessageIds(token, `/mail/${ownerId}/message/flags`, 'PUT', { ids, ...flags });
}

function sendMessageIds(token: string, path: string, method: string, body: object): Promise<Response> {
    return authedRequest(token, path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

// The rows of a mailbox list page as the route answers it.
export async function mailboxRows(res: Response): Promise<EmailSummary[]> {
    return (await assertJson<MailboxPage>(res)).emails;
}

// Fabricates a Maildir++ folder the way Dovecot does: a dot-prefixed directory with cur/new/tmp and
// the `maildirfolder` marker. Eigen itself makes no folder but the standard six.
export function seedMaildirFolder(userId: string, mailbox: string): void {
    const folder = boxDir(userId, mailbox);
    for (const sub of ['cur', 'new', 'tmp']) mkdirSync(join(folder, sub), { recursive: true });
    writeFileSync(join(folder, 'maildirfolder'), '');
}

export function makeEml(
    subject: string,
    opts: { from?: string; to?: string; body?: string; date?: Date } = {},
): string {
    return [
        `From: ${opts.from ?? 'sender@example.com'}`,
        `To: ${opts.to ?? 'recipient@test.eigen.is'}`,
        `Subject: ${subject}`,
        `Date: ${(opts.date ?? new Date()).toUTCString()}`,
        `Message-ID: <${Date.now()}.${Math.random()}@test>`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        opts.body ?? `Body of ${subject}`,
    ].join('\r\n');
}

// A file straight into a mailbox, the way another MDA or a bulk drop leaves one: a `new/` entry carries no
// flag suffix at all, a `cur/` entry carries `:2,<flags>`. Returns the path it wrote.
export function seedMaildirFile(
    userId: string,
    mailbox: string,
    uniqueId: string,
    eml: string,
    opts: { dir?: 'cur' | 'new'; flags?: string } = {},
): string {
    const dir = opts.dir ?? 'cur';
    const size = Buffer.byteLength(eml, 'utf-8');
    const name = dir === 'new' ? `${uniqueId},S=${size}` : `${uniqueId},S=${size}:2,${opts.flags ?? 'S'}`;
    const filePath = join(boxDir(userId, mailbox), dir, name);
    writeFileSync(filePath, eml);
    return filePath;
}

// How often changeUntilHeard makes its change again while it waits. The test's own timeout bounds the wait.
const RETRY_INTERVAL_MS = 500;

// Makes a change on disk until the open tab hears `heard`, making it again when the watcher's event comes late or never,
// as on macOS under load. `heard` gets what the change returned, since next() also matches an event the tab heard before.
export async function changeUntilHeard<T>(
    tab: SSECollector,
    change: () => T,
    heard: (event: SSEvent, made: T) => boolean,
): Promise<void> {
    let done: Promise<boolean>;
    do {
        const made = change();
        done = tab.next((event) => heard(event, made)).then(() => true);
    } while (!(await Promise.race([done, Bun.sleep(RETRY_INTERVAL_MS).then(() => false)])));
}

// Files a message until the open tab hears `heard`, filing another each round. `heard` gets the filed id.
export function fileUntilHeard(
    tab: SSECollector,
    userId: string,
    mailbox: string,
    heard: (event: SSEvent, filedId: string) => boolean,
    file: { dir?: 'cur' | 'new'; flags?: string } = { dir: 'new' },
): Promise<void> {
    return changeUntilHeard(
        tab,
        () => {
            const id = `${Date.now()}.filed`;
            seedMaildirFile(userId, mailbox, id, makeEml(`Filed into ${mailbox}`), file);
            return id;
        },
        heard,
    );
}

// Files unread mail into new/ until the tab hears one indexed. The sync that indexes the newest moves every older one to
// cur/ too, so none is left for a later sync to move.
export function fileUntilIndexed(tab: SSECollector, userId: string, mailbox: string): Promise<void> {
    return fileUntilHeard(
        tab,
        userId,
        mailbox,
        (event, filedId) => event.type === SSEventType.MAIL_RECEIVED && event.email.id === filedId,
    );
}

// Catches every mail the server sends until the test calls spy.mockRestore(); to(address) lists the sends to it.
export function catchMail() {
    const spy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
    spy.mockClear();
    return {
        spy,
        to: (address: string) => spy.mock.calls.filter(([mail]) => mail.to.some((t) => t.address === address)),
    };
}

// Runs `run` with every mail caught instead of sent; `sent` reads what was caught so far.
export async function mailing<T>(run: (sent: () => OutboundMail[]) => Promise<T>): Promise<T> {
    const mail = spyOn(mailer, 'sendMail').mockResolvedValue(true);
    mail.mockClear();
    try {
        return await run(() => mail.mock.calls.map(([sent]) => sent));
    } finally {
        mail.mockRestore();
    }
}

export const mailsTo = (sent: () => OutboundMail[], address: string): OutboundMail[] =>
    sent().filter((mail) => mail.to.some((to) => to.address === address));
