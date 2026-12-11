// Asks before an admin signs someone out everywhere, for a lost device or a person who left. A user's detail opens it
// from its toolbar. It names what still lets the person back in: their password, which without 2FA also signs mail,
// calendar and file apps back in until a password reset; SSO, for a member who may use it, until the login system
// removes them; and for a guest, a code by email.

import { useSignOutEverywhere } from '@workspace/lib/admin';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';

type SignOutEverywhereDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    user: AdminUserRow;
    guest?: boolean;
};

export function SignOutEverywhereDialog({ open, onOpenChange, user, guest }: SignOutEverywhereDialogProps) {
    const signOutEverywhere = useSignOutEverywhere();
    return (
        <ConfirmDialog
            open={open}
            onOpenChange={onOpenChange}
            title={`Sign out ${user.name} everywhere`}
            description={<SignOutText user={user} guest={guest} />}
            onConfirm={async () => {
                await signOutEverywhere.mutateAsync(user.id);
            }}
            confirmText="Sign out everywhere"
            destructive
        />
    );
}

function SignOutText({ user, guest }: { user: AdminUserRow; guest?: boolean }) {
    const name = <strong>{user.name}</strong>;
    if (guest) return <>{name} is signed out in every browser and signs in again with a code by email.</>;
    // twoFactor is 'sso' exactly for an account without a password.
    if (user.twoFactor === 'sso') {
        return (
            <>
                {name} is signed out in every browser and their app passwords stop working. They can sign back in
                through your login system until you remove them there.
            </>
        );
    }
    // With 2FA on, mail, calendar and file apps take only app passwords, so the account password lets none back in.
    return (
        <>
            {user.twoFactor === 'on' ? (
                <>
                    {name} is signed out in every browser, their app passwords stop working, and browsers they trusted
                    ask for the 2FA code again. They can sign back in with their password and 2FA code; their mail,
                    calendar and file apps stay out until they make a new app password.
                </>
            ) : (
                <>
                    {name} is signed out in every browser and their app passwords stop working. Their password still
                    works, in a browser and in a mail, calendar or file app; only a password reset stops that.
                </>
            )}
            {(user.sso === 'linked' || user.sso === 'allowed') &&
                ' With SSO they can also sign back in through your login system until you remove them there.'}
        </>
    );
}
