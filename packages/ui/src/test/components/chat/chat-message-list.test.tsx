// A message's own actions, such as Edit and Delete, sit in a bar at its top right. A mouse user sees the bar on hover
// only, and until then a click there lands on the message below it. Tab reaches the bar's buttons and shows them.
// Edit opens the message in place, in the same box it was typed in (the numbers are the rows of the box's parity
// list): it opens on the stored text byte for byte, Enter saves a change, and Esc, or leaving it unchanged, cancels.
import { afterAll, expect, mock, test } from 'bun:test';
import type { ChatMessage } from '@workspace/lib/types/chat';
import { messageBox, pressInBox, shownText, typeInBox } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { expectKeyboardReveal } from '../../hover-reveal';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const NAMES: Record<string, string> = { 'ada@example.com': 'Ada Lovelace', 'grace@example.com': 'Grace Hopper' };
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    useResolvedUser: ({ email }: { email?: string }) => ({
        displayName: (email && NAMES[email]) ?? email ?? '',
        resolvedEmail: email,
        avatarSrc: undefined,
        isLoading: false,
    }),
}));
// The list's file actions read the session.
const session = { user: { id: 'me', email: 'me@example.com' } };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
afterAll(() => {
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement, useState } = await import('react');
const { ChatMessageList } = await import('../../../components/chat/chat-message-list');
const { PreviewContext } = await import('../../../components/preview-provider/preview-context');

// The list's file actions read the quick-look context; nothing here opens a preview.
const NO_PREVIEW = { openPreview: () => {}, updatePreview: () => {}, closePreview: () => {}, isPreviewOpen: false };

const MINE: ChatMessage = {
    id: 'm1',
    authorEmail: 'me@example.com',
    type: 'message',
    content: 'Hello',
    attachments: null,
    whisperTo: null,
    replyTo: null,
    editedAt: null,
    deletedAt: null,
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
                currentUserEmail: 'me@example.com',
                onEditMessage: () => {},
                onDeleteMessage: () => {},
            }),
        ),
    );
    const actions = ['Edit', 'Delete'].map((name) => document.querySelector(`button[aria-label="${name}"]`));
    expect(actions.every(Boolean)).toBe(true);
    for (const button of actions) if (button) expectKeyboardReveal(button);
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
                    currentUserEmail: 'me@example.com',
                    editingMessageId: editing,
                    onEditMessage: (message: ChatMessage) => setEditing(message.id),
                    onSaveEdit: () => setEditing(null),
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

const roomMembers = [
    { email: 'ada@example.com', displayName: 'Ada Lovelace' },
    { email: 'grace@example.com', displayName: 'Grace Hopper' },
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
                    currentUserEmail: 'me@example.com',
                    roomMembers,
                    editingMessageId: editing,
                    onEditMessage: (m: ChatMessage) => setEditing(m.id),
                    onSaveEdit: (_id: string, content: string) => {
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

const STORED = 'anna@acme.com, can you check <b>this</b> &amp;\n\nthat? Thanks ada@example.com';

test('an edit opens on the stored text, a member as a pill, focused with the caret at the end (45a)', async () => {
    const { box, cleanup } = await mountEditing({ ...MINE, content: STORED });
    expect(document.activeElement).toBe(box.view.dom);
    expect(box.state.selection.from).toBe(box.state.doc.content.size - 1);
    expect(shownText(box)).toBe('anna@acme.com, can you check <b>this</b> &amp;that? Thanks Ada Lovelace');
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

test("an edit has the composer's @ list, and a picked person is saved as their address (45f)", async () => {
    const { box, saved, cleanup } = await mountEditing(MINE);
    await typeInBox(box, ' @gr');
    expect(document.querySelectorAll('li')).toHaveLength(1);
    await pressInBox(box, 'Tab');
    await pressInBox(box, 'Enter');
    expect(saved).toEqual(['Hello grace@example.com']);
    await cleanup();
});

test('an own emote or whisper offers no Edit, which would open nothing, but still offers Delete (45h)', async () => {
    const messages: ChatMessage[] = [
        { ...MINE, id: 'e1', type: 'emote', content: 'You wave.' },
        { ...MINE, id: 'w1', type: 'whisper', content: 'psst', whisperTo: 'ada@example.com' },
    ];
    await renderInDocument(
        createElement(
            PreviewContext.Provider,
            { value: NO_PREVIEW },
            createElement(ChatMessageList, {
                messages,
                isLoading: false,
                currentUserEmail: 'me@example.com',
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
                currentUserEmail: 'me@example.com',
                editingMessageId: MINE.id,
                onEditMessage: () => {},
                onDeleteMessage: () => {},
                onSaveEdit: () => {},
                onCancelEdit: () => {},
            }),
        ),
    );
    await frame();
    expect(document.querySelectorAll('button[aria-label="Edit"]')).toHaveLength(1);
    expect(document.querySelectorAll('button[aria-label="Delete"]')).toHaveLength(1);
    expect(document.querySelector('.ProseMirror')?.closest('.group')?.querySelector('[aria-label="Edit"]')).toBeNull();
});
