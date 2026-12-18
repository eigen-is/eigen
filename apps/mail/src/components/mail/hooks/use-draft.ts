// The composer's state for one draft and its auto-save. A save fires a short while after the fields drift from what the
// server has, and once more when the composer closes; a tab closed before that asks first. The prefill of a reply or
// forward counts as saved, so a draft only reaches Drafts once the user changes something. A closed composer leaves no
// copy of its draft in the tab once the last save is in.

import { useQueryClient } from '@tanstack/react-query';
import { useBlocker } from '@tanstack/react-router';
import { AppError, rethrowUntoasted } from '@workspace/lib/api-error';
import { showBlankLines } from '@workspace/lib/html';
import type { MailAccount } from '@workspace/lib/mail';
import { flattenAddresses, mailAccountAddresses, removeEmailDetails, useMailAccount } from '@workspace/lib/mail';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import type {
    AddressObject,
    Attachment,
    AttachmentMeta,
    DraftUpdateOptions,
    EmailDraft,
    NewDraft,
} from '@workspace/lib/types/mail';
import { mailAttachmentName } from '@workspace/lib/types/mail';
import { cleanAddress } from '@workspace/lib/validation';
import { useEffect, useReducer, useRef } from 'react';

const AUTO_SAVE_DEBOUNCE_MS = 2500;

type DraftFields = {
    id?: string;
    from: string;
    to: string;
    cc: string;
    bcc: string;
    subject: string;
    body: string;
    bodyText: string;
    attachments: AttachmentMeta[];
    driveReferences: AttachmentReference[];
    inReplyTo?: string;
    references?: string[] | string;
    repliedToId?: string;
    messageId?: string;
};

type DraftEditableField = 'from' | 'to' | 'cc' | 'bcc' | 'subject' | 'body' | 'bodyText';

type DraftState = {
    fields: DraftFields;
    // Fingerprint of the fields the server actually has. Drift from this triggers an auto-save.
    lastSavedFingerprint: string;
};

type Action =
    | { type: 'set-field'; field: DraftEditableField; value: string }
    | { type: 'add-attachment'; meta: AttachmentMeta }
    | { type: 'add-prefill-attachment'; meta: AttachmentMeta }
    | { type: 'remove-attachment'; index: number }
    | { type: 'add-drive-ref'; ref: AttachmentReference }
    | { type: 'remove-drive-ref'; id: string }
    | { type: 'sync-editor'; html: string; text: string }
    | { type: 'save-completed'; sentFields: DraftFields; saved: EmailDraft };

type UseDraftOptions = {
    email: EmailDraft | null;
    prefillTo?: string;
    // A reply's or forward's quoted body, subject and recipients. They count as saved, so no save fires until an edit.
    prefillDraft?: NewDraft;
    signatureHtml?: string;
    onSave: (draft: NewDraft, options?: DraftUpdateOptions) => Promise<EmailDraft>;
    onDraftIdAssigned?: (id: string) => void;
};

// What a send mails: the draft as the server has it, and the parts the composer showed when Send was pressed.
export type DraftToSend = { draft: NewDraft } & Pick<DraftUpdateOptions, 'keepAttachments'>;

type Draft = {
    state: DraftFields;
    setField: (field: DraftEditableField, value: string) => void;
    addAttachment: (meta: AttachmentMeta) => void;
    addPrefillAttachment: (meta: AttachmentMeta) => void;
    removeAttachment: (index: number) => void;
    addDriveReference: (ref: AttachmentReference) => void;
    removeDriveReference: (id: string) => void;
    markEditorReady: (html: string, text: string) => void;
    isSendable: boolean;
    disableSaves: () => void;
    enableSaves: () => void;
    save: () => Promise<void>;
    flushAndGetDraft: () => Promise<DraftToSend>;
    refreshAttachments: () => Promise<void>;
};

