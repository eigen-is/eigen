// A message's own actions, such as Edit and Delete, sit in a bar at its top right. A mouse user sees the bar on hover
// only, and until then a click there lands on the message below it. Tab reaches the bar's buttons and shows them.
// Each author shows by reference, as the lookup answers for them, and only the viewer's own messages offer Edit and
// Delete: an old message under the viewer's address is not theirs to change.
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type { ChatMessage } from '@workspace/lib/types/chat';
import type { Person } from '@workspace/lib/types/public';
import { installHappyDom } from '../../happy-dom';
import { expectKeyboardReveal } from '../../hover-reveal';
import { testRef } from '../../reference';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const ME = testRef('me000000000000000000000000000000');
const ANNA = testRef('anna0000000000000000000000000000');
const LEAVER = testRef('leaver00000000000000000000000000');
const OLD_ME = testRef('me@acme.com');

// The list's file actions and the lookup read the session.
const session = { user: { id: ME, email: 'me@acme.com', role: 'user' }, isLoading: false };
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
};
beforeEach(() => {
    spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (input: URL | RequestInfo, init?: RequestInit) => {
                const url = String(input instanceof Request ? input.url : input);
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
                viewer: ME,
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
                    viewer: ME,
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
    const box = document.querySelector('textarea:not([data-composer])');
    expect(box).not.toBeNull();
    expect(document.activeElement).toBe(box);
    await unmount();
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
                viewer: ME,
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
