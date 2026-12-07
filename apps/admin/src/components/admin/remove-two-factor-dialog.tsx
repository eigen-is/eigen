// Asks before an admin turns off a user's 2FA, for someone who lost their authenticator and recovery codes. A user's
// detail opens it from its toolbar. It says what the removal leaves open: a sign-in with the password alone, and the
// account password in the person's mail, calendar and file apps until they set 2FA up again.

import { useRemoveTwoFactor } from '@workspace/lib/admin';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';

type RemoveTwoFactorDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    user: AdminUserRow;
};

export function RemoveTwoFactorDialog({ open, onOpenChange, user }: RemoveTwoFactorDialogProps) {
    const removeTwoFactor = useRemoveTwoFactor();
    return (
        <ConfirmDialog
            open={open}
            onOpenChange={onOpenChange}
            title={`Remove 2FA for ${user.name}`}
            description={`${user.name} then signs in with their password alone and can set up 2FA again. Until they do, their mail, calendar and file apps accept their account password too. An email lets them know that their 2FA was removed.`}
            onConfirm={async () => {
                await removeTwoFactor.mutateAsync(user.id);
            }}
            confirmText="Remove 2FA"
        />
    );
}
