// A message's own actions, such as Edit and Delete, sit in a bar at its top right. A mouse user sees the bar on hover
// only, and until then a click there lands on the message below it. Tab reaches the bar's buttons and shows them.
// Edit opens the message in place, in the same box it was typed in (the numbers are the rows of the box's parity
// list): it opens on the stored text byte for byte, a mention token as a pill and an address as text, Enter saves a
// change, and Esc, or leaving it unchanged, cancels.
// Each author shows by reference, as the lookup answers for them, and only the viewer's own messages offer Edit and
// Delete: an old message under the viewer's address is not theirs to change.
// The newest message stays in view as the list changes size, such as beside a column that opens. A message the page asks
// for, such as the one a file came with, scrolls to the middle and flashes. Messages that failed to load say why, above
// the chat's own answers when there are some.
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { ChatMessage } from '@workspace/lib/types/chat';
import type { Contact } from '@workspace/lib/types/contact';
import type { Person } from '@workspace/lib/types/public';
import { formatMention } from '@workspace/lib/validation';
import type { ComponentProps } from 'react';
import { messageBox, pressInBox, shownText, typeInBox } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { expectKeyboardReveal } from '../../hover-reveal';
import { renderInDocument } from '../../render-in-document';

const resizeCallbacks: (() => void)[] = [];
installHappyDom({ onResizeObserver: (callback) => resizeCallbacks.push(callback) });

const ME = testRef('me000000000000000000000000000000');
const ANNA = testRef('anna0000000000000000000000000000');
const LEAVER = testRef('leaver00000000000000000000000000');
const OLD_ME = testRef('me@acme.com');
const ADA = testRef('ada'.padEnd(32, '0'));
const GRACE = testRef('grace'.padEnd(32, '0'));

// The list's file actions and the lookup read the session.
const session = { user: { id: ME, email: 'me@acme.com', role: 'user' }, isLoading: false };
// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

// Who the signed-in lookup says each author is.
const LOOKUP: Record<string, Person> = {
    [ME]: { kind: 'member', name: 'Me Myself', email: 'me@acme.com', avatar: `p/avatar/${ME}` },
    [ANNA]: { kind: 'member', name: 'Anna Jansen', email: 'anna@acme.com', avatar: `p/avatar/${ANNA}` },
    [LEAVER]: { kind: 'former', name: 'Piet Bakker' },
    [OLD_ME]: { kind: 'email', email: OLD_ME, memberDomain: true },
    [ADA]: { kind: 'member', name: 'Ada Lovelace', email: 'ada@example.com', avatar: `p/avatar/${ADA}` },
    [GRACE]: { kind: 'member', name: 'Grace Hopper', email: 'grace@example.com', avatar: `p/avatar/${GRACE}` },
};
// The viewer's own address book.
const CARDS: Contact[] = [
    {
        id: 'c1',
        etag: 'e1',
        firstName: 'Ada',
        lastName: 'At Work',
        email: ['Ada@example.com'],
        phone: [],
        company: 'Engines Ltd',
    },
];
beforeEach(() => {
    spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (input: URL | RequestInfo, init?: RequestInit) => {
                const url = String(input instanceof Request ? input.url : input);
                if (url.endsWith('/contacts')) return Response.json(CARDS);
                if (!url.endsWith('/users/lookup')) return Response.json([]);
                const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
                return Response.json(Object.fromEntries(ids.map((id) => [id, LOOKUP[id]])));
            },
            { preconnect: fetch.preconnect },
        ),
    );
});
afterEach(() => mock.restore());

const { act, createElement, useState } = await import('react');
const { ChatMessageList } = await import('../../../components/chat/chat-message-list');
const { PreviewContext } = await import('../../../components/preview-provider/preview-context');

// The list's file actions read the quick-look context; nothing here opens a preview.
const NO_PREVIEW = { openPreview: () => {}, updatePreview: () => {}, closePreview: () => {}, isPreviewOpen: false };

