// The quick look of a saved message links its addresses to the composer of an account the viewer has: for an .eml
// attached to a message, the account that message is in, such as a team's, and for one in Drive the viewer's own
// mailbox. Without one, the address is text.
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
    text: 'Hello',
    attachments: [],
    remainingAttachments: 0,
};

beforeEach(() => {
    spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (input: URL | RequestInfo) => {
                const url = String(input);
                if (url.endsWith('/p/config')) return Response.json({ mailEnabled: true, mailDomain: 'example.org' });
                if (url.includes('/eml')) return Response.json(MESSAGE);
                return Response.json(url.endsWith('/users/lookup') ? {} : []);
            },
            { preconnect: fetch.preconnect },
        ),
    );
});

const { act, createElement } = await import('react');
const { EmlPreviewContent, MailEmlPreviewContent } = await import('../../../components/drive/eml-preview-content');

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
    const opens = () => {
        const href = [...(details()?.querySelectorAll('a') ?? [])].at(-1)?.getAttribute('href');
        return href ? new URL(href, 'http://localhost').pathname : null;
    };
    // The config that says whether the viewer has a mailbox may land after the message.
    await waitUntil(() => opens() === composer, `the address to open ${composer}`);
});
