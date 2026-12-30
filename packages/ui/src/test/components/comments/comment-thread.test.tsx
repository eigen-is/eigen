// One comment thread stays mounted when its dialog moves to another card, and what waits to be sent belongs to the
// thread it was typed in. Its messages sit under an Activity caption, a section of the card above them. Its reply box
// takes the focus as it shows, unless its host says not to, as a column does for a thread a link opened. A visitor
// without a login reads the card alone, with no loader and no reply box. Only a thread with replies shows a loader,
// and one whose messages failed to load says so under its card. An edit the server refuses keeps its box and its text.
import { afterAll, expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { ChatMessage } from '@workspace/lib/types/chat';
import { messageBox, pressInBox, shownText, typeInBox } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const ME = testRef('me'.padEnd(32, '0'));
const room: { messages: ChatMessage[] } & Record<string, unknown> = {
    messages: [],
    isLoading: false,
    viewer: ME,
    mediaFolderId: null,
    roomMembers: [],
    readOnly: false,
    disabled: false,
    handleSendMessage: async () => 'sent',
    handleEditMessage: async () => {},
    handleDeleteMessage: async () => {},
    driveAttachments: [],
    addDriveAttachments: () => {},
    removeDriveAttachment: () => {},
};
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realChat = { ...(await import('@workspace/lib/chat')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
// A visitor's listing has no chat folder, so no thread resolves and every one is known missing.
const listing = { hasChatFolder: true, refetching: false };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: null }), useIsGuest: () => false }));
mock.module('@workspace/lib/chat', () => ({ ...realChat, useChatRoom: () => room }));
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useMediaResolver: () => ({
        resolveChatId: (chatName: string) =>
            listing.hasChatFolder && !listing.refetching ? `id-of-${chatName}` : null,
        isChatMissing: () => !listing.hasChatFolder,
    }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/chat', () => realChat);
    mock.module('@workspace/lib/drive', () => realDrive);
});

const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { PreviewProvider } = await import('../../../components/preview-provider');
const { UploadProvider } = await import('../../../components/upload-provider');
const { onMutationError } = await import('@workspace/lib/api-error');
const { CommentThread } = await import('../../../components/comments/comment-thread');

const client = new QueryClient();

test('a draft stays behind when the thread moves to another card', async () => {
    const thread = (chatName: string) =>
        createElement(
            QueryClientProvider,
            { client },
            createElement(
                UploadProvider,
                null,
                createElement(
                    PreviewProvider,
                    null,
                    createElement(CommentThread, {
                        ownerId: 'u1',
                        mountId: 'm1',
                        pathId: 'doc',
                        chatName,
                        hasReplies: false,
                    }),
                ),
            ),
        );
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(thread('first')));

    await typeInBox(await messageBox(), 'For the first card');

    await act(async () => root.render(thread('second')));
    expect(shownText(await messageBox())).toBe('');
    await act(async () => root.unmount());
});

test('a thread whose messages failed to load says so under its card', async () => {
    room.messagesError = new Error('Server error (500)');
    const { container, unmount } = await renderInDocument(
        createElement(
            QueryClientProvider,
            { client },
            createElement(
                UploadProvider,
                null,
                createElement(
                    PreviewProvider,
                    null,
                    createElement(CommentThread, {
                        ownerId: 'u1',
                        mountId: 'm1',
                        pathId: 'doc',
                        chatName: 'first',
                        hasReplies: true,
                        lead: createElement('p', null, 'The card'),
                    }),
                ),
            ),
        ),
    );
    expect(container.textContent).toContain('The card');
    expect(container.textContent).toContain('Could not load messages. Server error (500)');
    room.messagesError = null;
    await unmount();
});

test('the messages sit under an Activity caption, a section under the card', async () => {
    room.messages = [
        {
            id: 'm1',
            author: testRef('ada@test.eigen.is'),
            type: 'message',
            content: 'Done',
            attachments: null,
            whisperTo: null,
            replyTo: null,
            editedAt: null,
            createdAt: new Date('2026-11-25T09:00:00Z'),
        },
    ];
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
        root.render(
            createElement(
                QueryClientProvider,
                { client },
                createElement(
                    UploadProvider,
                    null,
                    createElement(
                        PreviewProvider,
                        null,
                        createElement(CommentThread, {
                            ownerId: 'u1',
                            mountId: 'm1',
                            pathId: 'doc',
                            chatName: 'first',
                            hasReplies: false,
                            lead: createElement('p', null, 'The card'),
                        }),
                    ),
                ),
            ),
        ),
    );
    const caption = container.querySelector('section > h3.eigen-section-label');
    expect(caption?.textContent).toBe('Activity');
    expect(caption?.closest('section')?.className).toContain('mt-6');
    room.messages = [];
    await act(async () => root.unmount());
});