const MINE: ChatMessage = {
    id: 'm1',
    author: ME,
    type: 'message',
    content: 'Hello',
    attachments: null,
    whisperTo: null,
    replyTo: null,
    editedAt: null,
    createdAt: new Date('2026-11-02T09:00:00Z'),
};

test("a message's Edit and Delete show on hover only for a mouse, and Tab reaches and shows them", async () => {
    await renderInDocument(
        createElement(
            PreviewContext.Provider,
            { value: NO_PREVIEW },
            createElement(ChatMessageList, {
                messages: [MINE],
                isLoading: false,
                error: null,
                viewer: ME,
                roomMembers: [],
                onEditMessage: () => {},
                onDeleteMessage: () => {},
            }),
        ),
    );
    const actions = ['Edit', 'Delete'].map((name) => document.querySelector(`button[aria-label="${name}"]`));
    expect(actions.every(Boolean)).toBe(true);
    for (const button of actions) if (button) expectKeyboardReveal(button);
});

test('messages that failed to load say why, not that there are none', async () => {
    const { container, unmount } = await renderInDocument(
        createElement(
            PreviewContext.Provider,
            { value: NO_PREVIEW },
            createElement(ChatMessageList, {
                messages: [],
                isLoading: false,
                error: new Error('Server error (500)'),
                viewer: ME,
                roomMembers: [],
            }),
        ),
    );
    expect(container.textContent).toContain('Could not load messages. Server error (500)');
    expect(container.textContent).not.toContain('No messages yet');
    await unmount();
});

test("a failed load shows together with the chat's own answers, such as the one to /help", async () => {
    const answer: ChatMessage = { ...MINE, type: 'system', content: 'Available commands' };
    const { container } = await renderInDocument(
        createElement(
            PreviewContext.Provider,
            { value: NO_PREVIEW },
            createElement(ChatMessageList, {
                messages: [answer],
                isLoading: false,
                error: new Error('Server error (500)'),
                viewer: ME,
                roomMembers: [],
            }),
        ),
    );
    expect(container.textContent).toMatch(/Could not load messages\. Server error \(500\).*Available commands/s);
});

// On touch a long press leaves the focus in the composer, so the menu opens from there. Edit focuses its own box, and
// the closing menu must not give the focus back to the composer: the box would lose it and close unchanged.
test('Edit from the menu keeps the focus in the edit box', async () => {
    function Chat() {
        const [editing, setEditing] = useState<string | null>(null);
        return createElement(
            'div',
            null,
            createElement(
                PreviewContext.Provider,
                { value: NO_PREVIEW },
                createElement(ChatMessageList, {
                    messages: [MINE],
                    isLoading: false,
                    error: null,
                    viewer: ME,
                    roomMembers: [],
                    editingMessageId: editing,
                    onEditMessage: setEditing,
                    onSaveEdit: async () => setEditing(null),
                    onCancelEdit: () => setEditing(null),
                    onDeleteMessage: () => {},
                }),
            ),
            createElement('textarea', { 'data-composer': '' }),
        );
    }
    const { unmount } = await renderInDocument(createElement(Chat));
    const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    document.querySelector<HTMLElement>('[data-composer]')?.focus();
    const text = [...document.querySelectorAll('p, span, div')].find((el) => el.textContent === 'Hello');
    await act(async () => {
        text?.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
        );
    });
    await settle();
    const edit = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (row) => row.textContent?.trim() === 'Edit',
    );
    await act(async () => edit?.click());
    await settle();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    const box = await messageBox();
    expect(document.activeElement).toBe(box.view.dom);
    await unmount();
});

// A member is their reference, with the address the lookup gives for them, which a pill matches.
const roomMembers = [
    { ref: ADA, email: 'ada@example.com', displayName: 'Ada Lovelace' },
    { ref: GRACE, email: 'grace@example.com', displayName: 'Grace Hopper' },
];
const frame = () => act(async () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));

