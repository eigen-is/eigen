// The reader shows a message without what it would fetch from elsewhere until Load images is clicked. The
// shadow root is closed, so the test borrows `attachShadow` to read the body MessageView hands ShadowContent. The
// header's details name each field in sentence case. A sender who is no member is named by the user's card for the
// address, else by the From line.
import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import type { Contact } from '@workspace/lib/types/contact';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// The header's sender reads the session, the lookup and the user's cards.
const session: { user: { id: string } | null } = { user: null };
const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
let cards: Contact[] = [];
const realContacts = { ...(await import('@workspace/lib/contacts')) };
mock.module('@workspace/lib/contacts', () => ({
    ...realContacts,
    useContacts: () => ({ data: cards, isLoading: false }),
}));

const { act, createElement, useState } = await import('react');
const { MessageView } = await import('../../../components/mail/message-view');

const HOST = 'tracker.example';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const HOSTILE = [
    `<img src="https://${HOST}/pixel.gif" width="1" height="1">`,
    `<img srcset="https://${HOST}/2x.png 2x">`,
    `<video poster="https://${HOST}/poster.jpg"></video>`,
    `<table><tbody><tr><td background="https://${HOST}/td.png">cell</td></tr></tbody></table>`,
    `<div style="background:url(https://${HOST}/css.png)">styled</div>`,
    `<style>.hero{background:url(https://${HOST}/hero.png)}.wide{width:600px}</style>`,
    `<p>Logo: <img src="${PNG}" alt="logo"></p>`,
].join('');

let unmount = async () => {};
let shadowRoot: ShadowRoot | null = null;
const attach = HTMLElement.prototype.attachShadow;
HTMLElement.prototype.attachShadow = function attachShadowSpy(init: ShadowRootInit) {
    shadowRoot = attach.call(this, init);
    return shadowRoot;
};

afterEach(async () => {
    await unmount();
    shadowRoot = null;
    session.user = null;
    cards = [];
    mock.restore();
});

const shownBody = () => shadowRoot?.querySelector('.shadow-content-container')?.innerHTML ?? '';
const loadButton = () =>
    [...document.querySelectorAll('button')].find((button) => button.textContent === 'Load images');

// The reader's own wiring: blocked until the click, then the message as it came.
function Reader({ html }: { html: string }) {
    const [loaded, setLoaded] = useState(false);
    return createElement(MessageView, {
        subject: 'Newsletter',
        html,
        remoteImagesLoaded: loaded,
        onLoadRemoteImages: () => setLoaded(true),
    });
}

test('a remote reference in any place the reader renders is held back, behind one muted line', async () => {
    ({ unmount } = await renderInDocument(createElement(Reader, { html: HOSTILE })));

    expect(shownBody()).not.toContain(HOST);
    expect(shownBody()).toContain('cell');
    expect(shownBody()).toContain('.wide{width:600px}');
    // The image the message carries inline is not remote.
    expect(shownBody()).toContain(`src="${PNG}"`);
    expect(document.body.textContent).toContain('Remote images are hidden.');
    expect(loadButton()).toBeDefined();
});

test('Load images shows the message as it came, and the line goes', async () => {
    ({ unmount } = await renderInDocument(createElement(Reader, { html: HOSTILE })));

    await act(async () => loadButton()?.click());

    expect(shownBody()).toContain(`src="https://${HOST}/pixel.gif"`);
    expect(shownBody()).toContain(`url(https://${HOST}/hero.png)`);
    expect(document.body.textContent).not.toContain('Remote images are hidden.');
});

test('a message with only inline images shows no line', async () => {
    const html = `<p>Logo: <img src="${PNG}" alt="logo"></p>`;
    ({ unmount } = await renderInDocument(createElement(Reader, { html })));

    expect(shownBody()).toContain(`src="${PNG}"`);
    expect(loadButton()).toBeUndefined();
});

test('without a Load images callback the body is still held back, and the line offers no button', async () => {
    ({ unmount } = await renderInDocument(createElement(MessageView, { subject: 'Preview', html: HOSTILE })));

    expect(shownBody()).not.toContain(HOST);
    expect(document.body.textContent).toContain('Remote images are hidden.');
    expect(loadButton()).toBeUndefined();
});

test('a body the .eml preview served, stripped on the server, shows no line', async () => {
    const html = `<p>Logo: <img src="${PNG}" alt="logo"></p><a href="https://example.com/page" target="_blank" rel="noopener noreferrer">read more</a>`;
    ({ unmount } = await renderInDocument(createElement(MessageView, { subject: 'Preview', html })));

    expect(shownBody()).toContain('read more');
    expect(document.body.textContent).not.toContain('Remote images are hidden.');
});

const UNFORMATTED = 'This message is shown without its formatting.';

