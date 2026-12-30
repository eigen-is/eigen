// A text file saves only what changed, against the version it was opened at, in its own line endings: a save sends
// that version's etag, and the next save the one the server answered. A file someone else changed meanwhile opens the
// conflict dialog instead of being overwritten, and its Overwrite ends where the save that met it would have. Save
// closes the editor, Mod+S keeps it open, and neither runs behind a dialog. Unsaved edits, or a save in flight, ask
// "Discard changes?" before Cancel, Back, a sidebar link or a closed tab drops them; Keep editing puts the caret back.
import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';
import type { EditorSaveResult } from '@workspace/lib/types/file-kinds';
import { drivePath } from '@workspace/ui/test/drive-path';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

type SaveParams = { content: string; expectedEtag: string; force?: boolean };

// The server behind the save: what it was sent, the answers it gives in turn, and a hold that keeps every save in
// flight until the test releases it.
const server: { sent: SaveParams[]; answers: (EditorSaveResult | Error)[]; held?: Promise<void> } = {
    sent: [],
    answers: [],
};
async function serverSave(params: SaveParams): Promise<EditorSaveResult> {
    server.sent.push(params);
    await server.held;
    const answer = server.answers.shift() ?? { conflict: false, etag: '"saved"' };
    if (answer instanceof Error) throw answer;
    return answer;
}
function holdSaves() {
    const { promise, resolve } = Promise.withResolvers<void>();
    server.held = promise;
    return async () => {
        await act(async () => resolve());
    };
}
const { useMutation } = await import('@tanstack/react-query');
// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realEditor = { ...(await import('@workspace/lib/editor')) };
mock.module('@workspace/lib/editor', () => ({
    ...realEditor,
    useFileSave: () => useMutation({ mutationFn: serverSave }),
}));
afterAll(() => {
    mock.module('@workspace/lib/editor', () => realEditor);
});

const { act, createElement } = await import('react');
const { EditorView } = await import('@codemirror/view');
const { createBrowserHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } = await import(
    '@tanstack/react-router'
);
const { CodeEditor } = await import('../../../components/editor/code-editor');

let unmount = async () => {};
afterEach(async () => {
    server.sent = [];
    server.answers = [];
    server.held = undefined;
    await unmount();
});

async function openEditor(content = 'first draft') {
    const done = mock(() => {});
    const reload = mock(() => {});
    const rootRoute = createRootRoute({ component: Outlet });
    const recent = createRoute({ getParentRoute: () => rootRoute, path: '/recent', component: () => 'Recent files' });
    const edit = createRoute({
        getParentRoute: () => rootRoute,
        path: '/edit',
        component: () =>
            createElement(CodeEditor, {
                content,
                etag: '"opened"',
                path: drivePath({ name: 'notes.txt', mimeType: 'text/plain' }),
                onBack: () => router.navigate({ to: '/recent' }),
                onDone: done,
                onReload: reload,
            }),
    });
    window.history.replaceState(null, '', '/edit');
    const router = createRouter({ routeTree: rootRoute.addChildren([edit, recent]), history: createBrowserHistory() });
    await router.load();
    ({ unmount } = await renderInDocument(createElement(RouterProvider, { router })));

    const text = () => document.querySelector<HTMLElement>('.cm-content');
    const codeMirror = () => {
        const dom = document.querySelector<HTMLElement>('.cm-editor');
        const view = dom && EditorView.findFromDOM(dom);
        if (!view) throw new Error('the editor drew no CodeMirror view');
        return view;
    };
    const type = async (insert = 'more ') => {
        await act(async () => codeMirror().dispatch({ changes: { from: 0, insert } }));
    };
    const pressEnterAtEnd = async () => {
        const view = codeMirror();
        await act(async () => {
            view.dispatch({ selection: { anchor: view.state.doc.length } });
            view.contentDOM.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }),
            );
        });
    };
    const button = (name: string) => {
        const found = [...document.querySelectorAll('button')].find(
            (b) => b.textContent === name || b.getAttribute('aria-label') === name,
        );
        if (!found) throw new Error(`no ${name} button`);
        return found;
    };
    // A press focuses the button unless its mousedown is prevented, as in a browser.
    const click = async (name: string) => {
        await act(async () => {
            const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
            if (button(name).dispatchEvent(press)) button(name).focus();
            button(name).click();
        });
        // Radix gives the focus back to the page from the next task on.
        await act(() => new Promise((resolve) => setTimeout(resolve)));
    };
    const pressModS = async () => {
        await act(async () => {
            (document.activeElement ?? document.body).dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 's',
                    code: 'KeyS',
                    ctrlKey: true,
                    bubbles: true,
                    cancelable: true,
                }),
            );
        });
    };
    const leaveForRecent = async () => {
        await act(async () => {
            router.navigate({ to: '/recent' });
        });
    };
    const unload = () => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
    };
    const at = () => router.state.location.pathname;
    return { done, reload, text, type, pressEnterAtEnd, click, pressModS, leaveForRecent, unload, at };
}