// The list with one message open for editing, as a room holds it: a save or a cancel ends the edit.
async function mountEditing(message: ChatMessage, wrap = (list: ReturnType<typeof createElement>) => list) {
    const saved: string[] = [];
    const ended = { count: 0 };
    function Chat() {
        const [editing, setEditing] = useState<string | null>(message.id);
        return createElement(
            PreviewContext.Provider,
            { value: NO_PREVIEW },
            wrap(
                createElement(ChatMessageList, {
                    messages: [message],
                    isLoading: false,
                    error: null,
                    viewer: ME,
                    roomMembers,
                    editingMessageId: editing,
                    onEditMessage: setEditing,
                    onSaveEdit: async (_id: string, content: string) => {
                        saved.push(content);
                        setEditing(null);
                    },
                    onCancelEdit: () => {
                        ended.count += 1;
                        setEditing(null);
                    },
                }),
            ),
        );
    }
    const { unmount } = await renderInDocument(createElement(Chat));
    await frame();
    const box = await messageBox();
    const editOpen = () => document.querySelector('.ProseMirror') !== null;
    return { box, saved, ended, editOpen, cleanup: unmount };
}

const STORED = `anna@acme.com, can you check <b>this</b> &amp;\n\nthat? Thanks ${formatMention(ADA)}`;

test('an edit opens on the stored text, a token as a pill and an address as text, the caret at the end (45a)', async () => {
    const { box, cleanup } = await mountEditing({ ...MINE, content: STORED });
    expect(document.activeElement).toBe(box.view.dom);
    expect(box.state.selection.from).toBe(box.state.doc.content.size - 1);
    const shown = 'anna@acme.com, can you check <b>this</b> &amp;that? Thanks @Ada Lovelace';
    await waitUntil(() => shownText(box) === shown, 'the pill named');
    expect(box.view.dom.querySelector('b')).toBeNull();
    await cleanup();
});

test('an edit keeps the stored text byte for byte: its addresses, blank lines, <b> and &amp;', async () => {
    const { box, saved, cleanup } = await mountEditing({ ...MINE, content: STORED });
    await typeInBox(box, '!');
    await pressInBox(box, 'Enter');
    expect(saved).toEqual([`${STORED}!`]);
    await cleanup();
});

test('Enter saves the trimmed text, and Shift+Enter breaks the line (45b)', async () => {
    const { box, saved, cleanup } = await mountEditing(MINE);
    await pressInBox(box, 'Enter', { shiftKey: true });
    await typeInBox(box, 'again  ');
    await pressInBox(box, 'Enter');
    expect(saved).toEqual(['Hello\nagain']);
    await cleanup();
});

test('Enter on an edit that changed nothing, or emptied the text, cancels it (45b)', async () => {
    const unchanged = await mountEditing(MINE);
    await typeInBox(unchanged.box, ' ');
    await pressInBox(unchanged.box, 'Enter');
    expect([unchanged.saved, unchanged.ended.count, unchanged.editOpen()]).toEqual([[], 1, false]);
    await unchanged.cleanup();

    const emptied = await mountEditing(MINE);
    await act(async () => {
        emptied.box.commands.clearContent(true);
    });
    await pressInBox(emptied.box, 'Enter');
    expect([emptied.saved, emptied.ended.count]).toEqual([[], 1]);
    await emptied.cleanup();
});

test('an edit offers no commands and no person for one, as it runs none', async () => {
    const { box, cleanup } = await mountEditing({ ...MINE, content: 'Hi ' });
    await typeInBox(box, '@gra');
    expect(document.querySelectorAll('li').length).toBe(1);
    for (const text of ['/wh', '/whisper gra']) {
        await act(async () => {
            box.commands.setContent(text, { emitUpdate: true });
        });
        expect({ text, rows: document.querySelectorAll('li').length }).toEqual({ text, rows: 0 });
    }
    await cleanup();
});

test('Save and Cancel keep the focus in the box as they are pressed, and do their job (45b)', async () => {
    const { box, saved, ended, cleanup } = await mountEditing(MINE);
    for (const name of ['Save', 'Cancel']) {
        const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        document.querySelector(`button[aria-label="${name}"]`)?.dispatchEvent(press);
        expect(press.defaultPrevented).toBe(true);
    }
    await typeInBox(box, ' there');
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Save"]')?.click());
    expect([saved, ended.count]).toEqual([['Hello there'], 0]);
    await cleanup();
});

