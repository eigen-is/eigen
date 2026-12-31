// Chat's list is its sidebar: personal chats first, team chats under their own heading, an unread chat
// marked. The index opens the first chat, or offers to create one when there is none. A chat the viewer
// can't read asks for access, and one they can shows its messages and sends what they type. What fails to load says so,
// and never that there is nothing or that the viewer has no access. What waits to be sent
// belongs to one room, so neither a draft nor an attachment follows the user to the next. A toggle in the room's bar
// opens a column with the files posted in the room, which the URL names: beside the messages, or over them on a phone.
// What waits to be sent stays, and the files never take the keyboard by themselves. A file there leads to its message.
// The sidebar warns when Drive is nearly full.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
import { testRef } from '@workspace/lib/test/reference';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { ChatMessage } from '@workspace/lib/types/chat';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_CHAT } from '@workspace/lib/types/drive';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import { drivePath } from '@workspace/ui/test/drive-path';
import { messageBox, pressInBox, shownText, typeInBox } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, menuRows } from '@workspace/ui/test/menu-rows';
import { nextTask, pressKeyAtFocus, pressTrigger } from '@workspace/ui/test/pointer-press';
import { readAloud } from '@workspace/ui/test/read-aloud';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

// A desktop window, where the sidebar shows its labels.
const window = installHappyDom();
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
window.happyDOM.setViewport(DESKTOP);
// happy-dom lays nothing out, so a file list's virtualizer would see a scroller 0 px tall and draw no row. The window
// is this file's own, so the stub goes with it.
Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { get: () => 900 });

const chat = (id: string, name: string, ownerId = 'me@test.eigen.is'): DrivePath =>
    drivePath({ id, name, ownerId, type: 'chat', mimeType: DRIVE_MIME_CHAT });
const general = chat('c1', 'General.eigenchat');
const random = chat('c2', 'Random.eigenchat');
const design = chat('c3', 'Design crit.eigenchat', 'team-1');

// The app's data, stubbed: one object per hook, so the effects that depend on them settle.
const session = { user: { id: 'u1'.padEnd(32, '0'), email: 'me@test.eigen.is', name: 'Me' } };
const guest = { value: false };
const sections: {
    personal: DrivePath[];
    teams: { id: string; name: string; chats: DrivePath[] }[];
    isLoading: boolean;
    error: Error | null;
} = { personal: [], teams: [], isLoading: false, error: null };
const allChats: { chats: DrivePath[]; isLoading: boolean; error: Error | null } = {
    chats: [],
    isLoading: false,
    error: null,
};
const unread = new Set<string>();
const permissions: {
    data: { canRead: boolean; canWrite: boolean } | undefined;
    error: Error | null;
    refetch: () => void;
} = { data: undefined, error: null, refetch: () => {} };
const broken = new Error('Server error (500)');
// Whether the viewer may write in the folder the open room is in.
const folder = { canWrite: true };
const message = (id: string, content: string): ChatMessage => ({
    id,
    author: testRef('ada@test.eigen.is'),
    type: 'message',
    content,
    attachments: null,
    whisperTo: null,
    replyTo: null,
    editedAt: null,
    createdAt: new Date('2026-10-27T09:00:00Z'),
});
const sent: string[] = [];
// The message each file came with, as the hook finds it, and null for a file no message has.
const messageOf: Record<string, string | null> = { 'attic.png': 'm1', 'beach.png': null };
const roomState: { messagesError: Error | null; filesError: Error | null; mediaFolderId: string | null } = {
    messagesError: null,
    filesError: null,
    mediaFolderId: 'media',
};
const room = {
    messages: [message('m1', 'Morning all'), message('m2', 'Lunch at noon?')],
    isLoading: false,
    chatName: 'General',
    chatPath: general,
    roomMembers: [],
    readOnly: false,
    disabled: false,
    viewer: undefined,
    handleSendMessage: async (content: string) => {
        sent.push(content);
        return 'sent';
    },
    handleEditMessage: async () => {},
    handleDeleteMessage: async () => {},
    hasOlderMessages: false,
    isFetchingOlderMessages: false,
    fetchOlderMessages: async () => {},
    driveAttachments: [],
    addDriveAttachments: () => {},
    removeDriveAttachment: () => {},
    findMessageOf: async (fileName: string) => messageOf[fileName],
};

// The files in the room's media folder, as its Drive listing answers them.
const posted = (name: string, day: number): DrivePath =>
    drivePath({
        id: name,
        name,
        ownerId: 'me@test.eigen.is',
        parentId: 'media',
        mimeType: 'image/png',
        updatedAt: new Date(Date.UTC(2026, 9, day)),
    });
