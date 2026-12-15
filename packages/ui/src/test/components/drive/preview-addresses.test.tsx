// The quick look of a saved message or a contact card links its addresses to the composer of an account the viewer has:
// for a file attached to a message, the account that message is in, such as a team's, and for one in Drive the
// viewer's own mailbox. Without one, the address is text. A message whose HTML was left out says so there too.
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const ME = 'a1b2'.repeat(8);
const SALES = `team_${'5a1e'.repeat(8)}`;
const session = { user: { id: ME, email: 'jan@example.org' }, isLoading: false };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const MESSAGE = {
    subject: 'A quote',
    from: { value: [{ name: 'Ada', address: 'ada@example.com' }], text: '' },
    to: { value: [{ name: 'Grace', address: 'grace@example.com' }], text: '' },
    cc: null,
    date: null,
    html: null,
    htmlOmitted: true,
    text: 'Hello',
    attachments: [],
    remainingAttachments: 0,
};

const CARDS = {
    cards: [
        {
            contact: {
                id: 'c1',
                etag: 'e1',
                firstName: 'Grace',
                lastName: 'Hopper',
                email: ['grace@example.com'],
                phone: [],
            },
            categories: [],
        },
    ],
    dropped: 0,
    total: 1,
};

beforeEach(() => {
    spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (input: URL | RequestInfo) => {
                const url = String(input);
                if (url.endsWith('/p/config')) return Response.json({ mailEnabled: true, mailDomain: 'example.org' });
                if (url.includes('/eml')) return Response.json(MESSAGE);
                if (url.includes('/vcard')) return Response.json(CARDS);
                return Response.json(url.endsWith('/users/lookup') ? {} : []);
            },
            { preconnect: fetch.preconnect },
        ),
    );
});

const { act, createElement } = await import('react');
const { EmlPreviewContent, MailEmlPreviewContent } = await import('../../../components/drive/eml-preview-content');
const { MailVCardPreviewContent, VCardPreviewContent } = await import(
    '../../../components/drive/vcard-preview-content'
);

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    mock.restore();
});

const ofTeam = createElement(MailEmlPreviewContent, { part: { ownerId: SALES, messageId: 'm1', index: 0 }, size: 1 });
const inDrive = createElement(EmlPreviewContent, {
    path: drivePath({ name: 'A quote.eml', mimeType: 'message/rfc822', size: 1 }),
});
const toLine = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'To: Grace');
const details = () => document.querySelector('[data-slot="popover-content"]');

test.each([
    ["a team's message, with a mailbox of one's own", ofTeam, 'jan@example.org', `/${SALES}/inbox`],
    ["a team's message, with only the team's mailbox", ofTeam, 'jan@elsewhere.example', `/${SALES}/inbox`],
    ["Drive, with a mailbox of one's own", inDrive, 'jan@example.org', `/${ME}/inbox`],
    ['Drive, without a mailbox', inDrive, 'jan@elsewhere.example', null],
])('an address in an .eml from %s', async (_where, preview, email, composer) => {
    session.user.email = email;
    ({ unmount } = await renderInDocument(preview));
    await waitUntil(() => toLine() !== undefined, 'the message');
    await act(async () => toLine()?.click());
    expect(details()?.textContent).toContain('Grace <grace@example.com>');
    expect(document.body.textContent).toContain('This message is shown without its formatting.');
    expect(document.body.textContent).not.toContain('Download original');
    const opens = () => {
        const href = [...(details()?.querySelectorAll('a') ?? [])].at(-1)?.getAttribute('href');
        return href ? new URL(href, 'http://localhost').pathname : null;
    };
    // The config that says whether the viewer has a mailbox may land after the message.
    await waitUntil(() => opens() === composer, `the address to open ${composer}`);
});

test.each([
    [
        "a team's message",
        createElement(MailVCardPreviewContent, { part: { ownerId: SALES, messageId: 'm1', index: 0 }, size: 1 }),
        `/${SALES}/inbox`,
    ],
    [
        'Drive',
        createElement(VCardPreviewContent, { path: drivePath({ name: 'Grace.vcf', mimeType: 'text/vcard', size: 1 }) }),
        `/${ME}/inbox`,
    ],
])('an address in a .vcf from %s', async (_where, preview, composer) => {
    session.user.email = 'jan@example.org';
    ({ unmount } = await renderInDocument(preview));
    const opens = () => {
        const href = document.querySelector('a')?.getAttribute('href');
        return href ? new URL(href, 'http://localhost').pathname : null;
    };
    await waitUntil(() => opens() !== null, 'the address');
    expect(opens()).toBe(composer);
});
