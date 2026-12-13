// The mail import hook: an .eml file lands in the inbox as a new message, such as one the user picks from Drive or a
// message attached to another mail. Its event brings the row into the inbox list, and the counts refetch through the
// debounce every mail change shares.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { getMailImportUrl, mailApi } from '@workspace/lib/api';
import { EML_MIME } from '@workspace/lib/types/file-kinds';
import type { FileImportSource } from '@workspace/lib/types/file-subject';
import type { ImportMailResult } from '@workspace/lib/types/mail';
import { toast } from 'sonner';
import { AppError, onMutationError } from '../../api-error';
import { invalidateHomeSize } from '../../home';
import { fetchImportBlob, postImportBytes } from '../../transfer';
import { useMailAccount } from '../mail-account';
import { invalidateMailChanged } from './keys';

// A part of a message names the account that holds it: its quick look sits outside the Mail app's account.
type MailImport = { source: FileImportSource; ownerId?: string };

// One import, whichever identity the file has: a Drive path the server copies out, or the download URL a
// file with no Drive path behind it (a mail part, a chat attachment) is read from in the browser.
export function useImportMail() {
    const queryClient = useQueryClient();
    const account = useMailAccount();

    return useMutation({
        mutationFn: async ({ source, ownerId = account.ownerId }: MailImport): Promise<ImportMailResult> => {
            if (source.url !== undefined)
                return postImportBytes(getMailImportUrl(ownerId), EML_MIME, await fetchImportBlob(source.url));
            const response = await mailApi({ ownerId })['import-from-drive'].post(source.drive);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: (_result, { ownerId = account.ownerId }) => {
            invalidateMailChanged(queryClient, ownerId);
            invalidateHomeSize(queryClient, ownerId);
            toast.success('Imported to the inbox');
        },
        onError: onMutationError,
    });
}
