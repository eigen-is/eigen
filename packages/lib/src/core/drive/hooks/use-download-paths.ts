// Download a folder or a selection from Drive as one zip, which the browser saves straight to disk while the server
// streams it. The Drive action runner calls this for its Download row. Documents and chats can't go in a zip, so the
// ones picked are counted in a toast, as Compress does too; the server's note in the zip names every one left out.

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
        const ids = items.map((item) => item.id).join(',');
        submitDownload(getDriveZipUrl(ownerId, mountId), zipLabel(items), { ids });
        toastLeftOut(items);
    }, []);
}

// How a toast names the picks that go in the zip.
export function zipLabel(items: readonly DrivePath[]): string {
    const zipped = items.filter((item) => !isDocumentType(item.type));
    return zipped.length === 1 ? `"${zipped[0].name}"` : `${zipped.length} items`;
}

// Called after the toast that says the zip starts, as the newest toast covers the others.
export function toastLeftOut(items: readonly DrivePath[]): void {
    const leftOut = items.filter((item) => isDocumentType(item.type)).length;
    if (leftOut === 0) return;
    toast.info(
        leftOut === 1
            ? "1 item can't go in a zip and is left out"
            : `${leftOut} items can't go in a zip and are left out`,
    );
}
