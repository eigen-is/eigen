// Where a Drive item is, as one line of text such as "festival › production": the drive by its own name, then the
// folders down to the item. The details column and the dialog that names an item show it, each with the chain it
// read with useBreadcrumb. A row of crumbs to click is DriveBreadcrumb's.

import { usePerson } from '@workspace/lib/public';
import type { DrivePath } from '@workspace/lib/types/drive';
import { sharedChainHead, stripEigenExtension } from '@workspace/lib/types/drive';
import { parseReference } from '@workspace/lib/types/owner';
import { useMountLabel } from './drive-mount-list';

export function useDriveLocationLabel(ownerId: string, mountId: string, chain: readonly DrivePath[]): string {
    const mountLabel = useMountLabel(ownerId, mountId);
    const { displayName: ownerName } = usePerson(parseReference(ownerId)?.ref);
    // Cut short above the viewer's reach, the chain no longer starts at the drive, so the owner stands in for it.
    const fromRoot = chain.length > 0 && !sharedChainHead(chain);
    const folders = fromRoot ? chain.slice(1) : chain;
    return [fromRoot ? mountLabel : ownerName, ...folders.map((folder) => stripEigenExtension(folder.name))].join(
        ' › ',
    );
}