test('Esc in a reply being edited inside a card cancels the edit and keeps the card open (45c)', async () => {
    const { CardDialogFrame } = await import('../../../components/cards/card-dialog-frame');
    const onOpenChange = mock((_open: boolean) => {});
    const { box, ended, cleanup } = await mountEditing(MINE, (list) =>
        createElement(CardDialogFrame, { open: true, onOpenChange, title: 'Card', children: list }),
    );
    await pressInBox(box, 'Escape');
    expect([ended.count, onOpenChange.mock.calls.length]).toEqual([1, 0]);
    await cleanup();
});

test('leaving an edit unchanged cancels it, and leaving it changed keeps it open (45d)', async () => {
    const unchanged = await mountEditing(MINE);
    await act(async () => unchanged.box.view.dom.blur());
    expect([unchanged.ended.count, unchanged.editOpen()]).toEqual([1, false]);
    await unchanged.cleanup();

    const changed = await mountEditing(MINE);
    await typeInBox(changed.box, '!');
    await act(async () => changed.box.view.dom.blur());
    expect([changed.ended.count, changed.editOpen()]).toEqual([0, true]);
    await changed.cleanup();
});

test("an edit has the composer's @ list, and a picked person is saved as their token (45f)", async () => {
    const { box, saved, cleanup } = await mountEditing(MINE);
    await typeInBox(box, ' @gr');
    expect(document.querySelectorAll('li')).toHaveLength(1);
    await pressInBox(box, 'Tab');
    await pressInBox(box, 'Enter');
    expect(saved).toEqual([`Hello ${formatMention(GRACE)}`]);
    await cleanup();
});

test('an own emote or whisper offers no Edit, which would open nothing, but still offers Delete (45h)', async () => {
    const messages: ChatMessage[] = [
        { ...MINE, id: 'e1', type: 'emote', content: 'You wave.' },
        { ...MINE, id: 'w1', type: 'whisper', content: 'psst', whisperTo: roomMembers[0].ref },
    ];
    await renderInDocument(
        createElement(
            PreviewContext.Provider,
            { value: NO_PREVIEW },
            createElement(ChatMessageList, {
                messages,
                isLoading: false,
                error: null,
                viewer: ME,
                roomMembers: [],
                onEditMessage: () => {},
                onDeleteMessage: () => {},
            }),
        ),
    );
    expect(document.querySelectorAll('button[aria-label="Edit"]')).toHaveLength(0);
    expect(document.querySelectorAll('button[aria-label="Delete"]')).toHaveLength(2);
});

// The bar sits at the row's top right, over the edit's own Save and Cancel.
test('a message being edited shows no Edit and Delete bar, and the others still do', async () => {
    const other: ChatMessage = { ...MINE, id: 'm2', content: 'Later', createdAt: new Date('2026-11-02T10:00:00Z') };
    await renderInDocument(
        createElement(
            PreviewContext.Provider,
            { value: NO_PREVIEW },
            createElement(ChatMessageList, {
                messages: [MINE, other],
                isLoading: false,
                error: null,
                viewer: ME,
                roomMembers: [],
                editingMessageId: MINE.id,
                onEditMessage: () => {},
                onDeleteMessage: () => {},
                onSaveEdit: async () => {},
                onCancelEdit: () => {},
            }),
        ),
    );
    await frame();
    expect(document.querySelectorAll('button[aria-label="Edit"]')).toHaveLength(1);
    expect(document.querySelectorAll('button[aria-label="Delete"]')).toHaveLength(1);
    expect(document.querySelector('.ProseMirror')?.closest('.group')?.querySelector('[aria-label="Edit"]')).toBeNull();
});

