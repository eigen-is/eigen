// The Docs editor's Insert link and Edit link dialog, with the fields and words of the sheet's link dialog. It links the
// selected text to a web page, or at a bare caret inserts what Display text holds as a new link. Selected text keeps
// its formatting, so its box only shows it. The editor opens it from the toolbar, Insert and a link's right-click menu
// on a range: linkDialogTarget widens the selection to a link it lies in, so the dialog edits that link whole.

import { getMarkRange } from '@tiptap/core';
import type { Editor } from '@tiptap/react';
import { webLinkHref } from '@workspace/lib/validation';
import type { DialogProps } from '@workspace/ui/components/form-dialog';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { LinkAddressField, LinkTextField } from '@workspace/ui/components/link-fields';
import { useState } from 'react';

export type DocLink = { from: number; to: number; href: string };

// href is the link being edited, or empty for a new one. The selection stays as it is until Apply.
export type LinkDialogTarget = DocLink & { editor: Editor };

// The whole link around a position, its two ends included.
export function linkAt(editor: Editor, pos: number): DocLink | null {
    const { doc, schema } = editor.state;
    const type = schema.marks['link'];
    const range = type && getMarkRange(doc.resolve(pos), type);
    const href = range && doc.nodeAt(range.from)?.marks.find((mark) => mark.type === type)?.attrs['href'];
    return href ? { ...range, href } : null;
}

export function linkDialogTarget(editor: Editor): LinkDialogTarget {
    const { from, to } = editor.state.selection;
    const link = linkAt(editor, from);
    if (link && link.to >= to) return { editor, ...link };
    const { href = '' } = editor.getAttributes('link');
    return { editor, from, to, href };
}

export function LinkDialog({ open, onOpenChange, onCloseAutoFocus, ...target }: DialogProps & LinkDialogTarget) {
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={target.href ? 'Edit link' : 'Insert link'}
            onCloseAutoFocus={onCloseAutoFocus}
        >
            <LinkForm {...target} />
        </FormDialog>
    );
}

function LinkForm({ editor, from, to, href }: LinkDialogTarget) {
    const atCaret = from === to;
    const [initialText] = useState(() => editor.state.doc.textBetween(from, to, ' '));
    const [text, setText] = useState(initialText);
    const [address, setAddress] = useState(href);
    const linkHref = webLinkHref(address);

    return (
        <FormDialogForm
            submitLabel="Apply"
            changed={text !== initialText || address !== href}
            onSubmit={() => {
                if (linkHref == null) return false;
                // The caret ends after the link, as a selection left on it would be replaced by the next key.
                if (atCaret) {
                    const link = { type: 'link', attrs: { href: linkHref } };
                    editor
                        .chain()
                        .focus()
                        .insertContentAt(from, { type: 'text', text: text || linkHref, marks: [link] })
                        .run();
                } else {
                    editor
                        .chain()
                        .focus()
                        .setTextSelection({ from, to })
                        .setLink({ href: linkHref })
                        .setTextSelection(to)
                        .run();
                }
            }}
        >
            <LinkTextField value={text} onValueChange={setText} disabled={!atCaret} />
            <LinkAddressField value={address} onValueChange={setAddress} />
        </FormDialogForm>
    );
}
