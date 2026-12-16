// Download a folder or a selection from Drive as one zip, which the browser saves straight to disk while the server
// streams it. The Drive action runner calls this for its Download row. Documents and chats can't go in a zip, so the
// ones picked are counted in a toast here; the server's note in the zip names every one left out.

import { getDriveZipUrl } from '@workspace/lib/api';
import type { DrivePath } from '@workspace/lib/types/drive';
import { isDocumentType } from '@workspace/lib/types/drive';
import { useCallback } from 'react';
import { toast } from 'sonner';
import { submitDownload } from '../../download';

// The items sit in one drive, as the Download row offers no others.
export function useDownloadPaths(): (items: readonly DrivePath[]) => void {
    return useCallback((items) => {
        const [{ ownerId, mountId }] = items;
        const zipped = items.filter((item) => !isDocumentType(item.type));
        const what = zipped.length === 1 ? `"${zipped[0].name}"` : `${zipped.length} items`;
        submitDownload(getDriveZipUrl(ownerId, mountId), what, { ids: items.map((item) => item.id).join(',') });
        const leftOut = items.length - zipped.length;
        if (leftOut === 0) return;
        toast.info(
            leftOut === 1
                ? "1 item can't go in a zip and is left out"
                : `${leftOut} items can't go in a zip and are left out`,
        );
    }, []);
}