test('the reply box takes the focus as the thread shows, unless the host turns that off', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const thread = (autoFocus?: boolean) =>
        createElement(
            QueryClientProvider,
            { client },
            createElement(
                UploadProvider,
                null,
                createElement(
                    PreviewProvider,
                    null,
                    createElement(CommentThread, {
                        ownerId: 'u1',
                        mountId: 'm1',
                        pathId: 'doc',
                        chatName: 'first',
                        hasReplies: false,
                        autoFocus,
                    }),
                ),
            ),
        );
    await act(async () => root.render(thread(false)));
    expect(document.activeElement?.classList.contains('ProseMirror')).toBe(false);
    await act(async () => root.unmount());

    const again = createRoot(container);
    await act(async () => again.render(thread()));
    expect(document.activeElement).toBe((await messageBox()).view.dom);
    await act(async () => again.unmount());
});

// A peer's reply or the window coming back never pulls the focus from where the user is, such as a slide or a search
// field. The box takes it only as it opens and after the user's own send.
test('an incoming message and the window coming back leave the focus where it is', async () => {
    const container = document.createElement('div');
    const elsewhere = document.createElement('button');
    document.body.append(container, elsewhere);
    const root = createRoot(container);
    const thread = () =>
        createElement(
            QueryClientProvider,
            { client },
            createElement(
                UploadProvider,
                null,
                createElement(
                    PreviewProvider,
                    null,
                    createElement(CommentThread, {
                        ownerId: 'u1',
                        mountId: 'm1',
                        pathId: 'doc',
                        chatName: 'first',
                        hasReplies: false,
                    }),
                ),
            ),
        );
    await act(async () => root.render(thread()));
    expect(document.activeElement).toBe((await messageBox()).view.dom);

    elsewhere.focus();
    room.messages = [
        {
            id: 'm1',
            author: testRef('ada@test.eigen.is'),
            type: 'message',
            content: 'Done',
            attachments: null,
            whisperTo: null,
            replyTo: null,
            editedAt: null,
            createdAt: new Date('2026-11-25T09:00:00Z'),
        },
    ];
    await act(async () => root.render(thread()));
    expect(document.activeElement).toBe(elsewhere);
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(document.activeElement).toBe(elsewhere);

    room.messages = [];
    await act(async () => root.unmount());
    elsewhere.remove();
});

test('a send keeps the focus in the reply box', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
        root.render(
            createElement(
                QueryClientProvider,
                { client },
                createElement(
                    UploadProvider,
                    null,
                    createElement(
                        PreviewProvider,
                        null,
                        createElement(CommentThread, {
                            ownerId: 'u1',
                            mountId: 'm1',
                            pathId: 'doc',
                            chatName: 'first',
                            hasReplies: false,
                            autoFocus: false,
                        }),
                    ),
                ),
            ),
        ),
    );
    const box = await messageBox(container);
    await act(async () => box.view.dom.focus());
    await typeInBox(box, 'On it');
    await pressInBox(box, 'Enter');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(shownText(box)).toBe('');
    expect(document.activeElement).toBe(box.view.dom);
    await act(async () => root.unmount());
});

// The edit opens in place in the list, in the same box, and ending it hands the reply box the focus back.
test('Up in an empty reply box edits the last own message, and Esc ends the edit with the focus back (42, 14)', async () => {
    const own = (id: string, content: string, type: ChatMessage['type'] = 'message'): ChatMessage => ({
        id,
        author: ME,
        type,
        content,
        attachments: null,
        whisperTo: null,
        replyTo: null,
        editedAt: null,
        createdAt: new Date('2026-11-25T09:00:00Z'),
    });
    room.messages = [own('m1', 'First'), own('m2', 'Second'), own('m3', 'You wave.', 'emote')];
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
        root.render(
            createElement(
                QueryClientProvider,
                { client },
                createElement(
                    UploadProvider,
                    null,
                    createElement(
                        PreviewProvider,
                        null,
                        createElement(CommentThread, {
                            ownerId: 'u1',
                            mountId: 'm1',
                            pathId: 'doc',
                            chatName: 'first',
                            hasReplies: false,
                        }),
                    ),
                ),
            ),
        ),
    );
    const boxes = () => [...container.querySelectorAll('.ProseMirror')];
    const reply = await messageBox(container);
    await typeInBox(reply, 'x');
    await pressInBox(reply, 'ArrowUp');
    expect(boxes()).toHaveLength(1);

    await act(async () => {
        reply.commands.clearContent(true);
    });
    await pressInBox(reply, 'ArrowUp');
    expect(boxes()).toHaveLength(2);
    const edit = await messageBox(container);
    expect(shownText(edit)).toBe('Second');

    await pressInBox(edit, 'Escape');
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
    expect(boxes()).toHaveLength(1);
    expect(document.activeElement).toBe(reply.view.dom);
    room.messages = [];
    await act(async () => root.unmount());
});

