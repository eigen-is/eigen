// Asks before an admin signs someone out everywhere, for a lost device or a person who left. A user's detail opens it
// from its toolbar. It says what still lets the person back in, such as their password while 2FA is off, the login
// system for one who may use SSO, or a code by email for a guest. For a deactivated account it says what this deletes.

import { useSignOutEverywhere } from '@workspace/lib/admin';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { maySignInWithSso } from './allow-sso-dialog';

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
    if (user.deactivatedAt) {
        if (guest) {
            return (
                <>{name} is deactivated, so they are already signed out and can't sign in until you reactivate them.</>
            );
        }
        return (
            <>
                {name} is deactivated, so this deletes their app passwords
                {user.twoFactor === 'on' && ' and makes trusted browsers ask for the 2FA code again'}. After you
                reactivate them they make new app passwords.
            </>
        );
    }
    if (guest) return <>{name} is signed out in every browser and signs in again with a code by email.</>;
    return (
        <>
            {name} is signed out in every browser
            {user.twoFactor === 'on'
                ? ', their app passwords stop working and trusted browsers ask for the 2FA code again. Their mail, calendar and file apps stay out until they make a new app password.'
                : ' and their app passwords stop working.'}
            {user.twoFactor === 'off' &&
                ' Their password still works, in a browser and in their mail, calendar and file apps, until you reset it.'}
            {maySignInWithSso(user) && ' Your login system lets them back in until you remove them there.'}
        </>
    );
}
