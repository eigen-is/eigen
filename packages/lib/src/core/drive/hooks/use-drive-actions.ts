// The Drive actions a viewer is offered on some items: the catalog's rows for the view's capabilities, less those this
// viewer or this server can't use. A catalog gate is handed the items alone, so this is the one place that knows who is
// asking, whether the items were shared with them, and whether they have a mailbox here. Surfaces such as the Drive
// action runner and an open document's File menu read it, and the file actions' rows pass the same viewer filter.

import type { DrivePath } from '@workspace/lib/types/drive';
import type { DriveAction } from '@workspace/lib/types/drive-actions';
import type { DriveCapabilities } from '@workspace/lib/types/drive-view';
import type { MailPartRef } from '@workspace/lib/types/file-subject';
import { useAuth, useIsGuest } from '../../auth';
import { useHasMailbox } from '../../public';
import { driveActionsFor } from '../drive-actions';
import { useIsEffectiveOwnerOf, useIsSharedWithMe } from './use-drive-access';

type ViewerFlags = Pick<DriveAction, 'guestDenied' | 'mailOnly' | 'visitorAllowed'>;

export function useDriveActionsFor(capabilities: DriveCapabilities): (items: readonly DrivePath[]) => DriveAction[] {
    const isSharedWithMe = useIsSharedWithMe();
    const isEffectiveOwnerOf = useIsEffectiveOwnerOf();
    const mayUse = useViewerMayUse();
    return (items) => driveActionsFor({ items, capabilities, isSharedWithMe, isEffectiveOwnerOf }).filter(mayUse);
}

// Whether this viewer on this server may use a catalog row: a visitor only the rows marked for them, a guest none
// that a guest's route refuses, and a mail row only to someone with a mailbox here. A part of a message has one: the
// account that holds it, such as a team's, which is where the row acts.
export function useViewerMayUse(part?: MailPartRef): (row: ViewerFlags) => boolean {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const ownMailbox = useHasMailbox();
    const hasMailbox = part !== undefined || ownMailbox;
    return (row) =>
        user ? !(isGuest && row.guestDenied) && (hasMailbox || !row.mailOnly) : row.visitorAllowed === true;
}