const asking = () => document.body.textContent?.includes('Discard changes?') ?? false;
const inConflict = () => document.body.textContent?.includes('File conflict') ?? false;

test('Save on a clean file closes it and sends nothing', async () => {
    const editor = await openEditor();
    await editor.click('Save');
    expect(editor.done).toHaveBeenCalledTimes(1);
    expect(server.sent).toEqual([]);
});

test('Mod+S saves against the opened version and stays, and the next save sends the answered etag', async () => {
    const editor = await openEditor();
    await editor.type();
    await editor.pressModS();
    await editor.type('even ');
    await editor.click('Save');
    expect(server.sent).toEqual([
        { content: 'more first draft', expectedEtag: '"opened"', force: false },
        { content: 'even more first draft', expectedEtag: '"saved"', force: false },
    ]);
    expect(editor.done).toHaveBeenCalledTimes(1);
});

test.each([
    ['a CRLF file keeps CRLF', 'one\r\ntwo\r\n', 'xone\r\ntwo\r\n'],
    ['a file of lone CRs keeps them', 'one\rtwo\r', 'xone\rtwo\r'],
    ['a log keeps LF, though its progress bar left more CRs', '10%\r20%\r30%\ndone\r', 'x10%\n20%\n30%\ndone\n'],
    ['one CRLF line in an LF file becomes LF', 'one\r\ntwo\nthree\n', 'xone\ntwo\nthree\n'],
    ['one LF line in a CRLF file becomes CRLF', 'one\r\ntwo\r\nthree\n', 'xone\r\ntwo\r\nthree\r\n'],
])('%s when one typed character is saved', async (_, opened, saved) => {
    const editor = await openEditor(opened);
    await editor.type('x');
    await editor.click('Save');
    expect(server.sent.map(({ content }) => content)).toEqual([saved]);
});

test.each([
    ['a tab-indented file continues with a tab', 'one\n\ttwo', 'one\n\ttwo\n\t'],
    [
        'a space-indented file stays on spaces, though one line starts with a tab',
        '    one\n\ttwo\n    three',
        '    one\n\ttwo\n    three\n    ',
    ],
    [
        'a comment block whose lines start with one space leaves a tab-indented file on tabs',
        '/*\n * one\n * two\n */\n\tthree',
        '/*\n * one\n * two\n */\n\tthree\n\t',
    ],
])('Enter: %s', async (_, opened, saved) => {
    const editor = await openEditor(opened);
    await editor.pressEnterAtEnd();
    await editor.click('Save');
    expect(server.sent.map(({ content }) => content)).toEqual([saved]);
});

test('Undo and Redo keep the caret in the text', async () => {
    const editor = await openEditor();
    await editor.type();
    await editor.click('Undo');
    expect(editor.text()?.textContent).toBe('first draft');
    expect(document.activeElement === editor.text()).toBe(true);
    await editor.click('Redo');
    expect(editor.text()?.textContent).toBe('more first draft');
    expect(document.activeElement === editor.text()).toBe(true);
});

test('a byte order mark stays first, so text typed at the start lands after it', async () => {
    const editor = await openEditor('\uFEFFone\r\n');
    await editor.type('x');
    await editor.click('Save');
    expect(server.sent.map(({ content }) => content)).toEqual(['\uFEFFxone\r\n']);
});

test('a conflict on Save keeps the edits, and Overwrite forces them through, then closes as Save would', async () => {
    server.answers.push({ conflict: true, currentEtag: '"theirs"' });
    const editor = await openEditor();
    await editor.type();
    await editor.click('Save');
    expect(inConflict()).toBe(true);
    expect(editor.done).not.toHaveBeenCalled();
    expect(editor.unload()).toBe(true);

    await editor.click('Overwrite');
    expect(server.sent[1]).toEqual({ content: 'more first draft', expectedEtag: '"opened"', force: true });
    expect(editor.done).toHaveBeenCalledTimes(1);
});

test("Download your version saves the typed text in the file's own bytes, and only then closes the editor", async () => {
    server.answers.push({ conflict: true, currentEtag: '"theirs"' });
    const editor = await openEditor('\uFEFFone\r\ntwo\r\n');
    await editor.type('my ');
    await editor.click('Save');
    const saved: { blob: Blob; closed: boolean }[] = [];
    const createObjectURL = spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
        if (blob instanceof Blob) saved.push({ blob, closed: editor.reload.mock.calls.length > 0 });
        return 'blob:http://localhost:3000/notes';
    });
    // happy-dom would follow the link and leave the page.
    const follow = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
        await editor.click('Download your version');
    } finally {
        follow.mockRestore();
        createObjectURL.mockRestore();
    }
    // As bytes, since Blob.text() drops the byte order mark.
    const bytes = await Promise.all(saved.map(async ({ blob }) => Buffer.from(await blob.arrayBuffer()).toString()));
    expect(bytes).toEqual(['\uFEFFmy one\r\ntwo\r\n']);
    expect(saved.map(({ closed }) => closed)).toEqual([false]);
    expect(editor.reload).toHaveBeenCalledTimes(1);
    expect(server.sent).toHaveLength(1);
});

