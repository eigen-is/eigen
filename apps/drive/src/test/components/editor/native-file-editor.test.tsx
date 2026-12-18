// Edit on a text file swaps in its editor with the focus in the text, so typing goes there at once: the code editor
// for a .txt or source file, the rich editor for a .md. A later read that fails leaves the open file where it is.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { Editor } from '@tiptap/react';
import { drivePath } from '@workspace/ui/test/drive-path';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

type Content = { content: string; etag: string; editMode: 'markdown' | 'code'; frontmatter?: string };
let content: Content = { content: 'first draft', etag: '"opened"', editMode: 'code' };
// One object per hook, as a mocked hook returns, so nothing that depends on it runs again on every render.
const fileContent: { readonly data: Content; isLoading: boolean; error: Error | null } = {
    get data() {
        return content;
    },
    isLoading: false,
    error: null,
};
const permissions = { data: { canWrite: true } };
const preview = { data: { body: '<p>first draft</p>' }, isError: false };
const breadcrumb = { data: [] };
const fileSave = { mutateAsync: async () => ({ conflict: false, etag: '"saved"' }) };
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
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { NativeFileEditor } = await import('../../../components/editor/native-file-editor');

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    fileContent.error = null;
});

async function editFile(name: string) {
    const path = drivePath({ name, mimeType: 'text/plain' });
    const rootRoute = createRootRoute({
        component: () => createElement(NativeFileEditor, { path, onClose: () => {} }),
    });
    const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/'] }) });
    await router.load();
    ({ unmount } = await renderInDocument(
        createElement(QueryClientProvider, { client: new QueryClient() }, createElement(RouterProvider, { router })),
    ));
    const edit = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Edit');
    if (!edit) throw new Error('no Edit button');
    await act(async () => edit.click());
    // The editors load on first use.
    for (let tries = 0; tries < 50 && !document.querySelector('[contenteditable="true"]'); tries++) {
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    // The rich editor takes the focus a task after it mounts.
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
}

test('Edit on a text file puts the focus in the code editor', async () => {
    content = { content: 'first draft', etag: '"opened"', editMode: 'code' };
    await editFile('notes.txt');
    const text = document.querySelector('.cm-content');
    expect(text).not.toBeNull();
    expect(document.activeElement === text).toBe(true);
});

test('Edit on a Markdown file puts the focus in the rich editor', async () => {
    content = { content: '# Notes', etag: '"opened"', editMode: 'markdown' };
    await editFile('notes.md');
    const text = document.querySelector('.ProseMirror');
    expect(text).not.toBeNull();
    expect(document.activeElement === text).toBe(true);
});

test('a file that is open keeps its editor when a later read fails', async () => {
    content = { content: 'first draft', etag: '"opened"', editMode: 'code' };
    fileContent.error = new Error('offline');
    await editFile('notes.txt');
    expect(document.querySelector('.cm-content')?.textContent).toContain('first draft');
});

test('in a Markdown file, text typed after a pasted URL is no part of the link', async () => {
    content = { content: 'first draft', etag: '"opened"', editMode: 'markdown' };
    await editFile('notes.md');
    const editable: (HTMLElement & { editor?: Editor }) | null = document.querySelector('.ProseMirror');
    await act(async () => {
        editable?.editor?.commands.selectAll();
        editable?.editor?.commands.deleteSelection();
        editable?.editor?.view.pasteText('https://eigen.is', new ClipboardEvent('paste'));
        for (const char of '. More') editable?.editor?.view.dispatch(editable.editor.state.tr.insertText(char));
    });
    expect(editable?.querySelector('a')?.textContent).toBe('https://eigen.is');
    expect(editable?.textContent).toBe('https://eigen.is. More');
});

const NEW = 'https://new.example';
test.each([
    ['in a link gives that link the new address', 3, NEW, 'docs', NEW],
    ['in a link and an address it refuses leaves the link', 3, 'javascript:alert(1)', 'docs', 'https://eigen.is'],
    ['after a link puts the address in as a link of its own', 5, NEW, `docs${NEW}`, NEW],
])('in a Markdown file, Link with the caret %s', async (_case, at, address, linked, href) => {
    content = { content: '[docs](https://eigen.is) here', etag: '"opened"', editMode: 'markdown' };
    // Wide enough for the toolbar's buttons, which a narrow window folds into menus.
    const { innerWidth, prompt } = window;
    window.innerWidth = 1400;
    window.prompt = () => address;
    await editFile('notes.md');
    const editable: (HTMLElement & { editor?: Editor }) | null = document.querySelector('.ProseMirror');
    await act(async () => void editable?.editor?.commands.setTextSelection(at));
    await act(async () => document.querySelector<HTMLElement>('button[aria-label="Link"]')?.click());
    Object.assign(window, { innerWidth, prompt });
    // A link left selected would go with the next key.
    expect(editable?.editor?.state.selection.empty).toBe(true);
    const links = [...(editable?.querySelectorAll('a') ?? [])];
    expect(links.map((a) => a.textContent).join('')).toBe(linked);
    expect(links.at(-1)?.getAttribute('href')).toBe(href);
    expect(editable?.textContent).toBe(`${linked} here`);
});
