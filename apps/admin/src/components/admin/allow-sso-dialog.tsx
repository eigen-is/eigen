// Asks before members may sign in with SSO, from one member's detail or from the users toolbar for every member it may
// allow. Nothing in Admin takes the permission back, and the first SSO sign-in removes the account's password, 2FA and
// other sessions but no app password, so the question says that, and what to do first with an account that may not be
// its member's own.
// maySignInWithSso says who has that permission or has already linked an SSO sign-in.

import { useAllowSso } from '@workspace/lib/admin';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';

type AllowSsoDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    members: readonly AdminUserRow[];
};

export function AllowSsoDialog({ open, onOpenChange, members }: AllowSsoDialogProps) {
    const allowSso = useAllowSso();
    const [first] = members;
    const one = members.length === 1 ? first : undefined;
    return (
        <ConfirmDialog
            size="lg"
            open={open}
            onOpenChange={onOpenChange}
            title={`Allow SSO for ${one?.name ?? 'everyone'}`}
            description={`Allow ${one?.name ?? `${members.length} members`} to sign in with SSO? Their first SSO sign-in links to their account, removes its password and 2FA, and signs out their other browsers. App passwords keep working. If an account isn't really the person's own, delete it instead, and if you're not sure who knows its password, reset the password first.`}
            onConfirm={() => allowSso.mutateAsync(members.map((u) => u.id))}
            confirmText="Allow"
        />
    );
}

export function maySignInWithSso(user: AdminUserRow): boolean {
    return user.sso === 'linked' || user.sso === 'allowed';
}