// A rejection the list leaves unhandled fails this test by itself.
test('an edit the server refuses keeps its box open with the text, and one it takes closes the box', async () => {
    const asked: string[] = [];
    const { handleEditMessage } = room;
    room.handleEditMessage = async (_id: string, content: string) => {
        asked.push(content);
        if (!content.startsWith('/')) return;
        const error = new Error('refused');
        onMutationError(error);
        throw error;
    };
    room.messages = [
        {
            id: 'm1',
            author: ME,
            type: 'message',
            content: 'Hello',
            attachments: null,
            whisperTo: null,
            replyTo: null,
            editedAt: null,
            createdAt: new Date('2026-11-25T09:00:00Z'),
        },
    ];
    const { container, unmount } = await renderInDocument(
        createElement(
            UploadProvider,
            null,
            createElement(
                PreviewProvider,
                null,
                createElement(CommentThread, {
                    ownerId: 'u1',
                    mountId: 'm1',
                    pathId: 'doc',
                    chatName: 'first',
                    hasReplies: false,
                }),
            ),
        ),
    );
    const boxes = () => container.querySelectorAll('.ProseMirror').length;
    await pressInBox(await messageBox(container), 'ArrowUp');
    const edit = await messageBox(container);
    const save = async (text: string) => {
        await act(async () => {
            edit.commands.clearContent(true);
        });
        await typeInBox(edit, text);
        await pressInBox(edit, 'Enter');
    };
    await save('/whisper Ada secret');
    expect([boxes(), shownText(edit)]).toEqual([2, '/whisper Ada secret']);
    await save('Hello again');
    expect(asked).toEqual(['/whisper Ada secret', 'Hello again']);
    expect(boxes()).toBe(1);
    Object.assign(room, { messages: [], handleEditMessage });
    await unmount();
});

test('a visitor reads the card above the thread, with no loader and no reply box', async () => {
    listing.hasChatFolder = false;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
        root.render(
            createElement(CommentThread, {
                ownerId: 'u1',
                mountId: 'm1',
                pathId: 'doc',
                chatName: 'first',
                hasReplies: true,
                lead: createElement('p', null, 'The card'),
            }),
        ),
    );
    expect(container.textContent).toBe('The card');
    expect(container.firstElementChild?.childElementCount).toBe(1);
    expect(container.querySelector('[contenteditable="true"]')).toBeNull();
    await act(async () => root.unmount());
    listing.hasChatFolder = true;
});

// A loader that comes and goes under a card would change the height of the dialog around it.
test.each([
    ['while its messages load', { isLoading: true, refetching: false }],
    ['while the listing lacks its chat', { isLoading: false, refetching: true }],
])('%s, a thread shows a loader only when it has replies', async (_when, { isLoading, refetching }) => {
    room.isLoading = isLoading;
    listing.refetching = refetching;
    const loaders = [];
    for (const hasReplies of [true, false]) {
        const { container, unmount } = await renderInDocument(
            createElement(
                QueryClientProvider,
                { client },
                createElement(
                    UploadProvider,
                    null,
                    createElement(
                        PreviewProvider,
                        null,
                        createElement(CommentThread, {
                            ownerId: 'u1',
                            mountId: 'm1',
                            pathId: 'doc',
                            chatName: 'first',
                            hasReplies,
                            lead: createElement('p', null, 'The card'),
                        }),
                    ),
                ),
            ),
        );
        expect(container.textContent).toContain('The card');
        loaders.push(container.querySelectorAll('[aria-label="Loading"]').length);
        await unmount();
    }
    room.isLoading = false;
    listing.refetching = false;
    expect(loaders).toEqual([1, 0]);
});
