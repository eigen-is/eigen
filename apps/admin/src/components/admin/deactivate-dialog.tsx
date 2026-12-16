// Asks before an admin deactivates someone who left, or reactivates them. A user's detail opens it from its danger
// zone, or from its Deactivated row. Deactivate is red and names what stops, every sign-in, the connected mail apps and,
// when this server keeps their mailbox, the mail to their address, and what stays, the person's data; for a guest, the
// code by email and what was shared with them. Reactivate says they sign in again as before.

import { useSetUserActive } from '@workspace/lib/admin';
import { usePublicConfig } from '@workspace/lib/public';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { addressDomain } from '@workspace/lib/validation';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';

type DeactivateDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    user: AdminUserRow;
    guest?: boolean;
    // What the admin chose as the dialog opened, so its words stay while it closes over the changed row.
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
            description={<ActiveText name={user.name} email={user.email} guest={guest} active={active} />}
            onConfirm={() => setUserActive.mutateAsync({ userId: user.id, active })}
            confirmText={verb}
            destructive={!active}
        />
    );
}

type ActiveTextProps = { name: string; email: string; guest?: boolean; active: boolean };

function ActiveText({ name, email, guest, active }: ActiveTextProps) {
    const { data: config } = usePublicConfig();
    // Postfix refuses mail only for a mailbox it keeps: hosted mail, on the mail domain, not a sign-in provider's.
    const hostedMailbox = !!config?.mailEnabled && addressDomain(email) === config.mailDomain;
    const bold = <strong>{name}</strong>;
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
                {hostedMailbox && ' Mail sent to them is refused, so its sender learns they left.'}
            </span>
        </>
    );
}