test('a message whose HTML was left out says so, with a button to its original only where the host has one', async () => {
    const onDownloadOriginal = mock(() => {});
    const message = { subject: 'Report', text: 'Hello', htmlOmitted: true };
    ({ unmount } = await renderInDocument(createElement(MessageView, { ...message, onDownloadOriginal })));
    expect(document.body.textContent).toContain(UNFORMATTED);
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Download original');
    await act(async () => button?.click());
    expect(onDownloadOriginal).toHaveBeenCalledTimes(1);
    await unmount();

    ({ unmount } = await renderInDocument(createElement(MessageView, message)));
    expect(document.body.textContent).toContain(UNFORMATTED);
    expect(document.body.textContent).not.toContain('Download original');
});

test('a message of text alone shows its own lines, with its addresses as links', async () => {
    const text = 'Agenda:\n\n- www.example.com\n- ann@example.com';
    ({ unmount } = await renderInDocument(createElement(MessageView, { subject: 'Text', text })));

    const body = shadowRoot?.querySelector('.shadow-content-container');
    expect(body?.textContent).toBe(text);
    expect([...(body?.querySelectorAll('a') ?? [])].map((link) => link.getAttribute('href'))).toEqual([
        'http://www.example.com',
        'mailto:ann@example.com',
    ]);
    expect(document.body.textContent).not.toContain(UNFORMATTED);
});

test('a very long text is shown up to a limit, so the page still opens', async () => {
    const text = 'word '.repeat(500_000);
    ({ unmount } = await renderInDocument(createElement(MessageView, { subject: 'Text', text })));

    const shown = shadowRoot?.querySelector('.shadow-content-container')?.textContent ?? '';
    expect(shown.length).toBeGreaterThan(1_000_000);
    expect(shown.length).toBeLessThan(text.length);
    expect(text.startsWith(shown)).toBe(true);
});

const address = (name: string, email: string) => ({ value: [{ name, address: email }], text: `${name} <${email}>` });

test('the header details name each field in sentence case', async () => {
    ({ unmount } = await renderInDocument(
        createElement(MessageView, {
            subject: 'Newsletter',
            from: address('Ada', 'ada@example.com'),
            replyTo: address('Desk', 'desk@example.com'),
            to: address('Grace', 'grace@example.com'),
            cc: address('Alan', 'alan@example.com'),
            bcc: address('Edsger', 'edsger@example.com'),
            date: new Date('2026-01-05T14:30:00Z'),
            text: 'Hello',
        }),
    ));
    const trigger = [...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('To: '));
    if (!trigger) throw new Error('the header has no To: line');
    await act(async () => trigger.click());
    const labels = [...document.querySelectorAll('[data-slot="popover-content"] .grid > span:first-child')].map(
        (label) => label.textContent,
    );
    expect(labels).toEqual(['From:', 'Reply-to:', 'To:', 'Cc:', 'Bcc:', 'Date:', 'Subject:']);
});

test('a sent message keeps its Bcc out of the To line, and shows it in the details', async () => {
    ({ unmount } = await renderInDocument(
        createElement(MessageView, {
            subject: 'Sent',
            to: address('Grace', 'grace@example.com'),
            bcc: address('Edsger', 'edsger@example.com'),
            isSent: true,
            text: 'Hello',
        }),
    ));
    const trigger = [...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('To: '));
    if (!trigger) throw new Error('the header has no To: line');
    expect(trigger.textContent).toBe('To: Grace');
    await act(async () => trigger.click());
    expect(document.querySelector('[data-slot="popover-content"]')?.textContent).toContain('Edsger');
});

test('a message sent only to Bcc names them as Bcc, and its details stay reachable', async () => {
    ({ unmount } = await renderInDocument(
        createElement(MessageView, {
            subject: 'Sent',
            bcc: address('Edsger', 'edsger@example.com'),
            date: new Date('2026-01-05T14:30:00Z'),
            isSent: true,
            text: 'Hello',
        }),
    ));
    const trigger = [...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Bcc: '));
    if (!trigger) throw new Error('the header has no Bcc: line');
    expect(trigger.textContent).toBe('Bcc: Edsger');
    expect(document.body.textContent).not.toContain('Unknown');
});

test("a sender who is no member is named by the user's card for the address, else by the From line", async () => {
    session.user = { id: 'viewer'.padEnd(32, '0') };
    cards = [{ id: 'c1', firstName: 'Jan', lastName: 'Card', email: ['jan@other.org'], phone: [], etag: 'e1' }];
    spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (_input: URL | RequestInfo, init?: RequestInit) => {
                const { ids }: { ids: string[] } = JSON.parse(String(init?.body ?? '{"ids":[]}'));
                return Response.json(
                    Object.fromEntries(ids.map((id) => [id, { kind: 'email', email: id, memberDomain: false }])),
                );
            },
            { preconnect: fetch.preconnect },
        ),
    );
    const senderLine = async (from: ReturnType<typeof address>) => {
        ({ unmount } = await renderInDocument(createElement(MessageView, { subject: 'Hi', from, text: 'Hello' })));
        await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
        const name = document.querySelector('.font-medium.truncate')?.textContent;
        await unmount();
        return name;
    };

    expect(await senderLine(address('Jan from the header', 'Jan@Other.org'))).toBe('Jan Card');
    expect(await senderLine(address('Piet from the header', 'piet@other.org'))).toBe('Piet from the header');
});
