// The mail composer: the address it writes from, recipients, subject, body and attachments of one draft, and the
// send. Its state and auto-save live in useDraft. Files come in from the disk, from Drive or from a forwarded message,
// and each is staged on the server before a save embeds it; Send waits for that. A send that lacks a recipient or any
// content says so under the field. At send time it offers to share the Drive documents the mail links with recipients
// who cannot open them yet.

import { useHotkey } from '@tanstack/react-hotkeys';
import { AppError, isStaleWrite, rethrowUntoasted } from '@workspace/lib/api-error';
import { useAuth } from '@workspace/lib/auth';
import { MAX_SEND_REFERENCES } from '@workspace/lib/constants/mail';
import { checkPathAccess } from '@workspace/lib/drive';
import { subjectInfo } from '@workspace/lib/file-subject';
import {
    canonicalRecipients,
    mailAccountAddresses,
    useAttachFromDrive,
    useAttachMailPart,
    useMailAccount,
    useUploadDraftAttachment,
} from '@workspace/lib/mail';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_TYPE_CHAT, isContainerType, stripEigenExtension } from '@workspace/lib/types/drive';
import type { FileSubject } from '@workspace/lib/types/file-subject';
import type {
    DraftUpdateOptions,
    EmailDraft as EmailDraftType,
    NewDraft,
    SendDraftOptions,
} from '@workspace/lib/types/mail';
import { cleanAddress } from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { ContactAutosuggest } from '@workspace/ui/components/contacts';
import { DrivePickerWithUpload } from '@workspace/ui/components/drive';
import { LightEditor } from '@workspace/ui/components/editor';
import { FieldError } from '@workspace/ui/components/field';
import { FileDropOverlay } from '@workspace/ui/components/file-drop-overlay';
import { Input } from '@workspace/ui/components/input';
import { Toolbar, TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { useDialogOpen, useMenuOpen } from '@workspace/ui/hooks/use-dialog-open';
import { useFileDropTarget } from '@workspace/ui/hooks/use-file-drop-target';
import { useFilePasteTarget } from '@workspace/ui/hooks/use-file-paste-target';
import { Paperclip, Send, Trash2 } from 'lucide-react';
import type { Ref } from 'react';
import { useEffect, useEffectEvent, useImperativeHandle, useRef, useState } from 'react';
import { DraftAttachments } from './draft-attachments';
import type { DraftToSend } from './hooks/use-draft';
import { useDraft } from './hooks/use-draft';
import type { ShareGrant } from './share-and-send-dialog';
import { ShareAndSendDialog } from './share-and-send-dialog';

export function EmailDraftToolbar({
    onDelete,
    onAttach,
    isSending,
    isAttaching,
    hasId,
}: {
    onDelete: () => void;
    onAttach: () => void;
    isSending: boolean;
    isAttaching: boolean;
    hasId: boolean;
}) {
    return (
        <Toolbar>
            <div className="flex items-center gap-1">
                <Button type="submit" form="draft-form" pending={isSending} disabled={isAttaching} size="sm">
                    <Send className="h-4 w-4" />
                    Send
                </Button>
                <TooltipButton icon={Paperclip} tooltipText="Attach file" onClick={onAttach} disabled={isSending} />
            </div>
            {hasId && <TooltipButton icon={Trash2} tooltipText="Delete" onClick={onDelete} disabled={isSending} />}
        </Toolbar>
    );
}

const RECIPIENT_FIELDS = [
    { field: 'to', label: 'To:' },
    { field: 'cc', label: 'Cc:' },
    { field: 'bcc', label: 'Bcc:' },
] as const;

const MISSING = { to: 'Add at least one recipient', subject: 'Add a subject or a message' } as const;

export type EmailDraftHandle = { save: () => Promise<void> };

type EmailDraftProps = {
    ref?: Ref<EmailDraftHandle>;
    email: EmailDraftType | null;
    // Quoted body / subject / recipients for reply/forward. useDraft reads it once on mount
    // and seeds its fingerprint from it, so no save fires until the user actually edits.
    prefillDraft?: NewDraft;
    // The parts of the message a forward carries. Each is fetched and uploaded once, unless the saved draft
    // holds it, and its chip is part of the prefill, so they alone save no draft.
    forwardedParts?: FileSubject[];
    to?: string;
    // Drive paths to attach when the composer opens, such as palette "Mail to…". They go through handleDriveAttach,
    // once per compose session.
    initialDriveAttachments?: DrivePath[];
    // True until those paths have loaded, so Send waits for them too.
    driveAttachmentsPending?: boolean;
    signatureHtml?: string;
    sendDraft: (mail: NewDraft, options: SendDraftOptions) => Promise<unknown>;
    onAutoSave: (mail: NewDraft, options?: DraftUpdateOptions) => Promise<EmailDraftType>;
    onDraftIdAssigned?: (id: string) => void;
    // A forward's parts stay in history state until a saved draft holds them all, so a reload before
    // then attaches them again.
    onForwardedPartsSaved?: () => void;
    isSending: boolean;
    // The draft flush and the access probe run before the send mutation starts; the route folds
    // that earlier window into the isSending it feeds back here and to the toolbar.
    onPreparingSendChange: (preparing: boolean) => void;
    // The toolbar's Send is disabled while a file is on its way to the draft.
    onAttachingChange: (attaching: boolean) => void;
    // File picker state lives in the route (the toolbar's attach button sits outside this
    // component), so open/close is controlled via props.
    filePickerOpen: boolean;
    onFilePickerOpenChange: (open: boolean) => void;
};

export function EmailDraft({
    ref,
    email,
    prefillDraft,
    forwardedParts,
    to,
    initialDriveAttachments,
    driveAttachmentsPending = false,
    signatureHtml,
    sendDraft,
    onAutoSave,
    onDraftIdAssigned,
    onForwardedPartsSaved,
    isSending,
    onPreparingSendChange,
    onAttachingChange,
    filePickerOpen,
    onFilePickerOpenChange,
}: EmailDraftProps) {
    const formRef = useRef<HTMLFormElement>(null);
    // Once a send was refused, what it lacks shows under its field until the user adds it.
    const [sendRefused, setSendRefused] = useState(false);
    const [attachRefusal, setAttachRefusal] = useState<string>();
    const [confirmNoSubject, setConfirmNoSubject] = useState(false);
    // Set once the time-of-send access check finds a grantable reference, with the mail the question is about. Null
    // closes the Share & send dialog.
    const [shareState, setShareState] = useState<{
        mail: DraftToSend;
        grants: ShareGrant[];
        notes: string[];
    } | null>(null);
    const { user } = useAuth();
    const account = useMailAccount();
    const uploadMutation = useUploadDraftAttachment();
    const attachFromDriveMutation = useAttachFromDrive();
    const attachMailPartMutation = useAttachMailPart();

    const {
        state,
        setField,
        addAttachment,
        addPrefillAttachment,
        addDriveReference,
        removeAttachment,
        removeDriveReference,
        isSendable,
        save,
        flushAndGetDraft,
        refreshAttachments,
        disableSaves,
        enableSaves,
        markEditorReady,
    } = useDraft({
        email,
        prefillTo: to,
        prefillDraft,
        signatureHtml,
        onSave: onAutoSave,
        onDraftIdAssigned,
    });
    useImperativeHandle(ref, () => ({ save }));

    // How many attaches are on their way. Their chips show only once they end, so Send waits for them.
    const [transfers, setTransfers] = useState(0);
    const isAttaching = transfers > 0 || driveAttachmentsPending;
    const whileAttaching =
        <T,>(attach: (files: T) => Promise<void>) =>
        async (files: T) => {
            setTransfers((n) => n + 1);
            try {
                await attach(files);
            } finally {
                setTransfers((n) => n - 1);
            }
        };
    // A closed composer's transfer must not hold back the next composer's Send.
    useEffect(() => {
        onAttachingChange(isAttaching);
        return () => onAttachingChange(false);
    }, [isAttaching, onAttachingChange]);

    const uploadFiles = whileAttaching(async (files: FileList | File[] | null) => {
        // A paste or drop on a question over the draft lands here too, and the mail it asks about is settled.
        if (!files || isSending || confirmNoSubject || shareState) return;
        const list = files instanceof FileList ? Array.from(files) : files;
        // Uploads run in parallel so small attachments don't wait on each other. The mutation hook reports each
        // error, and one failed upload still lets the others finish.
        const results = await Promise.all(
            list.map(async (file) => {
                const result = await uploadMutation.mutateAsync(file).catch(() => null);
                return result ? { file, result } : null;
            }),
        );
        for (const entry of results) {
            if (!entry) continue;
            const { file, result } = entry;
            const localUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined;
            addAttachment({
                key: `upload-${result.tempId}`,
                tempId: result.tempId,
                filename: result.filename,
                size: result.size,
                contentType: result.contentType,
                localUrl,
            });
        }
    });

    const handleDriveAttach = whileAttaching(async (paths: DrivePath[]) => {
        // Every Drive attach comes through here, so the reference cap holds here: past it the draft schema refuses
        // every save and the draft is lost.
        const fresh = paths.filter((p) => isContainerType(p.type) && !state.driveReferences.some((r) => r.id === p.id));
        const room = Math.max(0, MAX_SEND_REFERENCES - state.driveReferences.length);
        setAttachRefusal(
            fresh.length > room ? `You can link at most ${MAX_SEND_REFERENCES} documents to one mail` : undefined,
        );
        for (const path of fresh.slice(0, room)) {
            addDriveReference({
                type: 'reference',
                ownerId: path.ownerId,
                mountId: path.mountId,
                id: path.id,
                name: path.name,
                driveType: path.type,
                mimeType: path.mimeType,
            });
        }
        const files = paths.filter((p) => !isContainerType(p.type));
        const results = await Promise.all(
            files.map((path) =>
                attachFromDriveMutation
                    .mutateAsync({
                        sourceOwnerId: path.ownerId,
                        sourceMountId: path.mountId,
                        sourcePathId: path.id,
                    })
                    .catch(() => null),
            ),
        );
        for (const result of results) {
            if (!result) continue;
            addAttachment({
                key: `drive-${result.tempId}`,
                tempId: result.tempId,
                filename: result.filename,
                size: result.size,
                contentType: result.contentType,
            });
        }
    });

    // Once per compose session, so a re-render of the route doesn't attach them twice: attachFromDriveMutation is not
    // idempotent.
    const didApplyInitialAttachmentsRef = useRef(false);
    // handleDriveAttach is recreated each render (over useDraft's stable dispatch); read the
    // latest via an Effect Event so the effect stays reactive to initialDriveAttachments only.
    const applyInitialAttachments = useEffectEvent((paths: DrivePath[]) => {
        void handleDriveAttach(paths);
    });
    useEffect(() => {
        if (didApplyInitialAttachmentsRef.current) return;
        if (!initialDriveAttachments || initialDriveAttachments.length === 0) return;
        didApplyInitialAttachmentsRef.current = true;
        applyInitialAttachments(initialDriveAttachments);
    }, [initialDriveAttachments]);

    // Attached once on mount, in the original's order. A part that fails was toasted by the hook and is left out. After
    // a reload the draft may hold them already, or none, when its first save ran while they still uploaded.
    const didAttachForwardedPartsRef = useRef(false);
    const [forwardedPartsAttached, setForwardedPartsAttached] = useState(false);
    const attachForwardedParts = useEffectEvent(
        whileAttaching(async (parts: FileSubject[]) => {
            const missing = parts.filter((part) => {
                const { name, size } = subjectInfo(part);
                return !state.attachments.some((a) => a.filename === name && a.size === size);
            });
            const results = await Promise.all(
                missing.map((part) => attachMailPartMutation.mutateAsync(part).catch(() => null)),
            );
            for (const result of results) {
                if (!result) continue;
                addPrefillAttachment({
                    key: `forward-${result.tempId}`,
                    tempId: result.tempId,
                    filename: result.filename,
                    size: result.size,
                    contentType: result.contentType,
                });
            }
            setForwardedPartsAttached(true);
        }),
    );
    useEffect(() => {
        if (didAttachForwardedPartsRef.current || !forwardedParts?.length) return;
        didAttachForwardedPartsRef.current = true;
        void attachForwardedParts(forwardedParts);
    }, [forwardedParts]);

    // A save embeds a chip's upload and drops its tempId. The first save can run while a part still
    // uploads, so the parts are saved only once the draft has an id and no forwarded chip waits.
    const forwardedPartsSaved =
        forwardedPartsAttached &&
        !!state.id &&
        !state.attachments.some((a) => a.key.startsWith('forward-') && a.tempId);
    const reportForwardedPartsSaved = useEffectEvent(() => onForwardedPartsSaved?.());
    useEffect(() => {
        if (forwardedPartsSaved) reportForwardedPartsSaved();
    }, [forwardedPartsSaved]);

    // Saves stop only at dispatch, which keeps the draft editable when the user backs out of "Share before sending?" or
    // the send is rejected.
    const dispatchSend = async ({ draft, keepAttachments }: DraftToSend, grantAccessRefIds?: string[]) => {
        disableSaves();
        await sendDraft(draft, { keepAttachments, grantAccessRefIds }).catch(async (error) => {
            enableSaves();
            // The draft lost a file its chip still shows, say to a colleague.
            // The sender sees what is left and sends again.
            if (isStaleWrite(error)) {
                await refreshAttachments().catch(rethrowUntoasted);
                setConfirmNoSubject(false);
                setShareState(null);
            }
            throw error;
        });
    };

    // Stops a rapid double-click in the two-network-hop gap between the send click and the dispatch,
    // where the mutation hasn't started yet: state alone would re-render too late to disable Send.
    const sendingRef = useRef(false);

    // When the draft links documents, offer the recipients who need it view access before sending.
    const sendWithFreshDraft = async () => {
        if (sendingRef.current) return;
        sendingRef.current = true;
        onPreparingSendChange(true);
        try {
            const mail = await flushAndGetDraft();
            const { draft } = mail;
            const refs = draft.driveReferences ?? [];
            if (refs.length === 0) {
                await dispatchSend(mail);
                return;
            }
            const { all: emails, bcc } = collectRecipientEmails(draft, user?.email);
            if (emails.length === 0) {
                await dispatchSend(mail);
                return;
            }

            const grants: ShareGrant[] = [];
            const notes: string[] = [];
            // A document the sender can't open, such as a colleague's in a team's draft, gets a note. Any other failed
            // check (stale 404, network) leaves its reference out, so the mail sends with whatever access exists.
            const checks = await Promise.all(
                refs.map((ref) =>
                    checkPathAccess(ref.ownerId, ref.mountId, ref.id, emails)
                        .then((result) => ({ ref, result }))
                        .catch((error) => {
                            if (error instanceof AppError && error.status === 403) {
                                const name = stripEigenExtension(ref.name);
                                notes.push(
                                    `You can't open ${name}, so you can't share it. Recipients can request access.`,
                                );
                            }
                            return null;
                        }),
                ),
            );

            let hasShareableBcc = false;
            for (const check of checks) {
                if (!check) continue;
                const { ref, result } = check;
                // An address on this server that no member holds is nobody, so the send grants it nothing. One that
                // reads already, such as through a public link, needs no word.
                for (const r of result.recipients) {
                    if (r.ref === null && !r.hasReadAccess)
                        notes.push(`No account with ${r.email} yet, so it gets no access`);
                }
                const needing = result.recipients.filter(
                    (r) => r.ref !== null && (!r.hasReadAccess || r.needsGuestAdmission),
                );
                if (needing.length === 0) continue;
                if (ref.driveType === DRIVE_TYPE_CHAT) {
                    notes.push("Chat invitations aren't granted from mail");
                    continue;
                }
                if (!result.canShare) {
                    notes.push(`You can't share ${stripEigenExtension(result.name)}. Recipients can request access.`);
                    continue;
                }
                // The server grants only To and Cc, since a Bcc grant would show the Bcc to every reader. A shareable
                // reference a Bcc recipient needs is flagged, so the exclusion note shows once the dialog opens.
                const needingToCc = needing.filter((r) => !bcc.has(r.email));
                if (needing.length > needingToCc.length) hasShareableBcc = true;
                if (needingToCc.length === 0) continue;
                grants.push({
                    id: ref.id,
                    name: stripEigenExtension(result.name),
                    mimeType: ref.mimeType,
                    driveType: ref.driveType,
                    recipients: needingToCc.map((r) => r.email),
                });
            }
            if (hasShareableBcc) notes.push('Bcc recipients are not granted access');

            if (grants.length === 0 && notes.length === 0) {
                await dispatchSend(mail);
                return;
            }
            // Notes alone still open it: a sender whose link lands on request-access should hear it
            // first. Dedupe collapses the repeated chat note when several chat references are linked.
            setShareState({ mail, grants, notes: [...new Set(notes)] });
        } finally {
            sendingRef.current = false;
            onPreparingSendChange(false);
        }
    };

    // Linked documents count as content, mirroring messageSend's ref-only allowance.
    const missing = !isSendable
        ? 'to'
        : !state.subject.trim() && !state.bodyText.trim() && state.driveReferences.length === 0
          ? 'subject'
          : null;
    const shownMissing = sendRefused ? missing : null;

    const handleSendEmail = async () => {
        if (isAttaching) return;
        if (missing) {
            setSendRefused(true);
            formRef.current?.querySelector<HTMLElement>(`#${missing}`)?.focus();
            return;
        }
        if (!state.subject.trim()) {
            setConfirmNoSubject(true);
            return;
        }
        // A rejected send was toasted by its hook and the draft stays open; the dialog entry points
        // need the rejection to stay open, so only this one swallows it.
        await sendWithFreshDraft().catch(rethrowUntoasted);
    };

    // A modifier combo fires even while an input or editor is focused, and the body editor's submitOnModEnter keeps
    // HardBreak from firing first. A dialog over the draft, such as Share & send or a form, owns its own Cmd+Enter. In
    // the open From list an address is only highlighted, so the key sends nothing.
    const dialogOpen = useDialogOpen();
    const menuOpen = useMenuOpen();
    useHotkey('Mod+Enter', () => void handleSendEmail(), { enabled: !isSending && !dialogOpen && !menuOpen });

    const { targetProps, isDragging } = useFileDropTarget(uploadFiles);
    const { onPaste } = useFilePasteTarget(uploadFiles);

    // An alias removed since the draft was written stays shown, so the user sees what the send will be refused for.
    const held = mailAccountAddresses(account);
    const fromOptions = [...new Set([...held, state.from])].map((address) => ({
        value: address,
        label: `${account.name || address} <${address}>`,
        disabled: !held.includes(address),
    }));

    return (
        <div className="relative flex flex-col h-full w-full" {...targetProps} onPaste={onPaste}>
            <form
                ref={formRef}
                id="draft-form"
                className="flex flex-col flex-1 min-h-0"
                onSubmit={(e) => {
                    e.preventDefault();
                    handleSendEmail();
                }}
                // Enter would submit the form, which sends, with any modifier, and on a Mac Ctrl+Enter is not the send
                // hotkey. Mod+Enter still sends, as the hotkey ignores defaultPrevented.
                onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                    if (!(e.target instanceof HTMLInputElement)) return;
                    e.preventDefault();
                    if (e.target.id === 'subject') focusBodyEditor(e.currentTarget);
                }}
            >
                <div className="space-y-1 app-gutter-x py-2 shrink-0">
                    {RECIPIENT_FIELDS.map(({ field, label }) => (
                        <div key={field} className="grid grid-cols-[4rem_1fr] items-center border-b">
                            <label htmlFor={field} className="text-sm text-muted-foreground">
                                {label}
                            </label>
                            <ContactAutosuggest
                                initialValue={state[field]}
                                onChange={(val) => setField(field, val)}
                                appendMode
                                inputClassName="bg-transparent border-none focus-visible:ring-0 py-2 px-0 h-auto"
                                disabled={isSending}
                                autoComplete="off"
                                id={field}
                                aria-invalid={shownMissing === field || undefined}
                                aria-describedby={shownMissing === field ? `${field}-error` : undefined}
                            />
                            {shownMissing === field && <MissingError field={field} />}
                        </div>
                    ))}
                    <div className="grid grid-cols-[4rem_minmax(0,1fr)] items-center border-b">
                        <label htmlFor="from" className="text-sm text-muted-foreground">
                            From:
                        </label>
                        {fromOptions.length > 1 ? (
                            <OptionSelect
                                id="from"
                                value={state.from}
                                onChange={(address) => setField('from', address)}
                                options={fromOptions}
                                disabled={isSending}
                                className="w-full border-none px-0 text-base shadow-none data-[size=default]:h-auto md:text-sm"
                            />
                        ) : (
                            <Input
                                id="from"
                                value={fromOptions[0].label}
                                disabled
                                className="bg-transparent border-none focus-visible:ring-0 py-2 px-0 h-auto"
                            />
                        )}
                    </div>
                    <div className="grid grid-cols-[4rem_1fr] items-center border-b">
                        <label htmlFor="subject" className="text-sm text-muted-foreground">
                            Subject:
                        </label>
                        <Input
                            id="subject"
                            value={state.subject}
                            onChange={(e) => setField('subject', e.target.value)}
                            className="bg-transparent border-none focus-visible:ring-0 py-2 px-0 h-auto"
                            disabled={isSending}
                            aria-invalid={shownMissing === 'subject' || undefined}
                            aria-describedby={shownMissing === 'subject' ? 'subject-error' : undefined}
                        />
                        {shownMissing === 'subject' && <MissingError field="subject" />}
                    </div>
                </div>
                <DraftAttachments
                    attachments={state.attachments}
                    driveReferences={state.driveReferences}
                    isAttaching={isAttaching}
                    isSending={isSending}
                    onRemove={removeAttachment}
                    onRemoveReference={removeDriveReference}
                />
                {attachRefusal && <FieldError className="app-gutter-x pb-2">{attachRefusal}</FieldError>}
                <div
                    className="flex-1 overflow-auto app-gutter cursor-text"
                    onClick={(e) => {
                        if (e.target === e.currentTarget) focusBodyEditor(e.currentTarget);
                    }}
                >
                    <LightEditor
                        content={state.body}
                        onChange={(html) => setField('body', html)}
                        onChangeText={(text) => setField('bodyText', text)}
                        onReady={({ editor, html, text }) => {
                            markEditorReady(html, text);
                            // A reply has its recipients, so the user types at once, above the quote.
                            if (!email && prefillDraft?.repliedToId) editor.view.focus();
                        }}
                        placeholder="Write your message here..."
                        toolbar="floating"
                        className="w-full h-full"
                        editable={!isSending}
                        submitOnModEnter
                        leaveQuoteOnEnter
                    />
                </div>
            </form>
            <DrivePickerWithUpload
                open={filePickerOpen}
                onOpenChange={onFilePickerOpenChange}
                title="Attach file"
                multiSelect
                onPickFromDrive={handleDriveAttach}
                onPickFromDevice={(files) => void uploadFiles(files)}
                multiple
            />
            <FileDropOverlay visible={isDragging} label="Drop files to attach" icon={Paperclip} />
            <ConfirmDialog
                open={confirmNoSubject}
                onOpenChange={setConfirmNoSubject}
                title="Send without subject?"
                description="This message has no subject. Send anyway?"
                confirmText="Send"
                onConfirm={sendWithFreshDraft}
            />
            {shareState && (
                // Conditionally mounted so the copy can't flash to empty during an exit animation.
                <ShareAndSendDialog
                    open
                    onOpenChange={(open) => {
                        if (!open) setShareState(null);
                    }}
                    grants={shareState.grants}
                    notes={shareState.notes}
                    onShareAndSend={() =>
                        dispatchSend(
                            shareState.mail,
                            shareState.grants.map((g) => g.id),
                        )
                    }
                    onSendWithoutAccess={() => dispatchSend(shareState.mail)}
                />
            )}
        </div>
    );
}

// Recipients as the server grants them at send: minus the person who sends, also from a team's account. `bcc` holds the
// Bcc-only ones, which it never grants, in the spelling its answer names them by.
function collectRecipientEmails(draft: NewDraft, ownEmail: string | undefined): { all: string[]; bcc: Set<string> } {
    const own = cleanAddress(ownEmail ?? '');
    const all: string[] = [];
    const bcc = new Set<string>();
    for (const { address, field } of canonicalRecipients(draft)) {
        const key = cleanAddress(address);
        if (key === own) continue;
        all.push(address);
        if (field === 'bcc') bcc.add(key);
    }
    return { all, bcc };
}

function MissingError({ field }: { field: keyof typeof MISSING }) {
    return (
        <FieldError id={`${field}-error`} className="col-start-2 pb-1.5">
            {MISSING[field]}
        </FieldError>
    );
}

function focusBodyEditor(root: HTMLElement) {
    root.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
}
