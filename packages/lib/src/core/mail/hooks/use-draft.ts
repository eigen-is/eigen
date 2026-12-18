// The mail composer's mutations, such as saving a draft, sending it, and staging a file as one of its
// attachments: an upload from the disk, a copy from Drive or a part of a message the user forwards. A
// staged file waits on the server until a draft save embeds it. Each mutation toasts its own failure, so
// the composer only handles what it shows. A draft save can be watched while it is on its way.

import type { MutationState } from '@tanstack/react-query';
import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import { getDriveAppUrl, getMailDraftAttachmentUploadUrl, mailApi } from '@workspace/lib/api';
import type { DriveImportSource } from '@workspace/lib/types/drive-convert';
import type { FileSubject } from '@workspace/lib/types/file-subject';
import type {
    DraftAttachmentUpload,
    DraftInput,
    DraftUpdateOptions,
    EmailDraft,
    NewDraft,
    SendDraftOptions,
} from '@workspace/lib/types/mail';
import { toast } from 'sonner';
import { AppError, onMutationError } from '../../api-error';
import { invalidateItemCreated } from '../../drive/hooks/keys';
import { subjectInfo } from '../../file-subject';
import { invalidateHomeSize } from '../../home';
import { fetchImportBlob } from '../../transfer';
import { useMailAccount } from '../mail-account';
import { emailKeys, invalidateEmailDetails, invalidateMailChanged } from './keys';

export function createDraftEmail(input: DraftInput): NewDraft {
    return {
        subject: input.subject ?? '',
        text: input.text ?? '',
        html: input.html ?? '',
        from: input.from,
        to: input.to,
        cc: input.cc,
        bcc: input.bcc,
        inReplyTo: input.inReplyTo,
        references: input.references,
    };
}

// Eden Treaty serializes a body as JSON, so a multipart upload goes through a plain fetch.
async function uploadDraftAttachmentRequest(ownerId: string, file: File): Promise<DraftAttachmentUpload> {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch(getMailDraftAttachmentUploadUrl(ownerId), {
        method: 'POST',
        body: formData,
        credentials: 'include',
    });
    if (!res.ok) throw new AppError({ status: res.status, error: { status: res.status, value: await res.text() } });
    return res.json();
}

type DraftSave = { draft: NewDraft } & DraftUpdateOptions;

// Names an owner's draft saves, so a draft can wait for one on its way. Not under emailKeys.owner, whose writes hold
// back the lists' refetch.
const draftSaveKey = (ownerId: string) => ['draft-saves', ownerId] as const;

export function useUpdateDraft() {
    const { ownerId } = useMailAccount();
    const queryClient = useQueryClient();

    return useMutation({
        mutationKey: draftSaveKey(ownerId),
        mutationFn: async ({ draft, ...options }: DraftSave) => {
            const response = await mailApi({ ownerId }).message.draft.put({ mail: draft, ...options });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        // What was typed stays in the tab's copy when a closing save fails, so the draft opens with it once more.
        // Assigned with no `?? previous`, so clearing a field, such as the sole recipient, reaches the cache.
        onMutate: ({ draft }) => {
            if (!draft.id) return;
            queryClient.setQueryData<EmailDraft>(emailKeys.detail(ownerId, draft.id), (previous) =>
                previous
                    ? {
                          ...previous,
                          subject: draft.subject ?? '',
                          from: draft.from,
                          to: draft.to,
                          cc: draft.cc,
                          bcc: draft.bcc,
                          text: draft.text ?? '',
                          html: draft.html ?? '',
                          driveReferences: draft.driveReferences ?? previous.driveReferences,
                      }
                    : previous,
            );
        },
        onSuccess: (data) => {
            queryClient.setQueryData(emailKeys.detail(ownerId, data.id), data);
            invalidateMailChanged(queryClient, ownerId);
            invalidateHomeSize(queryClient, ownerId);
        },
        // onMutate wrote what the server refused into the cache, where staleTime: Infinity would keep it.
        onError: (error, { draft }) => {
            if (draft.id) invalidateEmailDetails(queryClient, ownerId, [draft.id]);
            onMutationError(error);
        },
    });
}

// True while a save of this draft is on its way, also the one its composer sent as it closed.
export function useIsDraftSaving(draftId: string | undefined): boolean {
    const { ownerId } = useMailAccount();
    const saves = useMutationState<MutationState<EmailDraft, Error, DraftSave>>({
        filters: { mutationKey: draftSaveKey(ownerId), status: 'pending' },
    });
    return !!draftId && saves.some((save) => save.variables?.draft.id === draftId);
}

export function useSendDraft() {
    const { ownerId } = useMailAccount();
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ draft, ...options }: { draft: NewDraft } & SendDraftOptions) => {
            const response = await mailApi({ ownerId }).message.send.post({ mail: draft, ...options });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: (data) => {
            invalidateMailChanged(queryClient, ownerId);
            invalidateHomeSize(queryClient, ownerId);
            if (data.failedRecipients?.length) {
                toast.error(`Delivery to ${data.failedRecipients.join(', ')} failed`);
            } else {
                toast.success('Email sent');
            }
        },
        onError: onMutationError,
    });
}

export function useUploadDraftAttachment() {
    const { ownerId } = useMailAccount();

    return useMutation({
        mutationFn: (file: File) => uploadDraftAttachmentRequest(ownerId, file),
        onError: onMutationError,
    });
}

// A part of a message the user forwards has no Drive path behind it, so the browser carries its bytes from
// the part's download route to the draft upload, and it is staged like a file the user picked.
export function useAttachMailPart() {
    const { ownerId } = useMailAccount();

    return useMutation({
        mutationFn: async (part: FileSubject) => {
            const { name, mimeType, downloadUrl } = subjectInfo(part);
            if (!downloadUrl) throw new Error(`${name} has no bytes to attach`);
            const blob = await fetchImportBlob(downloadUrl);
            return uploadDraftAttachmentRequest(ownerId, new File([blob], name, { type: mimeType }));
        },
        onError: onMutationError,
    });
}

export function useAttachFromDrive() {
    const { ownerId } = useMailAccount();

    return useMutation({
        mutationFn: async (source: DriveImportSource) => {
            const response = await mailApi({ ownerId }).message.draft['attachment-from-drive'].post(source);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onError: onMutationError,
    });
}

export function useSaveMailAttachmentsToDrive() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({
            ownerId,
            messageId,
            ...target
        }: {
            // The account that holds the message, since its quick look sits outside the Mail app's account.
            ownerId: string;
            messageId: string;
            indexes: number[];
            targetOwnerId: string;
            targetMountId: string;
            targetParentId: string;
        }) => {
            const response = await mailApi({ ownerId })
                .message({ id: messageId })
                .attachments['save-to-drive'].post(target);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: (_data, variables) => {
            invalidateItemCreated(
                queryClient,
                variables.targetOwnerId,
                variables.targetMountId,
                variables.targetParentId,
            );
            const count = variables.indexes.length;
            toast.success(count === 1 ? 'Attachment saved to Drive' : `${count} attachments saved to Drive`, {
                action: {
                    label: 'Open folder',
                    onClick: () => {
                        window.location.href = getDriveAppUrl(
                            `fs/${variables.targetOwnerId}/${variables.targetMountId}/${variables.targetParentId}`,
                        );
                    },
                },
            });
        },
        onError: onMutationError,
    });
}