test("each author shows by reference, and only the viewer's own message offers Edit and Delete", async () => {
    const written = (id: string, author: ChatMessage['author'], minutes: number): ChatMessage => ({
        ...MINE,
        id,
        author,
        content: `from ${id}`,
        createdAt: new Date(Date.UTC(2026, 10, 2, 9, minutes)),
    });
    const { container } = await renderInDocument(
        createElement(
            PreviewContext.Provider,
            { value: NO_PREVIEW },
            createElement(ChatMessageList, {
                messages: [
                    written('mine', ME, 0),
                    written('anna', ANNA, 10),
                    written('leaver', LEAVER, 20),
                    written('old-mine', OLD_ME, 30),
                ],
                isLoading: false,
                error: null,
                viewer: ME,
                roomMembers: [],
                onEditMessage: () => {},
                onDeleteMessage: () => {},
            }),
        ),
    );
    const settled = async () => {
        for (let i = 0; i < 50 && !container.textContent?.includes('Anna Jansen'); i++) {
            await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
        }
    };
    await settled();
    const rowOf = (id: string) =>
        [...container.querySelectorAll<HTMLElement>('.group')].find((row) => row.textContent?.includes(`from ${id}`));
    const shown = (id: string) => ({
        text: rowOf(id)?.querySelector('span.font-medium')?.textContent,
        edit: rowOf(id)?.querySelector('button[aria-label="Edit"]') !== null,
        remove: rowOf(id)?.querySelector('button[aria-label="Delete"]') !== null,
    });
    expect(shown('mine')).toEqual({ text: 'Me Myself', edit: true, remove: true });
    expect(shown('anna')).toEqual({ text: 'Anna Jansen', edit: false, remove: false });
    expect(shown('leaver')).toEqual({ text: 'Piet Bakker (deleted)', edit: false, remove: false });
    expect(shown('old-mine')).toEqual({ text: 'me@acme.com', edit: false, remove: false });
});

test("an inspect card shows the person's name and address, and the company on the viewer's own card", async () => {
    const { container } = await renderInDocument(
        createElement(
            PreviewContext.Provider,
            { value: NO_PREVIEW },
            createElement(ChatMessageList, {
                messages: [{ ...MINE, type: 'system', content: `inspect:${ADA}` }],
                isLoading: false,
                error: null,
                viewer: ME,
                roomMembers: [],
            }),
        ),
    );
    await waitUntil(() => container.textContent?.includes('Engines Ltd') === true, 'the company');
    expect(container.textContent).toContain('Ada Lovelace');
    expect(container.textContent).toContain('ada@example.com');
});

// happy-dom lays nothing out, so a test sets the list's box, gives each message 100 px, and tells the list that the box
// changed, as a browser does.
const ROW_HEIGHT = 100;
const LEAD = 'The card';
Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    get(this: HTMLElement) {
        const rows = [...(this.parentElement?.querySelectorAll('[data-message-id]') ?? [])];
        return (rows.indexOf(this) + (this.parentElement?.textContent?.startsWith(LEAD) ? 1 : 0)) * ROW_HEIGHT;
    },
});
async function mountInBox(first: Partial<ComponentProps<typeof ChatMessageList>> = {}) {
    resizeCallbacks.length = 0;
    const page = { set: (_props: Partial<ComponentProps<typeof ChatMessageList>>) => {} };
    function Host() {
        const [props, setProps] = useState(first);
        page.set = (next) => setProps((prev) => ({ ...prev, ...next }));
        return createElement(ChatMessageList, {
            messages: [MINE],
            isLoading: false,
            error: null,
            viewer: ME,
            roomMembers: [],
            ...props,
        });
    }
    const { container } = await renderInDocument(
        createElement(PreviewContext.Provider, { value: NO_PREVIEW }, createElement(Host)),
    );
    const list = container.querySelector<HTMLElement>('.overflow-y-auto');
    if (!list) throw new Error('no scroller');
    const box = { clientWidth: 0, clientHeight: 0, scrollHeight: 0 };
    Object.defineProperties(list, {
        clientWidth: { get: () => box.clientWidth },
        clientHeight: { get: () => box.clientHeight },
        scrollHeight: { get: () => box.scrollHeight },
    });
    const scrollTo = (top: number) =>
        act(async () => {
            list.scrollTop = top;
            list.dispatchEvent(new Event('scroll'));
        });
    const observe = () =>
        act(async () => {
            for (const callback of resizeCallbacks) callback();
        });
    Object.assign(box, WIDE);
    await observe();
    const setProps = (props: Parameters<typeof page.set>[0]) => act(async () => page.set(props));
    return { list, box, scrollTo, observe, setProps };
}
const WIDE = { clientWidth: 700, clientHeight: 500, scrollHeight: 2000 };
const says = (id: string, minutes: number, over: Partial<ChatMessage> = {}): ChatMessage => ({
    ...MINE,
    id,
    content: `from ${id}`,
    createdAt: new Date(Date.UTC(2026, 10, 2, 9, minutes)),
    ...over,
});
const saysMany = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => says(`m${from + i}`, from + i));
const NARROW = { clientWidth: 300, clientHeight: 500, scrollHeight: 4000 };
const HIDDEN = { clientWidth: 0, clientHeight: 0, scrollHeight: 0 };

