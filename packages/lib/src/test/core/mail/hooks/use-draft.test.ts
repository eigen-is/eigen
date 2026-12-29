// What a forward does with each part of the message it forwards: the browser fetches the part from its
// download route and uploads it to the draft's upload route, so it lands as a staged upload exactly like a
// file the user picked, under the part's own name and type.
import { afterAll, afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test';
import { MAILBOX_DRAFTS } from '@workspace/lib/constants/mailboxes';
import type { DraftAttachmentUpload } from '@workspace/lib/types/mail';
import { SSEventType } from '@workspace/lib/types/sse';
import { getMailAttachmentUrl, getMailDraftAttachmentUploadUrl } from '../../../../core/api';
import { BURST_MAX_WAIT_MS } from '../../../../core/debounce-per-owner';
import { subjectFromMailAttachment } from '../../../../core/file-subject';
import { emailKeys } from '../../../../core/mail/hooks/keys';
import { mailRow } from '../../../mail-row';
import { renderHook } from '../../../render-hook';
import {
    fetchCalls,
    hasKey,
    installTransferHarness,
    OWNER,
    served,
    toasts,
    trackingClient,
} from '../../../transfer-harness';

installTransferHarness();

// A copy, because mock.module rewrites a loaded module in place. The draft route answers as a server that refuses the
// save, unless a test lets it store one.
const realApiModule = { ...(await import('../../../../core/api')) };
const draftRoute = { stores: false };
mock.module('../../../../core/api', () => ({
    ...realApiModule,
    mailApi: () => ({
        message: {
            draft: {
                put: async () =>
                    draftRoute.stores
                        ? { data: { id: 'm1' }, error: null, status: 200 }
                        : { data: null, error: { status: 409, value: 'No longer a draft' }, status: 409 },
            },
        },
    }),
}));
afterAll(() => {
    mock.module('../../../../core/api', () => realApiModule);
});

const staged: DraftAttachmentUpload = {
    tempId: 'temp-1',
    filename: 'invoice.pdf',
    size: 12,
    contentType: 'application/pdf',
};

describe('useAttachMailPart', () => {
    beforeEach(() => {
        toasts.length = 0;
        fetchCalls.length = 0;
        Object.assign(served, { status: 200, importResponse: staged });
    });
    afterEach(() => void Object.assign(served, { status: 200, importResponse: null }));

    test("a forwarded part is fetched from its download route and uploaded under the part's name and type", async () => {
        const { act } = await import('react');
        const { useAttachMailPart } = await import('../../../../core/mail/hooks/use-draft');
        const { queryClient } = trackingClient();
        const { latest, unmount } = await renderHook(() => useAttachMailPart(), queryClient);

        const subject = subjectFromMailAttachment(OWNER, 'm1', 2, {
            filename: 'invoice.pdf',
            contentType: 'application/pdf',
            size: 12,
        });
        let result: DraftAttachmentUpload | undefined;
        await act(async () => {
            result = await latest.mutateAsync(subject);
        });
        await unmount();

        expect(fetchCalls.map((c) => c.url)).toEqual([
            getMailAttachmentUrl(OWNER, 'm1', 2, 'invoice.pdf'),
            getMailDraftAttachmentUploadUrl(OWNER),
        ]);
        const body = fetchCalls[1]!.body;
        if (!(body instanceof FormData)) throw new Error('the upload is not multipart');
        const file = body.get('file');
        if (!(file instanceof File)) throw new Error('the upload carries no file');
        expect(file.name).toBe('invoice.pdf');
        expect(file.type).toBe('application/pdf');
        // The harness answers the download with the staged JSON, so those are the bytes that travel on.
        expect(await file.text()).toBe(JSON.stringify(staged));
        expect(result).toEqual(staged);
        expect(toasts).toEqual([]);
    });

    test('a nameless part travels under the name its chip shows', async () => {
        const { act } = await import('react');
        const { useAttachMailPart } = await import('../../../../core/mail/hooks/use-draft');
        const { queryClient } = trackingClient();
        const { latest, unmount } = await renderHook(() => useAttachMailPart(), queryClient);

        await act(async () => {
            await latest.mutateAsync(
                subjectFromMailAttachment(OWNER, 'm1', 0, { filename: undefined, contentType: 'image/png', size: 3 }),
            );
        });
        await unmount();

        const body = fetchCalls[1]!.body;
        if (!(body instanceof FormData)) throw new Error('the upload is not multipart');
        const file = body.get('file');
        if (!(file instanceof File)) throw new Error('the upload carries no file');
        expect(file.name).toBe('attachment-1');
    });

    test('a part the download route refuses is toasted and never uploaded', async () => {
        const { act } = await import('react');
        const { useAttachMailPart } = await import('../../../../core/mail/hooks/use-draft');
        const { queryClient } = trackingClient();
        const { latest, unmount } = await renderHook(() => useAttachMailPart(), queryClient);

        // `preconnect` is carried over from the harness's fetch so the stub satisfies Bun's `typeof fetch`.
        const harnessFetch = globalThis.fetch;
        const refuse = async (url: RequestInfo | URL) => {
            fetchCalls.push({ url: String(url), body: undefined });
            return new Response('Attachment 9 not found', { status: 404 });
        };
        globalThis.fetch = Object.assign(refuse, { preconnect: harnessFetch.preconnect });
        await act(async () => {
            await latest
                .mutateAsync(subjectFromMailAttachment(OWNER, 'm1', 9, { contentType: 'text/plain', size: 1 }))
                .catch(() => null);
        });
        globalThis.fetch = harnessFetch;
        await unmount();

        expect(fetchCalls).toHaveLength(1);
        expect(toasts).toEqual(['error: Attachment 9 not found']);
    });

    test('an upload the server refuses toasts its message, not the JSON around it', async () => {
        const { act } = await import('react');
        const { useUploadDraftAttachment } = await import('../../../../core/mail/hooks/use-draft');
        Object.assign(served, { status: 422, importResponse: { type: 'validation', message: 'Not a file' } });
        const { latest, unmount } = await renderHook(() => useUploadDraftAttachment(), trackingClient().queryClient);
        await act(async () => {
            await latest.mutateAsync(new File(['x'], 'notes.txt')).catch(() => null);
        });
        await unmount();
        expect(toasts).toEqual(['error: Not a file']);
    });
});

describe('useUpdateDraft', () => {
    test('a save and the event it sends refetch no list', async () => {
        draftRoute.stores = true;
        const { act } = await import('react');
        const { useUpdateDraft } = await import('../../../../core/mail/hooks/use-draft');
        const { handleMailSSEvent } = await import('../../../../core/mail/sse-handlers');
        const { queryClient, invalidated } = trackingClient();
        const { latest, unmount } = await renderHook(() => useUpdateDraft(), queryClient);

        jest.useFakeTimers();
        await act(async () => {
            await latest.mutateAsync({ draft: { id: 'm1', text: 'hello' } });
            const email = mailRow('m1', { mailbox: MAILBOX_DRAFTS });
            handleMailSSEvent({ type: SSEventType.MAIL_DRAFT_UPDATED, ownerId: OWNER, email }, queryClient);
            jest.advanceTimersByTime(BURST_MAX_WAIT_MS);
            await new Promise((resolve) => setImmediate(resolve));
        });
        jest.useRealTimers();
        await unmount();
        draftRoute.stores = false;

        expect(hasKey(invalidated, emailKeys.lists(OWNER))).toBe(false);
    });

    test('a draft reopened while its save runs shows the From and the subject just picked', async () => {
        const { act } = await import('react');
        const { useUpdateDraft } = await import('../../../../core/mail/hooks/use-draft');
        const { queryClient } = trackingClient();
        const detail = emailKeys.detail(OWNER, 'm1');
        const fromOf = (address: string) => ({ value: [{ name: 'Desk', address }], text: address });
        queryClient.setQueryData(detail, { id: 'm1', subject: 'Old', from: fromOf('support@test.eigen.is') });
        const { latest, unmount } = await renderHook(() => useUpdateDraft(), queryClient);

        // The refused save leaves what it wrote before its answer, as a reopened composer reads it.
        const from = fromOf('press@test.eigen.is');
        await act(async () => {
            await latest.mutateAsync({ draft: { id: 'm1', subject: 'New', from } }).catch(() => null);
        });
        await unmount();

        expect(queryClient.getQueryData<object>(detail)).toMatchObject({ subject: 'New', from });
    });

    test('a save the server refuses leaves the detail cache to refetch, so no unsaved text stays in it', async () => {
        toasts.length = 0;
        const { act } = await import('react');
        const { useUpdateDraft } = await import('../../../../core/mail/hooks/use-draft');
        const { queryClient } = trackingClient();
        const detail = emailKeys.detail(OWNER, 'm1');
        queryClient.setQueryData(detail, { id: 'm1', subject: 'Went out', text: 'as sent', html: '<p>as sent</p>' });
        const { latest, unmount } = await renderHook(() => useUpdateDraft(), queryClient);

        await act(async () => {
            await latest.mutateAsync({ draft: { id: 'm1', text: 'never sent' } }).catch(() => null);
        });
        await unmount();

        expect(queryClient.getQueryState(detail)?.isInvalidated).toBe(true);
        expect(toasts).toEqual(['error: No longer a draft']);
    });
});