const files = [posted('beach.png', 2), posted('attic.png', 1)];
const media: { data: DrivePath[] | undefined; isPending: boolean; error: Error | null } = {
    data: files,
    isPending: false,
    error: null,
};
const zipped: string[][] = [];
const roomReads = mock(() => {});
const messageReads = mock((_ownerId: string, _mountId: string, _chatId: string) => {});

// The setter of the room on screen. A send that ends after its room was left calls the setter of that room.
const roomAttachments: { set: (attachments: string[]) => void } = { set: () => {} };

// Drive is nearly full and home data nearly empty.
const MB = 1024 * 1024;
const homeSize: { data: HomeSizeResponse; isLoading: boolean } = {
    data: {
        homeData: { used: 10 * MB, max: 100 * MB },
        drive: { default: { used: 450 * MB, max: 500 * MB } },
        total: { used: 460 * MB },
    },
    isLoading: false,
};

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realChat = { ...(await import('@workspace/lib/chat')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realHome = { ...(await import('@workspace/lib/home')) };
mock.module('@workspace/lib/home', () => ({ ...realHome, useHomeSize: () => homeSize }));
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => guest.value }));
mock.module('@workspace/lib/chat', () => ({
    ...realChat,
    useChatSections: () => sections,
    useAllChats: () => allChats,
    useUnreadChatIds: () => unread,
    useMessages: messageReads,
    useChatRoom: () => {
        roomReads();
        const [driveAttachments, setDriveAttachments] = useState<string[]>([]);
        roomAttachments.set = setDriveAttachments;
        return { ...room, ...roomState, driveAttachments };
    },
}));
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useCheckPermissions: () => {
        const [, redraw] = useState(0);
        const refetch = () => {
            permissions.refetch();
            redraw((count) => count + 1);
        };
        return { ...permissions, refetch };
    },
    useCanWriteFolder: () => folder.canWrite,
    useFolderContent: () => media,
    useDownloadPaths: () => (paths: readonly DrivePath[]) => zipped.push(paths.map((path) => path.name)),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/chat', () => realChat);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/home', () => realHome);
});

const { act, createElement, useState } = await import('react');
const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { CommandPaletteProvider } = await import('@workspace/ui/components/layout/app');
const { PreviewProvider } = await import('@workspace/ui/components/preview-provider');
const { UploadProvider } = await import('@workspace/ui/components/upload-provider');
const { routeTree } = await import('../../routeTree.gen');

const auth = {
    isAuthenticated: true,
    isLoading: false,
    user: { ...session.user, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    login: async () => ({ success: true }),
    logout: async () => {},
};

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    guest.value = false;
    sections.personal = [general, random];
    sections.teams = [{ id: 'team-1', name: 'Design', chats: [design] }];
    sections.isLoading = false;
    sections.error = null;
    allChats.chats = [general, random, design];
    allChats.isLoading = false;
    allChats.error = null;
    unread.clear();
    permissions.data = { canRead: true, canWrite: true };
    permissions.error = null;
    permissions.refetch = () => {};
    Object.assign(roomState, { messagesError: null, filesError: null, mediaFolderId: 'media' });
    folder.canWrite = true;
    sent.length = 0;
    roomReads.mockClear();
    messageReads.mockClear();
    media.data = files;
    media.isPending = false;
    zipped.length = 0;
    window.localStorage.clear();
    window.happyDOM.setViewport(DESKTOP);
});

async function open(url: string) {
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: [url] }),
        context: { auth },
    });
    await router.load();
    // A message's attachments open through the providers every app mounts around its routes.
    const rendered = await renderInDocument(
        createElement(
            UploadProvider,
            null,
            createElement(
                PreviewProvider,
                null,
                createElement(CommandPaletteProvider, null, createElement(RouterProvider, { router })),
            ),
        ),
    );
    unmount = rendered.unmount;
    return {
        text: () => rendered.container.textContent ?? '',
        path: () => decodeURIComponent(router.state.location.pathname),
        search: () => router.state.location.search,
        goToRoom: (chatId: string) =>
            act(async () => {
                await router.navigate({
                    to: '/$ownerId/$mountId/$chatId',
                    params: { ownerId: 'me@test.eigen.is', mountId: 'default', chatId },
                });
            }),
    };
}

