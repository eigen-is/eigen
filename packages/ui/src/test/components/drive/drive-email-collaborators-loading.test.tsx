// The first Email collaborators dialog of a visit opens before its message editor has loaded. The subject has the focus
// and takes typing meanwhile, and the editor arrives with the signature, taking neither the text nor the focus.
import { afterAll, expect, mock, test } from 'bun:test';
import { DRIVE_MIME_DOC } from '@workspace/lib/types/drive';
import type { ComponentProps } from 'react';
import { drivePath } from '../../drive-path';
import { field, type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realSpace = { ...(await import('@workspace/lib/space')) };
const realEditor = { ...(await import('../../../components/editor/light-editor')) };
const settings = { data: { email: { signatures: [{ html: '<p>Reinder</p>' }] } }, isLoading: false };
mock.module('@workspace/lib/space', () => ({ ...realSpace, useSpaceSettings: () => settings }));
// A module can't be held while it loads, so the editor waits in its place.
const editorLoads = Promise.withResolvers<void>();
mock.module('../../../components/editor/light-editor', () => ({
    ...realEditor,
    LightEditor: (props: ComponentProps<typeof realEditor.LightEditor>) => {
        use(editorLoads.promise);
        const shown = realEditor.LightEditor(props);
        // A slow render, so React pauses before the toolbar and Tiptap throws the editor away in between.
        const start = performance.now();
        while (performance.now() - start < 20);
        return shown;
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/space', () => realSpace);
    mock.module('../../../components/editor/light-editor', () => realEditor);
});

const { use } = await import('react');
const { DriveEmailCollaborators } = await import('../../../components/drive/drive-email-collaborators');

const editor = () => document.querySelector('[role="dialog"] .ProseMirror');

function selectionOf(selector: string) {
    const input = document.querySelector<HTMLInputElement>(selector);
    return [input?.selectionStart, input?.selectionEnd];
}

function nextChange(holds: () => boolean): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const observer = new MutationObserver(() => {
        if (!holds()) return;
        observer.disconnect();
        resolve();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return promise;
}

test('a subject typed before the editor has loaded stays, and the signature is there once it has', async () => {
    await renderInDocument(
        <DriveEmailCollaborators
            path={drivePath({ id: 'notes', name: 'Notes.eigendoc', mimeType: DRIVE_MIME_DOC })}
            open
            onOpenChange={() => {}}
        />,
    );
    const subject = field('Subject');
    expect(editor() === null).toBe(true);
    expect(document.activeElement === subject).toBe(true);
    // Not selected, or the first key would replace the file's name.
    expect(selectionOf('#email-subject')).toEqual(['Notes'.length, 'Notes'.length]);
    await type(subject, 'Notes for Monday');

    // Outside act, as in a browser: React then holds the loaded editor back for a moment, in which Tiptap throws the
    // editor it made away and makes another.
    const settled = nextChange(() => editor() !== null || document.querySelector('[role="dialog"]') === null);
    editorLoads.resolve();
    await settled;
    expect(editor()?.textContent).toBe('Reinder');
    expect(document.querySelector<HTMLInputElement>('#email-subject')?.value).toBe('Notes for Monday');
    expect(document.activeElement === subject).toBe(true);
});
