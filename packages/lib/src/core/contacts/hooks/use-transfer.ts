// The hooks that move contacts in and out of the address book: the .vcf export, and imports from a file on the
// device or from a Drive file, mail part or chat attachment. Each import refreshes the contact list and reports
// its counts with the wording every counted import shares.

import type { QueryClient } from '@tanstack/react-query';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { contactsApi, getContactsExportUrl, getContactsImportUrl } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { MAX_BULK_CONTACT_IDS } from '@workspace/lib/constants/contact';
import type { Contact } from '@workspace/lib/types/contact';
import { VCARD_MIMES } from '@workspace/lib/types/file-kinds';
import type { FileImportSource } from '@workspace/lib/types/file-subject';
import type { ImportCountsResult } from '@workspace/lib/types/transfer';
import { useCallback } from 'react';
import { AppError, onMutationError } from '../../api-error';
import { useFileDownload } from '../../download';
import { fetchImportBlob, postImportBytes, reportImportCounts } from '../../transfer';
import { contactKeys, invalidateContactList } from './keys';

// The export answers with the file itself, so it is a raw fetch download rather than an Eden call. With no
// mutation to carry a failure, the download reports its own. A selection names its cards, at most
// MAX_BULK_CONTACT_IDS of them, but a selection of the whole book asks for the book, which has no cap, so a select-all
// exports a book of any size.
export function useExportContacts(): {
    exportContacts: (ids?: readonly string[]) => Promise<Headers | null>;
    isExporting: boolean;
} {
    const { user } = useAuth();
    const ownerId = user?.id || '';
    const queryClient = useQueryClient();
    const { download, isDownloading } = useFileDownload();

    const exportContacts = useCallback(
        async (ids?: readonly string[]) => {
            const book = queryClient.getQueryData<Contact[]>(contactKeys.lists(ownerId));
            const picked = ids && ids.length !== book?.length ? ids : undefined;
            if (picked && picked.length > MAX_BULK_CONTACT_IDS) {
                onMutationError(
                    new Error(`Export up to ${MAX_BULK_CONTACT_IDS.toLocaleString('en-US')} contacts at a time`),
                );
                return null;
            }
            return download(getContactsExportUrl(ownerId), 'contacts.vcf', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(picked ? { ids: picked } : {}),
            });
        },
        [download, ownerId, queryClient],
    );

    return { exportContacts, isExporting: isDownloading };
}

// One landing place for every import path: the cards are in the book, so the open list refreshes, and the
// counts are reported in the wording every counted import shares.
function reportImport(queryClient: QueryClient, ownerId: string, result: ImportCountsResult): void {
    invalidateContactList(queryClient, ownerId);
    reportImportCounts(result, 'contact');
}

// The file the user picked off their own disk, posted as the raw body the route reads as one vCard stream.
export function useImportContacts() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useMutation({
        mutationFn: (file: File): Promise<ImportCountsResult> =>
            postImportBytes(getContactsImportUrl(ownerId), VCARD_MIMES[0], file),
        onSuccess: (result) => reportImport(queryClient, ownerId, result),
        onError: onMutationError,
    });
}

// One import, whichever identity the file has: a Drive path the server copies out, or the download URL a
// file with no Drive path behind it (a mail part, a chat attachment) is read from in the browser.
export function useImportContactsFile() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useMutation({
        mutationFn: async (source: FileImportSource): Promise<ImportCountsResult> => {
            if (source.url !== undefined)
                return postImportBytes(
                    getContactsImportUrl(ownerId),
                    VCARD_MIMES[0],
                    await fetchImportBlob(source.url),
                );
            const response = await contactsApi({ ownerId })['import-from-drive'].post(source.drive);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: (result) => reportImport(queryClient, ownerId, result),
        onError: onMutationError,
    });
}
