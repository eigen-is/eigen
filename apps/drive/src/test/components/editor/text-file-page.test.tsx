// Edit on a text file swaps in the code editor with the focus in the text, so typing goes there at once, a .md as
// raw text like a .txt, its frontmatter read as YAML rather than as a heading. A later read that fails leaves the open
// file where it is. A file whose text can't be read, such as one that is not UTF-8, still shows its preview, without
// Edit, and says why when the preview fails too.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { drivePath } from '@workspace/ui/test/drive-path';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

type FileContent = { data?: { content: string; etag: string }; isLoading: boolean; error: Error | null };
type Preview = { data?: { body: string }; isError: boolean };
// One object per hook, as a mocked hook returns, so nothing that depends on it runs again on every render.
const fileContent: FileContent = { isLoading: false, error: null };
const preview: Preview = { isError: false };
const permissions = { data: { canWrite: true } };
const breadcrumb = { data: [] };
const fileSave = { isPending: false, mutate: () => {} };
const auth = { user: { id: 'owner-1', email: 'owner@example.com' } };
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realEditor = { ...(await import('@workspace/lib/editor')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realDriveUi = { ...(await import('@workspace/ui/components/drive')) };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => auth }));
mock.module('@workspace/lib/editor', () => ({
    ...realEditor,
    useFileContent: () => fileContent,
    useFileSave: () => fileSave,
}));
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useCheckPermissions: () => permissions,
    useTextPreview: () => preview,
    useBreadcrumb: () => breadcrumb,
}));
mock.module('@workspace/ui/components/drive', () => ({ ...realDriveUi, useMountLabel: () => 'Drive' }));
afterAll(() => {
    mock.module('@workspace/lib/editor', () => realEditor);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/ui/components/drive', () => realDriveUi);
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement } = await import('react');
const { EditorView } = await import('@codemirror/view');
const { syntaxTree } = await import('@codemirror/language');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { TextFilePage } = await import('../../../components/editor/text-file-page');

let unmount = async () => {};
beforeEach(() => {
    fileContent.data = { content: 'first draft', etag: '"opened"' };
    fileContent.error = null;
    preview.data = { body: '<p>first draft</p>' };
    preview.isError = false;
});
afterEach(() => unmount());

const pageText = () => document.body.textContent;
const editButton = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Edit');

async function openFile(name: string) {
    const path = drivePath({ name, mimeType: 'text/plain' });
    const rootRoute = createRootRoute({
        component: () => createElement(TextFilePage, { path, onClose: () => {} }),
    });
    const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/'] }) });
    await router.load();
    ({ unmount } = await renderInDocument(
        createElement(QueryClientProvider, { client: new QueryClient() }, createElement(RouterProvider, { router })),
    ));
}

async function editFile(name: string) {
    await openFile(name);
    const edit = editButton();
    if (!edit) throw new Error('no Edit button');
    await act(async () => edit.click());
    // The editor loads on first use.
    await waitUntil(() => document.querySelector('.cm-content') !== null, 'the code editor');
}

test('Edit on a text file puts the focus in the code editor', async () => {
    await editFile('notes.txt');
    expect(document.activeElement).toBe(document.querySelector('.cm-content'));
});

test('Edit on a Markdown file opens its raw text, frontmatter included, in the code editor', async () => {
    fileContent.data = { content: '---\ntitle: Notes\n---\n# Notes', etag: '"opened"' };
    await editFile('notes.md');
    const text = document.querySelector('.cm-content');
    expect([...(text?.querySelectorAll('.cm-line') ?? [])].map((line) => line.textContent)).toEqual([
        '---',
        'title: Notes',
        '---',
        '# Notes',
    ]);
    const view = text instanceof HTMLElement ? EditorView.findFromDOM(text) : null;
    const nodes: string[] = [];
    if (view) syntaxTree(view.state).iterate({ enter: (node) => void nodes.push(node.name) });
    expect(nodes).toContain('Frontmatter');
    expect(nodes).not.toContain('SetextHeading2');
});

test('a file that is open keeps its editor when a later read fails', async () => {
    fileContent.error = new Error('offline');
    await editFile('notes.txt');
    expect(document.querySelector('.cm-content')?.textContent).toContain('first draft');
});

test('a file whose text cannot be read still shows its preview, without Edit', async () => {
    fileContent.data = undefined;
    fileContent.error = new Error('File contains invalid UTF-8 encoding');
    await openFile('notes.txt');
    expect(pageText()).toContain('first draft');
    expect(pageText()).not.toContain('invalid UTF-8');
    expect(editButton()?.textContent).toBeUndefined();
});

test('a file whose text and preview both fail says why', async () => {
    fileContent.data = undefined;
    fileContent.error = new Error('File contains invalid UTF-8 encoding');
    preview.data = undefined;
    preview.isError = true;
    await openFile('notes.txt');
    expect(pageText()).toContain('File contains invalid UTF-8 encoding');
});