// Left at the top, the list would ask for the next page at once, and the next, until the whole history had loaded.
test('an older page loads behind a late loader, keeps the reader where they were and asks for no more', async () => {
    const onLoadMore = mock(() => {});
    const messages = saysMany(10, 20);
    const { list, scrollTo, setProps } = await mountInBox({ messages, hasOlderMessages: true, onLoadMore });
    await scrollTo(50);
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    await setProps({ isFetchingOlderMessages: true });
    expect(list.querySelector('.eigen-late [aria-label="Loading"]')).not.toBeNull();

    await setProps({ messages: [...saysMany(0, 10), ...messages], isFetchingOlderMessages: false });
    expect(list.scrollTop).toBe(1050);
    await scrollTo(list.scrollTop);
    expect(onLoadMore).toHaveBeenCalledTimes(1);
});

test('older pages that land while a column hides the list on a phone leave the reader on the same message', async () => {
    const { list, box, scrollTo, observe, setProps } = await mountInBox({ messages: saysMany(20, 20) });
    await scrollTo(730);
    Object.assign(box, HIDDEN);
    await observe();
    await setProps({ messages: saysMany(10, 30) });
    await setProps({ messages: saysMany(0, 40) });
    Object.assign(box, WIDE);
    await observe();
    expect(list.scrollTop).toBe(2730);
});

test("a new message scrolls down a reader at the newest one, and one further up only for the viewer's own", async () => {
    const { list, box, scrollTo, setProps } = await mountInBox({ messages: saysMany(0, 20) });
    const add = (id: string, author: ChatMessage['author'], scrollHeight: number) => {
        box.scrollHeight = scrollHeight;
        return setProps({ messages: [...saysMany(0, 20), says(id, 30, { author })] });
    };
    await scrollTo(1500);
    await add('anna-1', ANNA, 2400);
    expect(list.scrollTop).toBe(1900);

    await scrollTo(700);
    await add('anna-2', ANNA, 2800);
    expect(list.scrollTop).toBe(700);
    await add('mine', ME, 3200);
    expect(list.scrollTop).toBe(2700);
});

test('an edit or a fresh read moves nobody, not even a reader a little above the newest message', async () => {
    const messages = saysMany(0, 20);
    const { list, scrollTo, setProps } = await mountInBox({ messages });
    await scrollTo(1440);
    await setProps({ messages: messages.map((message) => ({ ...message })) });
    expect(list.scrollTop).toBe(1440);
});

// The message before the deleted one is then the newest, and here the viewer's own.
test('a newest message that is deleted moves nobody further up', async () => {
    const { list, scrollTo, setProps } = await mountInBox({
        messages: [...saysMany(0, 20), says('anna', 30, { author: ANNA })],
    });
    await scrollTo(700);
    await setProps({ messages: saysMany(0, 20) });
    expect(list.scrollTop).toBe(700);
});

