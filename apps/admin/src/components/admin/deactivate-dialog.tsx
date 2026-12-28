// Asks before an admin deactivates someone who left, or reactivates them. A user's detail opens it from its danger
// zone, or from its Deactivated row. Deactivate is red and names what stops, such as every sign-in, and what stays,
// such as the person's files. Reactivate says they sign in again as before.

import { useSetUserActive } from '@workspace/lib/admin';
import { useHasMailbox } from '@workspace/lib/public';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';

type DeactivateDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    user: AdminUserRow;
    guest?: boolean;
    // What the admin chose as the dialog opened, so its words stay when the row changes while the save runs.
    active: boolean;
};

export function DeactivateDialog({ open, onOpenChange, user, guest, active }: DeactivateDialogProps) {
    const setUserActive = useSetUserActive();
    const verb = active ? 'Reactivate' : 'Deactivate';
    return (
        <ConfirmDialog
            size="lg"
            open={open}
            onOpenChange={onOpenChange}
            title={`${verb} ${user.name}`}
            description={<ActiveText user={user} guest={guest} active={active} />}
            onConfirm={() => setUserActive.mutateAsync({ userId: user.id, active })}
            confirmText={verb}
            destructive={!active}
        />
    );
}

function ActiveText({ user, guest, active }: { user: AdminUserRow; guest?: boolean; active: boolean }) {
    const hasMailbox = useHasMailbox(user.email);
    const bold = <strong>{user.name}</strong>;
    if (active) {
        return guest ? <>{bold} can sign in again with a code by email.</> : <>{bold} can sign in again as before.</>;
    }
    if (guest) {
        return (
            <>
                {bold} is signed out and can't sign in with a code by email until you reactivate them.
                <span className="mt-2 block">What was shared with them stays shared.</span>
            </>
        );
    }
    return (
        <>
            {bold} is signed out everywhere and can't sign in again, in a browser or in a mail, calendar or file app,
            until you reactivate the account. Connected mail apps are disconnected.
            <span className="mt-2 block">
                Their files, mail and calendars stay.
                {hasMailbox &&
                    ' New mail to their address is refused until you reactivate them, and the sender gets an error.'}
            </span>
        </>
    );
}
