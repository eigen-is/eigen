// A jump in the browser's history from one text file to another opens the second file's own page: its preview first,
// and its own text on Edit, never the first file's text at the second file's address. Unsaved text asks before the jump
// goes on.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { drivePath } from '@workspace/ui/test/drive-path';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom().happyDOM.setViewport({ width: 1440, height: 900 });

const OWNER = 'edithistoryowner'.padEnd(32, '0');
const session = { user: { id: OWNER, email: 'me@test.eigen.is', name: 'Me' } };
const root = { data: drivePath({ id: 'root', name: 'My Drive', type: 'folder', mimeType: 'inode/directory' }) };
const noPath = { data: null, isSuccess: true };
const permissions = { data: { canWrite: true } };

// What each hook answers for a file, all of it loaded: one object per hook and file, so effects see stable data.
const loadedFile = (id: string) => {
    const path = drivePath({ id, ownerId: OWNER, name: `${id}.txt`, mimeType: 'text/plain' });
    return {
        path: { data: path, isSuccess: true },
        breadcrumb: { data: [path] },
        content: { data: { content: `${id} text`, etag: `"${id}"` }, isLoading: false, error: null },
        preview: { data: { body: `<p>${id} preview</p>` }, isError: false },
    };
};
const files = new Map(['alpha', 'bravo'].map((id) => [id, loadedFile(id)] as const));

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realEditor = { ...(await import('@workspace/lib/editor')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useRootFolder: () => root,
    useCheckPermissions: () => permissions,
    usePathInfo: (_ownerId: string, _mountId: string, id: string) => files.get(id)?.path ?? noPath,
    useBreadcrumb: (_ownerId: string, _mountId: string, id: string) => files.get(id)?.breadcrumb,
    useTextPreview: (_ownerId: string, _mountId: string, id: string) => files.get(id)?.preview,
}));
mock.module('@workspace/lib/editor', () => ({
    ...realEditor,
    useFileContent: (_ownerId: string, _mountId: string, id: string) => files.get(id)?.content,
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/editor', () => realEditor);
});

const { act } = await import('react');
const { EditorView } = await import('@codemirror/view');
const { createBrowserHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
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

const address = (id: string) => `/edit/${OWNER}/default/${id}`;
const pageText = () => document.body.textContent ?? '';
const asking = () => pageText().includes('Discard changes?');
const editor = () => document.querySelector<HTMLElement>('.cm-content');
const editorText = () => editor()?.textContent;

let close = async () => {};
afterEach(() => close());

async function click(label: string) {
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === label);
    if (!button) throw new Error(`no ${label} button`);
    await act(async () => button.click());
}

async function clickEdit() {
    await click('Edit');
    // The editor loads on first use.
    await waitUntil(() => editor() !== null, 'the code editor');
}

// Opens alpha, then bravo and its editor. A browser history, as a memory history's back never asks a blocker.
async function editBravo() {
    window.history.replaceState(null, '', address('alpha'));
    const history = createBrowserHistory();
    const router = createRouter({ routeTree, history, context: { auth } });
    await router.load();
    const { unmount } = await renderInDocument(
        <UploadProvider>
            <PreviewProvider>
                <CommandPaletteProvider>
                    <RouterProvider router={router} />
                </CommandPaletteProvider>
            </PreviewProvider>
        </UploadProvider>,
    );
    close = async () => {
        await unmount();
        history.destroy();
    };
    // The router resolves a location once its page is drawn.
    const arrive = (id: string) =>
        waitUntil(() => router.state.resolvedLocation?.pathname === address(id), `the page of ${id}`);
    await act(async () => history.push(address('bravo')));
    await arrive('bravo');
    await clickEdit();
    expect(editorText()).toBe('bravo text');
    return {
        arrive,
        at: () => router.state.location.pathname,
        back: () => act(async () => window.history.back()),
    };
}

async function expectAlphaOpensItsOwnText() {
    expect(editorText()).toBeUndefined();
    expect(pageText()).toContain('alpha preview');
    await clickEdit();
    expect(editorText()).toBe('alpha text');
}

test('back from the editor of one file opens the other in view mode, and Edit there opens its own text', async () => {
    const page = await editBravo();
    await page.back();
    await page.arrive('alpha');
    await expectAlphaOpensItsOwnText();
});

test('back with unsaved text asks first: Keep editing stays with the text, Discard opens the other file', async () => {
    const page = await editBravo();
    const content = editor();
    const view = content && EditorView.findFromDOM(content);
    await act(async () => view?.dispatch({ changes: { from: 0, insert: 'unsaved ' } }));

    await page.back();
    await waitUntil(asking, 'the question');
    expect(page.at()).toBe(address('bravo'));
    await click('Keep editing');
    await waitUntil(() => window.location.pathname === address('bravo'), 'the address to return');
    expect(asking()).toBe(false);
    expect(page.at()).toBe(address('bravo'));
    expect(editorText()).toBe('unsaved bravo text');

    await page.back();
    await waitUntil(asking, 'the question again');
    await click('Discard');
    await page.arrive('alpha');
    await expectAlphaOpensItsOwnText();
});
