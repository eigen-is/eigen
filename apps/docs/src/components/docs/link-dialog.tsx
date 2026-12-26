// The Docs editor's Insert link and Edit link dialog, with the fields and words of the sheet's link dialog. It links the
// selected text to a web page, or at a bare caret inserts what Display text holds as a new link. Selected text keeps
// its formatting, so its box only shows it. The editor component draws it, and useLinkDialog says what it is about and
// writes the link.

import { webLinkHref } from '@workspace/lib/validation';
import type { DialogProps } from '@workspace/ui/components/form-dialog';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { LinkAddressField, LinkTextField } from '@workspace/ui/components/link-fields';
import { useState } from 'react';

type LinkFormProps = {
    // The link being edited, or empty for a new one.
    href: string;
    atCaret: boolean;
    text: string;
    // False when the link could not be written, which keeps the dialog open.
    onApply: (href: string, text: string) => false | undefined;
};

export type LinkDialogProps = DialogProps & LinkFormProps;

export function LinkDialog({ open, onOpenChange, onCloseAutoFocus, ...link }: LinkDialogProps) {
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={link.href ? 'Edit link' : 'Insert link'}
            onCloseAutoFocus={onCloseAutoFocus}
        >
            <LinkForm {...link} />
        </FormDialog>
    );
}

function LinkForm({ href, atCaret, text: initialText, onApply }: LinkFormProps) {
    const [text, setText] = useState(initialText);
    const [address, setAddress] = useState(href);
    const linkHref = webLinkHref(address);

    return (
        <FormDialogForm
            submitLabel="Apply"
            changed={text !== initialText || address !== href}
            onSubmit={() => (linkHref == null ? false : onApply(linkHref, text))}
        >
            <LinkTextField value={text} onValueChange={setText} disabled={!atCaret} />
            <LinkAddressField value={address} onValueChange={setAddress} />
        </FormDialogForm>
    );
}
