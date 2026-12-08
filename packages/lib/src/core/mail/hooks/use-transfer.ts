// The mail import hook: an .eml file lands in the inbox as a new message, such as one the user picks from Drive or a
// message attached to another mail. Its event brings the row into the inbox list, and the counts refetch through the
// debounce every mail change shares.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { getMailImportUrl, mailApi } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { EML_MIME } from '@workspace/lib/types/file-kinds';
import type { FileImportSource } from '@workspace/lib/types/file-subject';
import type { ImportMailResult } from '@workspace/lib/types/mail';
import { toast } from 'sonner';
import { AppError, onMutationError } from '../../api-error';
import { invalidateHomeSize } from '../../home';
import { fetchImportBlob, postImportBytes } from '../../transfer';
import { invalidateMailChanged } from './keys';

// One import, whichever identity the file has: a Drive path the server copies out, or the download URL a
// file with no Drive path behind it (a mail part, a chat attachment) is read from in the browser.
export function useImportMail() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useMutation({
        mutationFn: async (source: FileImportSource): Promise<ImportMailResult> => {
            if (source.url !== undefined)
                return postImportBytes(getMailImportUrl(ownerId), EML_MIME, await fetchImportBlob(source.url));
            const response = await mailApi({ ownerId })['import-from-drive'].post(source.drive);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => {
            invalidateMailChanged(queryClient, ownerId);
            invalidateHomeSize(queryClient, ownerId);
            toast.success('Imported to your inbox');
        },
        onError: onMutationError,
    });
}