// The sidebar's chat links in order, each as what a screen reader reads and its target, with whether it wears the
// unread dot.
const chatLinks = () =>
    [...document.querySelectorAll('a[href^="/"]')]
        .filter((a) => a.querySelector('.lucide-message-square'))
        .map((a) => [
            readAloud(a).join(' '),
            a.getAttribute('href'),
            !!a.querySelector('.rounded-full.bg-destructive'),
        ]);
const buttonTexts = () => [...document.querySelectorAll('button')].map((b) => b.textContent?.trim());

test('the sidebar lists personal chats first, then team chats under Team chats, without the extension', async () => {
    const page = await open('/me@test.eigen.is/default/c1');
    expect(chatLinks().map(([label, href]) => [label, href])).toEqual([
        ['General', '/me@test.eigen.is/default/c1'],
        ['Random', '/me@test.eigen.is/default/c2'],
        ['Design crit', '/team-1/default/c3'],
    ]);
    expect(page.text()).toContain('Team chats');
});

test('an unread chat wears the dot and says so, and a read one does neither', async () => {
    unread.add('c2');
    await open('/me@test.eigen.is/default/c1');
    expect(chatLinks().map(([label, , dot]) => [label, dot])).toEqual([
        ['General', false],
        ['Unread Random', true],
        ['Design crit', false],
    ]);
});

test('a room is renamed only by someone who may write in its folder', async () => {
    const pencil = () => document.querySelector('.lucide-pencil');
    await open('/me@test.eigen.is/default/c1');
    expect(pencil() !== null).toBe(true);
    await unmount();
    folder.canWrite = false;
    await open('/me@test.eigen.is/default/c1');
    expect(pencil() === null).toBe(true);
});

test('the index opens the first chat in sidebar order', async () => {
    const page = await open('/');
    expect(page.path()).toBe('/me@test.eigen.is/default/c1');
});

test('with no chats the index offers to create the first one', async () => {
    sections.personal = [];
    sections.teams = [];
    allChats.chats = [];
    const page = await open('/');
    expect(page.path()).toBe('/');
    expect(page.text()).toContain('No chats yet');
    expect(buttonTexts()).toContain('Create your first chat');
    expect(buttonTexts()).toContain('New chat');
});

test('a guest with no chats is offered no chat to create', async () => {
    guest.value = true;
    sections.personal = [];
    sections.teams = [];
    allChats.chats = [];
    const page = await open('/');
    expect(page.text()).toContain('No chats yet');
    expect(buttonTexts()).not.toContain('Create your first chat');
    expect(buttonTexts()).not.toContain('New chat');
});

test('while the chats load the index claims no empty list', async () => {
    allChats.chats = [];
    allChats.isLoading = true;
    const page = await open('/');
    expect(page.text()).not.toContain('No chats yet');
});

test('chats that fail to load say so on the index and in the sidebar, not that there are none', async () => {
    Object.assign(sections, { personal: [], teams: [], error: broken });
    Object.assign(allChats, { chats: [], error: broken });
    const page = await open('/');
    expect(page.text()).toContain('Could not load your chats. Server error (500)');
    expect(page.text()).toContain('Could not load chats.');
    expect(page.text()).not.toContain('No chats yet');
});

test('a chat whose access could not be read says so, and asks for no access', async () => {
    Object.assign(permissions, { data: undefined, error: broken });
    const page = await open('/me@test.eigen.is/default/c1');
    expect(page.text()).toContain('Could not load this chat. Server error (500)');
    expect(page.text()).not.toContain('You need access');
});

test('the messages load beside the access and do not wait for it', async () => {
    permissions.data = undefined;
    await open('/me@test.eigen.is/default/c1');
    expect(messageReads).toHaveBeenCalledWith('me@test.eigen.is', 'default', 'c1');
    expect(roomReads).not.toHaveBeenCalled();
});

test('a room opens only once its access is known, so Try again reads all of it', async () => {
    Object.assign(permissions, { data: undefined, error: broken });
    permissions.refetch = () => Object.assign(permissions, { data: { canRead: true, canWrite: true }, error: null });
    const page = await open('/me@test.eigen.is/default/c1');
    expect(roomReads).not.toHaveBeenCalled();
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Try again')?.click());
    expect(roomReads).toHaveBeenCalled();
    expect(page.text()).toContain('Morning all');
});