test('a reply to a thread whose reader is at its top leaves them there', async () => {
    const { list, box, setProps } = await mountInBox({ lead: LEAD, messages: saysMany(0, 3) });
    box.scrollHeight = 2400;
    await setProps({ messages: [...saysMany(0, 3), says('reply', 30, { author: ANNA })] });
    expect(list.scrollTop).toBe(0);
});

// Browsers keep a message in place as the text above it wraps, and scroll the list before it hears that its box changed.
test('a reader at the newest message stays there as the list gets narrower', async () => {
    const { list, box, scrollTo, observe } = await mountInBox();
    await scrollTo(1500);
    Object.assign(box, NARROW);
    await scrollTo(2600);
    await observe();
    expect(list.scrollTop).toBe(3500);
});

test('a reader further up stays where they are as the list changes size or is hidden for a while', async () => {
    const { list, box, scrollTo, observe } = await mountInBox();
    await scrollTo(700);
    Object.assign(box, NARROW);
    await observe();
    expect(list.scrollTop).toBe(700);

    Object.assign(box, HIDDEN);
    await scrollTo(0);
    await observe();
    await scrollTo(0);
    list.scrollTop = 700;
    Object.assign(box, NARROW);
    await observe();
    expect(list.scrollTop).toBe(700);
});

test('a list that opens on a card stays at its top as it changes size', async () => {
    const { list, box, observe } = await mountInBox({ lead: LEAD });
    Object.assign(box, NARROW);
    await observe();
    expect(list.scrollTop).toBe(0);
});

// Records which message is scrolled to and where it lands. happy-dom has no layout, so the scroll puts the list at 900.
function watchReveals() {
    const revealed: string[] = [];
    spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element, options) {
        const block = typeof options === 'object' ? options.block : undefined;
        revealed.push(`${this.textContent?.match(/from [\w-]+/)?.[0]} at the ${block}`);
        const list = this.closest('.overflow-y-auto');
        if (list) list.scrollTop = 900;
    });
    return revealed;
}
const flashing = (list: HTMLElement) =>
    [...list.querySelectorAll('.eigen-search-fade')].map((mark) => mark.parentElement?.textContent);
test('a message the page asks for is scrolled to the middle and flashes, and so again when asked again', async () => {
    const revealed = watchReveals();
    const { list, setProps } = await mountInBox({ messages: [says('first', 0), says('second', 1)] });
    await setProps({ messageToShow: { id: 'second' } });
    expect(revealed).toEqual(['from second at the center']);
    expect(flashing(list)).toHaveLength(1);
    expect(flashing(list)[0]).toContain('from second');

    await act(async () =>
        list.querySelector('.eigen-search-fade')?.dispatchEvent(new Event('animationend', { bubbles: true })),
    );
    expect(flashing(list)).toEqual([]);
    await setProps({ messageToShow: { id: 'second' } });
    expect(revealed).toHaveLength(2);
    expect(flashing(list)).toHaveLength(1);
});

test('a message asked for before its page is drawn shows as it lands, over the scroll to the newest', async () => {
    const revealed = watchReveals();
    const { list, setProps } = await mountInBox({ messages: [], isLoading: true });
    await setProps({ messageToShow: { id: 'second' } });
    expect(revealed).toEqual([]);

    await setProps({ messages: [says('first', 0), says('second', 1), says('third', 2)], isLoading: false });
    expect(revealed).toEqual(['from second at the center']);
    expect(list.scrollTop).toBe(900);

    // An older page that lands later doesn't scroll to it again.
    await setProps({ messages: [says('zeroth', 0), says('first', 0), says('second', 1), says('third', 2)] });
    expect(revealed).toHaveLength(1);
});

test('a message asked for while a column hides the list on a phone shows once the list is back', async () => {
    const revealed = watchReveals();
    const { list, box, observe, setProps } = await mountInBox({ messages: [says('first', 0), says('second', 1)] });
    Object.assign(box, HIDDEN);
    await observe();
    await setProps({ messageToShow: { id: 'first' } });
    expect(revealed).toEqual([]);

    Object.assign(box, WIDE);
    await observe();
    expect(revealed).toEqual(['from first at the center']);
    expect(list.scrollTop).toBe(900);
});