export function useDraft({
    email,
    prefillTo,
    prefillDraft,
    signatureHtml,
    onSave,
    onDraftIdAssigned,
}: UseDraftOptions): Draft {
    const queryClient = useQueryClient();
    const account = useMailAccount();
    const [state, dispatch] = useReducer(draftReducer, undefined, () =>
        savedState(initFields(account, email, prefillTo, prefillDraft, signatureHtml)),
    );

    const inFlightRef = useRef<Promise<EmailDraft> | null>(null);
    const disabledRef = useRef(false);

    // For code after an `await`, such as the timer or the send flush, where the captured closure may be stale.
    const latestRef = useRef({ state, onSave, onDraftIdAssigned });
    latestRef.current = { state, onSave, onDraftIdAssigned };

    const runSave = async (force = false): Promise<void> => {
        // One save at a time, because each needs the answer before it: the draft's id and the uploads it embedded.
        while (inFlightRef.current) await inFlightRef.current.catch(() => {});
        if (disabledRef.current) return;
        const sending = latestRef.current.state;
        if (!force && !hasUnsavedEdit(sending)) return;
        const promise = latestRef.current.onSave(
            fieldsToDraft(sending.fields, account),
            buildSaveOptions(sending.fields),
        );
        inFlightRef.current = promise;
        try {
            const saved = await promise;
            const completed: Action = { type: 'save-completed', sentFields: sending.fields, saved };
            // A closed composer's dispatch does nothing, and its closing save still reads this answer.
            latestRef.current.state = draftReducer(latestRef.current.state, completed);
            dispatch(completed);
            if (!sending.fields.id) latestRef.current.onDraftIdAssigned?.(saved.id);
        } catch (error) {
            // The message left Drafts, say through a send in another tab: every later save gets the same answer.
            if (error instanceof AppError && error.status === 409) disabledRef.current = true;
            throw error;
        } finally {
            inFlightRef.current = null;
        }
    };

    // Saves a short while after the fields drift from the saved fingerprint. Any newer state resets the timer.
    useEffect(() => {
        const timer = setTimeout(() => void runSave().catch(rethrowUntoasted), AUTO_SAVE_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [state]);

    // Closing the composer saves what the debounce has not reached yet, and its id must not reopen the composer. The
    // tab's copy then goes, or the draft would open on it after a colleague saved. A failed save keeps it.
    useEffect(() => {
        return () => {
            latestRef.current.onDraftIdAssigned = undefined;
            runSave().then(() => {
                const { id } = latestRef.current.state.fields;
                if (id) removeEmailDetails(queryClient, account.ownerId, [id]);
            }, rethrowUntoasted);
        };
    }, []);

    // A closed tab runs no closing save, so the browser asks while an edit has not reached the server. An in-app
    // navigation goes at once, since unmounting runs the closing save.
    useBlocker({ shouldBlockFn: () => false, enableBeforeUnload: () => hasUnsavedEdit(latestRef.current.state) });

    // The editor's first output normalizes the seeded body and is no edit, so it becomes the saved state.
    const editorReadyRef = useRef(false);
    const markEditorReady = (html: string, text: string) => {
        if (editorReadyRef.current) return;
        editorReadyRef.current = true;
        dispatch({ type: 'sync-editor', html, text });
    };

    return {
        state: state.fields,
        setField: (field: DraftEditableField, value: string) => dispatch({ type: 'set-field', field, value }),
        addAttachment: (meta: AttachmentMeta) => dispatch({ type: 'add-attachment', meta }),
        addPrefillAttachment: (meta: AttachmentMeta) => dispatch({ type: 'add-prefill-attachment', meta }),
        removeAttachment: (index: number) => dispatch({ type: 'remove-attachment', index }),
        addDriveReference: (ref: AttachmentReference) => dispatch({ type: 'add-drive-ref', ref }),
        removeDriveReference: (id: string) => dispatch({ type: 'remove-drive-ref', id }),
        markEditorReady,
        isSendable: !!state.fields.to.trim(),

        // Called when a send is dispatched, not at flush time, so backing out of "Share before sending?" returns to a
        // draft that still auto-saves.
        disableSaves: () => {
            disabledRef.current = true;
        },

        // A rejected send never left, so the draft is still the user's to edit.
        enableSaves: () => {
            disabledRef.current = false;
        },

        // Sends an edit the server hasn't got yet, and fails when the server refuses it.
        save: () => runSave(),

        // Saves stay enabled: the caller disables them only once it commits to sending.
        flushAndGetDraft: async (): Promise<DraftToSend> => {
            // Read before the save, whose answer drops the chip of a part that is gone: the send must still name that
            // part, or the server mails without it.
            const shown = latestRef.current.state.fields.attachments.map(({ filename, size }) => ({ filename, size }));
            await runSave();
            const { fields } = latestRef.current.state;
            return { draft: fieldsToDraft(fields, account), keepAttachments: fields.id ? shown : undefined };
        },

        // A save's answer lists the parts the server has, so this takes off the chips of those that are gone.
        refreshAttachments: () => runSave(true),
    };
}

function addressObjectToString(addr?: AddressObject): string {
    if (!addr) return '';
    if (addr.text) return addr.text;
    // Reply-all builds AddressObjects with only `value` set, flattened so an RFC 2822 group never shows as `Team <>`.
    return flattenAddresses(addr.value)
        .map(({ name, address }) => (name ? `${name} <${address}>` : address))
        .join(', ');
}

function stringToAddressObject(text: string): AddressObject | undefined {
    if (!text.trim()) return undefined;
    const value = text.split(',').map((part) => {
        const trimmed = part.trim();
        const match = trimmed.match(/^(.*?)\s*<(.+?)>$/);
        if (match) return { name: match[1].trim(), address: match[2].trim() };
        return { name: '', address: trimmed };
    });
    return { value, text };
}

const BLANK_LINE = '<p><br></p>';

// In the account's own spelling, which the From list compares. An alias removed since stays, so nothing goes out from an
// address the user didn't pick.
function writtenFrom(account: MailAccount, from: AddressObject | undefined): string {
    const address = from?.value[0]?.address;
    if (!address) return account.address;
    return mailAccountAddresses(account).find((a) => cleanAddress(a) === cleanAddress(address)) ?? address;
}

function initFields(
    account: MailAccount,
    email: EmailDraft | null,
    prefillTo?: string,
    prefillDraft?: NewDraft,
    signatureHtml?: string,
): DraftFields {
    if (email) {
        // The saved body already holds the signature and quote, so neither is added again.
        return {
            id: email.id,
            from: writtenFrom(account, email.from),
            to: addressObjectToString(email.to),
            cc: addressObjectToString(email.cc),
            bcc: addressObjectToString(email.bcc),
            subject: email.subject,
            body: email.html || email.text || '',
            bodyText: email.text || '',
            attachments: email.attachments.map((a) => ({
                key: `saved-${a.index}-${a.filename ?? ''}-${a.size}`,
                filename: mailAttachmentName(a, a.index),
                size: a.size,
                contentType: a.contentType,
            })),
            driveReferences: email.driveReferences ?? [],
            inReplyTo: email.inReplyTo,
            references: email.references,
            repliedToId: email.repliedToId,
            messageId: email.messageId,
        };
    }
    if (prefillDraft) {
        // A reply or forward opens on an empty paragraph above its quote, where the user types.
        return {
            from: writtenFrom(account, prefillDraft.from),
            to: addressObjectToString(prefillDraft.to),
            cc: addressObjectToString(prefillDraft.cc),
            bcc: addressObjectToString(prefillDraft.bcc),
            subject: prefillDraft.subject || '',
            body: `${BLANK_LINE}${signatureHtml ? `${signatureHtml}${BLANK_LINE}` : ''}${prefillDraft.html || ''}`,
            bodyText: prefillDraft.text || '',
            attachments: [],
            driveReferences: prefillDraft.driveReferences ?? [],
            inReplyTo: prefillDraft.inReplyTo,
            references: prefillDraft.references,
            repliedToId: prefillDraft.repliedToId,
            messageId: prefillDraft.messageId,
        };
    }
    return {
        from: account.address,
        to: prefillTo || '',
        cc: '',
        bcc: '',
        subject: '',
        body: signatureHtml ? `${BLANK_LINE}${signatureHtml}` : '',
        bodyText: '',
        attachments: [],
        driveReferences: [],
    };
}

// A state whose fields the server has, or that the prefill seeded: nothing in it is an edit yet.
function savedState(fields: DraftFields): DraftState {
    return { fields, lastSavedFingerprint: fingerprintFields(fields) };
}

// What a save would send: an edit the server hasn't got, to a draft with something in it.
function hasUnsavedEdit(state: DraftState): boolean {
    return isSaveable(state.fields) && isDirty(state);
}

function isDirty(state: DraftState): boolean {
    return fingerprintFields(state.fields) !== state.lastSavedFingerprint;
}

function fingerprintFields(fields: DraftFields): string {
    const attachments = fields.attachments.map((a) => `${a.key}:${a.tempId ?? ''}`).join('|');
    const refs = fields.driveReferences.map((r) => r.id).join(',');
    return JSON.stringify({
        from: fields.from,
        to: fields.to,
        cc: fields.cc,
        bcc: fields.bcc,
        subject: fields.subject,
        body: fields.body,
        bodyText: fields.bodyText,
        attachments: `${attachments}#${refs}`,
    });
}

function fieldsToDraft(fields: DraftFields, account: MailAccount): NewDraft {
    return {
        id: fields.id,
        from: {
            value: [{ name: account.name, address: fields.from }],
            text: '',
        },
        to: stringToAddressObject(fields.to),
        cc: stringToAddressObject(fields.cc),
        bcc: stringToAddressObject(fields.bcc),
        subject: fields.subject,
        text: fields.bodyText,
        html: showBlankLines(fields.body),
        inReplyTo: fields.inReplyTo,
        references: fields.references,
        repliedToId: fields.repliedToId,
        messageId: fields.messageId,
        driveReferences: fields.driveReferences,
    };
}

function buildSaveOptions(fields: DraftFields): DraftUpdateOptions {
    const tempIds = fields.attachments.map((a) => a.tempId).filter((id): id is string => !!id);
    const kept = fields.attachments.filter((a) => !a.tempId).map(({ filename, size }) => ({ filename, size }));
    return {
        tempAttachmentIds: tempIds.length ? tempIds : undefined,
        // An empty list is the user removing every part, so a draft with an id always sends one.
        keepAttachments: fields.id ? kept : undefined,
    };
}

// Edits made while the save was in flight: `serverActual` is what the server has now, with local keys kept so chips
// don't remount, and `localNext` is the user's intent. Drift between the two re-triggers the auto-save.
function mergeServerAttachments(
    local: readonly AttachmentMeta[],
    sent: readonly AttachmentMeta[],
    parsed: readonly Attachment[],
): { serverActual: AttachmentMeta[]; localNext: AttachmentMeta[] } {
    const serverActual = parsed.map((a) => {
        const filename = mailAttachmentName(a, a.index);
        const prevMatch = local.find((p) => p.filename === filename && p.size === a.size);
        return {
            key: prevMatch?.key ?? `server-${a.index}-${filename}-${a.size}`,
            filename,
            size: a.size,
            contentType: a.contentType,
            localUrl: prevMatch?.localUrl,
        };
    });

    const removedDuringSave = sent.filter((s) => !local.some((l) => l.filename === s.filename && l.size === s.size));
    const withoutRemoved = serverActual.filter(
        (a) => !removedDuringSave.some((r) => r.filename === a.filename && r.size === a.size),
    );
    // A chip still holding a tempId the save embedded would 404 on every later save, so an addition
    // is only in flight while no part of the server's answer carries its name and size.
    const inFlightAdditions = local.filter(
        (l) => !!l.tempId && !parsed.some((a) => mailAttachmentName(a, a.index) === l.filename && a.size === l.size),
    );

    return { serverActual, localNext: [...withoutRemoved, ...inFlightAdditions] };
}

function draftReducer(state: DraftState, action: Action): DraftState {
    switch (action.type) {
        case 'set-field':
            return { ...state, fields: { ...state.fields, [action.field]: action.value } };
        case 'add-attachment':
            return {
                ...state,
                fields: { ...state.fields, attachments: [...state.fields.attachments, action.meta] },
            };
        case 'add-prefill-attachment': {
            // A forwarded part is prefill, like the quoted body, so a forward the user leaves saves no draft.
            // Once the user edited or a save gave the draft an id, it is an edit the next save must embed.
            const fields = { ...state.fields, attachments: [...state.fields.attachments, action.meta] };
            return !state.fields.id && !isDirty(state) ? savedState(fields) : { ...state, fields };
        }
        case 'remove-attachment':
            return {
                ...state,
                fields: {
                    ...state.fields,
                    attachments: state.fields.attachments.filter((_, i) => i !== action.index),
                },
            };
        case 'add-drive-ref':
            if (state.fields.driveReferences.some((r) => r.id === action.ref.id)) return state;
            return {
                ...state,
                fields: {
                    ...state.fields,
                    driveReferences: [...state.fields.driveReferences, action.ref],
                },
            };
        case 'remove-drive-ref':
            return {
                ...state,
                fields: {
                    ...state.fields,
                    driveReferences: state.fields.driveReferences.filter((r) => r.id !== action.id),
                },
            };
        case 'sync-editor': {
            // TipTap's normalization of the seeded body would otherwise drift from the seed on first interaction and
            // fire the auto-save without any user edit.
            return savedState({ ...state.fields, body: action.html, bodyText: action.text });
        }
        case 'save-completed': {
            const { serverActual, localNext } = mergeServerAttachments(
                state.fields.attachments,
                action.sentFields.attachments,
                action.saved.attachments,
            );
            // What the server has: the fields we sent and its post-parse attachment list. An edit made during the save
            // diffs against this and saves again.
            const serverHas = { ...action.sentFields, attachments: serverActual };
            return {
                ...state,
                fields: { ...state.fields, id: action.saved.id, attachments: localNext },
                lastSavedFingerprint: fingerprintFields(serverHas),
            };
        }
    }
}

function isSaveable(fields: DraftFields): boolean {
    return !!(
        fields.to.trim() ||
        fields.subject.trim() ||
        fields.cc.trim() ||
        fields.bcc.trim() ||
        fields.bodyText.trim()
    );
}