test('on a phone a chat whose access could not be read has a way back to the chats', async () => {
    window.happyDOM.setViewport(PHONE);
    Object.assign(permissions, { data: undefined, error: broken });
    await open('/me@test.eigen.is/default/c1');
    const sidebarHidden = () => document.querySelector('a[href="/team-1/default/c3"]')?.closest('.hidden') !== null;
    expect(sidebarHidden()).toBe(true);
    await clickButton('Back');
    expect(sidebarHidden()).toBe(false);
});

test('messages that fail to load say so in place of the list', async () => {
    roomState.messagesError = broken;
    const page = await open('/me@test.eigen.is/default/c1');
    expect(page.text()).toContain('Could not load messages. Server error (500)');
});

test("a chat the viewer can't read asks for access instead of showing it", async () => {
    permissions.data = { canRead: false, canWrite: false };
    const page = await open('/me@test.eigen.is/default/c1');
    expect(page.text()).toContain('You need access');
    expect(page.text()).not.toContain('Morning all');
});

// The room's message box, named by its placeholder.
async function messageInput() {
    const box = await messageBox();
    if (box.view.dom.getAttribute('aria-label') !== 'Message General') throw new Error('the chat has no message box');
    return box;
}

test('a readable chat shows its messages, and Enter sends what was typed', async () => {
    const page = await open('/me@test.eigen.is/default/c1');
    expect(page.text()).toContain('Morning all');
    expect(page.text()).toContain('Lunch at noon?');

    const input = await messageInput();
    await typeInBox(input, '  On my way  ');
    await pressInBox(input, 'Enter');
    expect(sent).toEqual(['On my way']);
});

test('a draft stays behind when the user changes room, so Enter sends nothing there', async () => {
    const page = await open('/me@test.eigen.is/default/c1');
    await typeInBox(await messageInput(), 'For General only');

    await page.goToRoom('c2');
    const input = await messageInput();
    expect(shownText(input)).toBe('');
    await pressInBox(input, 'Enter');
    expect(sent).toEqual([]);
});

test('an attachment that comes back after the user left its room stays out of the next room', async () => {
    const page = await open('/me@test.eigen.is/default/c1');
    const backInGeneral = roomAttachments.set;

    await page.goToRoom('c2');
    await act(async () => backInGeneral(['late.png']));
    expect(page.text()).not.toContain('late.png');
});

test('a chat opens with its message box focused, and so does the next room', async () => {
    const page = await open('/me@test.eigen.is/default/c1');
    expect(document.activeElement).toBe((await messageInput()).view.dom);
    await page.goToRoom('c2');
    expect(document.activeElement).toBe((await messageInput()).view.dom);
});

const ROOM = '/me@test.eigen.is/default/c1';
const EMPTY = 'No attachments';
const toggle = () => document.querySelector<HTMLButtonElement>('button[aria-label="Attachments"]');
const clickButton = (label: string) =>
    act(async () => {
        const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
        if (!button) throw new Error(`no ${label} button`);
        button.click();
    });
const fileTiles = () => [...document.querySelectorAll('[role="grid"] .eigen-tile')];
const fileRows = () => [...fileTiles(), ...document.querySelectorAll('[role="grid"] [role="row"].eigen-list-item')];
const fileNames = () => fileRows().map((row) => row.querySelector('.truncate')?.textContent);
const fileRow = (name: string) => {
    const row = fileRows().find((entry) => entry.textContent?.includes(name));
    if (!row) throw new Error(`no row for ${name}`);
    return row;
};
const clickFile = (name: string, init: MouseEventInit = {}) =>
    act(async () => fileRow(name).dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })));
const openFileMenu = (name: string) =>
    act(async () =>
        fileRow(name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 })),
    );
// The name the open preview or dialog carries in its title.
const dialogTitle = () => document.querySelector('[role="dialog"] h2')?.textContent;
const messagesHidden = () => {
    const box = document.querySelector('[aria-label="Message General"]');
    if (!box) throw new Error('the message box is gone');
    return box.closest('.hidden') !== null;
};
// The words in the bar of the open column: its title on a desktop, its back on a phone.
const columnBar = () => document.querySelector('[data-slot="detail-column"] .app-toolbar')?.textContent;
const goBackFromColumn = () =>
    act(async () => {
        const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="detail-column"] button')];
        const back = buttons.find((button) => button.textContent === 'Attachments');
        if (!back) throw new Error('the column has no back');
        back.click();
    });

