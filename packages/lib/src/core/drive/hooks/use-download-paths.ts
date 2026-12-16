// Download a folder or a selection from Drive as one zip, which the browser saves straight to disk while the server
// streams it. The Drive action runner calls this for its Download row. The page can't follow a download the browser
// saves, so a toast only says that it starts. Documents and chats can't go in a zip, so the ones picked are counted in
// a toast here; the server's note in the zip names every one left out.

import { getDriveZipUrl } from '@workspace/lib/api';
import type { DrivePath } from '@workspace/lib/types/drive';
import { isDocumentType } from '@workspace/lib/types/drive';
import { useCallback } from 'react';
import { toast } from 'sonner';
import { onMutationError } from '../../api-error';
import { submitDownload } from '../../download';

const STARTING_TOAST_MS = 3000;

// The items sit in one drive, as the Download row offers no others.
export function useDownloadPaths(): (items: readonly DrivePath[]) => void {
    return useCallback((items) => {
        const [{ ownerId, mountId }] = items;
        const zipped = items.filter((item) => !isDocumentType(item.type));
        const starting = toast.loading(
            `Starting download of ${zipped.length === 1 ? `"${zipped[0].name}"` : `${zipped.length} items`}`,
        );
        // Sonner never closes a loading toast by itself.
        setTimeout(() => toast.dismiss(starting), STARTING_TOAST_MS);
        submitDownload(getDriveZipUrl(ownerId, mountId), { ids: items.map((item) => item.id).join(',') }, (error) => {
            toast.dismiss(starting);
            onMutationError(error);
        });
        const leftOut = items.length - zipped.length;
        if (leftOut === 0) return;
        toast.info(
            leftOut === 1
                ? "1 item can't go in a zip and is left out"
                : `${leftOut} items can't go in a zip and are left out`,
        );
    }, []);
}