test('Overwrite after a Mod+S conflict keeps the editor open', async () => {
    server.answers.push({ conflict: true, currentEtag: '"theirs"' });
    const editor = await openEditor();
    await editor.type();
    await editor.pressModS();
    expect(inConflict()).toBe(true);
    await editor.click('Overwrite');
    expect(server.sent).toHaveLength(2);
    expect(editor.done).not.toHaveBeenCalled();
    expect(editor.unload()).toBe(false);
});

test('Mod+S saves nothing while a dialog is open', async () => {
    server.answers.push({ conflict: true, currentEtag: '"theirs"' });
    const editor = await openEditor();
    await editor.type();
    await editor.pressModS();
    expect(inConflict()).toBe(true);
    await editor.pressModS();
    expect(server.sent).toHaveLength(1);
});

test('a save that fails stays unsaved, and the next one sends it again', async () => {
    server.answers.push(new Error('offline'));
    const editor = await openEditor();
    await editor.type();
    await editor.click('Save');
    expect(editor.done).not.toHaveBeenCalled();
    expect(editor.unload()).toBe(true);
    await editor.click('Save');
    expect(server.sent).toHaveLength(2);
    expect(editor.done).toHaveBeenCalledTimes(1);
});

test('Cancel on a clean file closes at once', async () => {
    const editor = await openEditor();
    await editor.click('Cancel');
    expect(editor.done).toHaveBeenCalledTimes(1);
    expect(asking()).toBe(false);
});

test('Cancel on unsaved edits asks, Keep editing puts the caret back in the text, and Discard closes', async () => {
    const editor = await openEditor();
    await editor.type();
    await editor.click('Cancel');
    expect(asking()).toBe(true);
    await editor.click('Keep editing');
    expect(asking()).toBe(false);
    expect(document.activeElement).toBe(editor.text());
    expect(editor.done).not.toHaveBeenCalled();

    await editor.click('Cancel');
    await editor.click('Discard');
    expect(editor.done).toHaveBeenCalledTimes(1);
});

test('Cancel while a save is in flight asks, since that save may still fail', async () => {
    const editor = await openEditor();
    const release = holdSaves();
    await editor.type();
    await editor.click('Save');
    await editor.click('Cancel');
    expect(asking()).toBe(true);
    expect(editor.done).not.toHaveBeenCalled();
    await release();
});

test('a clean file leaves for a sidebar link at once', async () => {
    const editor = await openEditor();
    expect(editor.unload()).toBe(false);
    await editor.leaveForRecent();
    expect(editor.at()).toBe('/recent');
});

test('unsaved edits ask before a sidebar link leaves, and Keep editing keeps them', async () => {
    const editor = await openEditor();
    await editor.type();
    await editor.leaveForRecent();
    expect(editor.at()).toBe('/edit');
    expect(asking()).toBe(true);
    expect(document.body.textContent).toContain('What you changed is not saved.');

    await editor.click('Keep editing');
    expect(editor.at()).toBe('/edit');
    expect(editor.text()?.textContent).toBe('more first draft');

    await editor.leaveForRecent();
    await editor.click('Discard');
    expect(editor.at()).toBe('/recent');
});

test('Back with unsaved edits asks once, then leaves', async () => {
    const editor = await openEditor();
    await editor.type();
    await editor.click('Files');
    expect(editor.at()).toBe('/edit');
    await editor.click('Discard');
    expect(editor.at()).toBe('/recent');
    expect(asking()).toBe(false);
});

test('the tab asks before it unloads while the file is unsaved, and not after a save', async () => {
    const editor = await openEditor();
    await editor.type();
    expect(editor.unload()).toBe(true);
    await editor.pressModS();
    expect(editor.unload()).toBe(false);
});

test('typing during a save keeps the file unsaved, so leaving still asks', async () => {
    const editor = await openEditor();
    const release = holdSaves();
    await editor.type();
    await editor.click('Save');
    await editor.type();
    await release();
    expect(editor.done).not.toHaveBeenCalled();
    expect(editor.unload()).toBe(true);
    await editor.leaveForRecent();
    expect(editor.at()).toBe('/edit');
    expect(asking()).toBe(true);
});

test('Mod+S while a save is in flight sends nothing, so your own save never meets a conflict with itself', async () => {
    const editor = await openEditor();
    const release = holdSaves();
    await editor.type();
    await editor.pressModS();
    await editor.type('even ');
    await editor.pressModS();
    await release();
    expect(server.sent.map(({ content }) => content)).toEqual(['more first draft']);
});

test('leaving while a save is in flight asks, since that save may still fail', async () => {
    const editor = await openEditor();
    const release = holdSaves();
    await editor.type();
    await editor.click('Save');
    await editor.leaveForRecent();
    expect(editor.at()).not.toBe('/recent');
    expect(asking()).toBe(true);
    await release();
});