test('the toggle opens the files beside the messages with the newest first, and closes them', async () => {
    const page = await open(ROOM);
    expect(toggle()?.getAttribute('aria-pressed')).toBe('false');
    expect(fileNames()).toEqual([]);

    await clickButton('Attachments');
    expect(page.search()).toEqual({ view: 'attachments' });
    expect(toggle()?.getAttribute('aria-pressed')).toBe('true');
    expect(columnBar()).toBe('Attachments');
    // Two columns side by side, each with its own bar, as in Drive.
    expect(document.querySelectorAll('.app-main [data-slot="detail-column"]').length).toBe(0);
    expect(fileNames()).toEqual(['beach.png', 'attic.png']);
    // The column is too narrow for a date column to sort by, so its menu sorts, in the list too.
    expect(document.querySelectorAll('[data-slot="detail-column"] button[aria-label="View options"]').length).toBe(1);
    expect(messagesHidden()).toBe(false);

    await clickButton('Attachments');
    expect(page.search()).toEqual({});
    expect(fileNames()).toEqual([]);
});

test('the files show as a grid until the viewer picks the list, which leaves the view of Drive alone', async () => {
    // A guest has no settings on the server, so the pick stays in this browser.
    guest.value = true;
    await open(`${ROOM}?view=attachments`);
    expect(fileTiles()).toHaveLength(2);
    const options = document.querySelector<HTMLElement>('button[aria-label="View options"]');
    if (!options) throw new Error('no View options button');
    await pressTrigger(options);
    await clickRow('List');
    // The pick shows once the setting's write has started, a task or more after the click.
    await waitUntil(() => fileTiles().length === 0, 'the files to show as a list');
    expect(fileNames()).toEqual(['beach.png', 'attic.png']);
    expect(Object.keys(window.localStorage).filter((key) => key.startsWith('eigen-drive-view'))).toEqual([]);
});

test('a link opens a room on its files, and closing them leaves its messages', async () => {
    const page = await open(`${ROOM}?view=attachments`);
    expect(fileNames()).toEqual(['beach.png', 'attic.png']);
    await clickButton('Close');
    expect(page.path()).toBe(ROOM);
    expect(page.search()).toEqual({});
    expect(fileNames()).toEqual([]);
});

test('a view the room does not know opens its messages', async () => {
    await open(`${ROOM}?view=members`);
    expect(toggle()?.getAttribute('aria-pressed')).toBe('false');
    expect(columnBar()).toBeUndefined();
});

test.each([
    { screen: 'a desktop', viewport: DESKTOP, close: () => clickButton('Attachments') },
    { screen: 'a phone', viewport: PHONE, close: goBackFromColumn },
])('on $screen a draft and the files staged with it survive a look at the attachments', async ({ viewport, close }) => {
    window.happyDOM.setViewport(viewport);
    const page = await open(ROOM);
    const box = await messageInput();
    await typeInBox(box, 'Half a thought');
    const clipboardData = { files: [new File(['pixels'], 'staged.png', { type: 'image/png' })], types: ['Files'] };
    await act(async () => {
        const paste = new Event('paste', { bubbles: true, cancelable: true });
        box.view.dom.dispatchEvent(Object.assign(paste, { clipboardData }));
    });
    expect(page.text()).toContain('staged.png');

    await clickButton('Attachments');
    await close();
    expect(fileNames()).toEqual([]);
    expect(shownText(await messageInput())).toBe('Half a thought');
    expect(page.text()).toContain('staged.png');
});

test('while the files load the room claims no empty list', async () => {
    media.data = undefined;
    media.isPending = true;
    const page = await open(`${ROOM}?view=attachments`);
    expect(page.text()).not.toContain(EMPTY);
    await unmount();
    media.data = [];
    media.isPending = false;
    expect((await open(`${ROOM}?view=attachments`)).text()).toContain(EMPTY);
});

test('files whose folder could not be read say so, and do not load on without end', async () => {
    Object.assign(media, { data: undefined, isPending: true });
    Object.assign(roomState, { mediaFolderId: null, filesError: broken });
    const page = await open(`${ROOM}?view=attachments`);
    expect(page.text()).toContain('Could not load files. Server error (500)');
});

test.each([{ way: 'a second click' }, { way: 'Enter', key: 'Enter' }, { way: 'Space', key: ' ' }])(
    'a click selects a file as in Drive, $way opens its preview, and the arrows page through the list',
    async ({ key }) => {
        await open(`${ROOM}?view=attachments`);
        await clickFile('beach.png');
        expect(dialogTitle()).toBeUndefined();
        if (key) {
            await act(async () => document.querySelector<HTMLElement>('[role="grid"]')?.focus());
            await pressKeyAtFocus(key);
        } else {
            await clickFile('beach.png');
        }
        expect(dialogTitle()).toBe('beach.png');
        await pressKeyAtFocus('ArrowRight');
        expect(dialogTitle()).toBe('attic.png');
    },
);

test('beside the open files the message box keeps the keyboard, and a click in the messages does not hand it to them', async () => {
    await open(`${ROOM}?view=attachments`);
    const box = await messageInput();
    await typeInBox(box, 'Half a thought');
    expect(document.activeElement === box.view.dom).toBe(true);
    // What a click on something that takes no focus does. A list that takes the focus back does so a task later.
    await act(async () => box.view.dom.blur());
    await nextTask();
    expect(document.activeElement === document.body).toBe(true);
});

test('a file offers a preview, a download and a copy to Drive, and nothing that changes it', async () => {
    await open(`${ROOM}?view=attachments`);
    await openFileMenu('beach.png');
    expect(menuRows()).toEqual(['Quick preview', 'Show in chat', '—', 'Download', 'Save to Drive…']);
    await clickRow('Save to Drive…');
    expect(dialogTitle()).toBe('Save to Drive');
});

const flashing = () =>
    [...document.querySelectorAll('.eigen-search-fade')].map((mark) => mark.parentElement?.textContent);

test.each([
    { screen: 'a desktop, beside the files', viewport: DESKTOP, filesAfter: ['beach.png', 'attic.png'] },
    { screen: 'a phone, whose files close', viewport: PHONE, filesAfter: [] },
])('Show in chat shows the message a file came with on $screen', async ({ viewport, filesAfter }) => {
    window.happyDOM.setViewport(viewport);
    await open(ROOM);
    await clickButton('Attachments');
    await openFileMenu('beach.png');
    await clickRow('Show in chat');
    expect(flashing()).toEqual([]);
    if (viewport === PHONE) await clickButton('Attachments');

    await openFileMenu('attic.png');
    await clickRow('Show in chat');
    expect(flashing()).toHaveLength(1);
    expect(flashing()[0]).toContain('Morning all');
    expect(fileNames()).toEqual([...filesAfter]);
    expect(messagesHidden()).toBe(false);
});

test.each([
    { screen: 'beside the messages', viewport: DESKTOP, shown: 1 },
    { screen: 'on a phone, where the files cover them,', viewport: PHONE, shown: 0 },
])('a click on a file $screen shows $shown messages and leaves the files open', async ({ viewport, shown }) => {
    window.happyDOM.setViewport(viewport);
    await open(`${ROOM}?view=attachments`);
    await clickFile('attic.png');
    expect(flashing()).toHaveLength(shown);
    expect(fileNames()).toEqual(['beach.png', 'attic.png']);
    expect(dialogTitle()).toBeUndefined();
});

test('several files are saved or downloaded together, and have no preview', async () => {
    await open(`${ROOM}?view=attachments`);
    await clickFile('attic.png', { metaKey: true });
    await clickFile('beach.png', { metaKey: true });
    await openFileMenu('beach.png');
    expect(menuRows()).toEqual(['Download 2 items', 'Save 2 files to Drive…']);
    await clickRow('Download 2 items');
    expect(zipped).toEqual([['beach.png', 'attic.png']]);
    await openFileMenu('beach.png');
    await clickRow('Save 2 files to Drive…');
    expect(dialogTitle()).toBe('Save 2 files to Drive');
});

test('a switch to another room opens on its messages', async () => {
    const page = await open(`${ROOM}?view=attachments`);
    await page.goToRoom('c2');
    expect(page.search()).toEqual({});
    expect(fileNames()).toEqual([]);
});

test('on a phone the files take the whole screen, and the back in their bar shows the messages again', async () => {
    window.happyDOM.setViewport(PHONE);
    await open(ROOM);
    await clickButton('Attachments');
    expect(fileNames()).toEqual(['beach.png', 'attic.png']);
    expect(messagesHidden()).toBe(true);
    expect(columnBar()).toBe('Attachments');
    expect(document.querySelectorAll('[data-slot="detail-column"] button[aria-label="View options"]').length).toBe(1);

    await goBackFromColumn();
    expect(fileNames()).toEqual([]);
    expect(messagesHidden()).toBe(false);
});

test("the storage warning is about Drive's storage", async () => {
    await open('/me@test.eigen.is/default/c1');
    const bar = present(document.querySelector('[role="progressbar"]'), 'the storage bar');
    expect(bar.closest('button')?.textContent).toBe('Storage450.00 MB / 500.00 MB');
});
