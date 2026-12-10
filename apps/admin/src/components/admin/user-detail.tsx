// The detail of one account, shown beside the list on the Admin app's users and guests pages: its role, SSO and 2FA
// state and activity, then its teams, storage and backups as sections, and a danger zone that deletes it. A role change
// waits for its own Save, and leaving with one unsaved asks first. The toolbar resets a password and removes someone
// else's 2FA, since Space asks for a password before one's own. The owner's backups and password are the owner's
// alone, Admin never removes the owner's 2FA, and the owner's account has no delete.

import { useNavigate } from '@tanstack/react-router';
import { useDeleteUser, useSetMemberRole } from '@workspace/lib/admin';
import { useAuth } from '@workspace/lib/auth';
import { formatDate, formatTimeAgo } from '@workspace/lib/date';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { referenceOf } from '@workspace/lib/types/owner';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import { Badge } from '@workspace/ui/components/badge';
import { Button } from '@workspace/ui/components/button';
import { DangerZone } from '@workspace/ui/components/delete/danger-zone';
import { FormShell } from '@workspace/ui/components/form-shell';
import { StorageUsageBars } from '@workspace/ui/components/home';
import { DetailSection, LeaveGuard } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select';
import { Separator } from '@workspace/ui/components/separator';
import { UserDetailHero } from '@workspace/ui/components/user';
import { useDialogPending } from '@workspace/ui/hooks/use-dialog-pending';
import { KeyRound, ShieldOff } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { AllowSsoDialog } from './allow-sso-dialog';
import { BackupSection } from './backup-section';
import { MakeAdminDialog } from './make-admin-dialog';
import { RemoveTwoFactorDialog } from './remove-two-factor-dialog';
import { ResetPasswordDialog } from './reset-password-dialog';
import { UserTeamsSection } from './user-teams-section';

type UserDetailToolbarProps = {
    user: AdminUserRow;
    // A guest signs in with an emailed code, so there is no password to reset.
    guest?: boolean;
};

export function UserDetailToolbar({ user, guest }: UserDetailToolbarProps) {
    const { user: me } = useAuth();
    const [showResetPassword, setShowResetPassword] = useState(false);
    const [showRemoveTwoFactor, setShowRemoveTwoFactor] = useState(false);

    return (
        <div className="flex items-center gap-1 ml-auto">
            {!guest && canManagePasswordAndBackups(user, me?.id) && (
                <>
                    <TooltipButton
                        icon={KeyRound}
                        tooltipText="Reset password"
                        onClick={() => setShowResetPassword(true)}
                    />
                    <ResetPasswordDialog open={showResetPassword} onOpenChange={setShowResetPassword} user={user} />
                </>
            )}
            {canRemoveTwoFactor(user, me?.id) && (
                <TooltipButton icon={ShieldOff} tooltipText="Remove 2FA" onClick={() => setShowRemoveTwoFactor(true)} />
            )}
            {/* Not tied to twoFactor, which someone else's removal changes while the dialog stays open. */}
            <RemoveTwoFactorDialog open={showRemoveTwoFactor} onOpenChange={setShowRemoveTwoFactor} user={user} />
        </div>
    );
}

type UserDetailProps = {
    user: AdminUserRow;
    usage?: HomeSizeResponse;
    // A guest has no role, teams, storage or backup: it only reaches what others shared with it.
    guest?: boolean;
};

export function UserDetail({ user, usage, guest }: UserDetailProps) {
    const { user: me } = useAuth();
    const [draftRole, setDraftRole] = useState(user.role);
    const [showMakeAdmin, setShowMakeAdmin] = useState(false);
    const setRole = useSetMemberRole();
    const { pending, run } = useDialogPending();
    const deleteUser = useDeleteUser();
    const navigate = useNavigate();
    const roleId = useId();

    const hasChanges = draftRole !== user.role;

    useEffect(() => {
        setDraftRole(user.role);
    }, [user.role]);

    const handleSave = async () => {
        // The owner, and a user with no organization row, have no select to change the draft with.
        if (!draftRole || draftRole === 'owner') return;
        if (draftRole === 'admin' && user.promotionNeedsPassword) {
            setShowMakeAdmin(true);
            return;
        }
        await setRole.mutateAsync({ userId: user.id, role: draftRole });
    };

    const handleDelete = async () => {
        await deleteUser.mutateAsync(user.id);
        await navigate({ to: guest ? '/guests' : '/users', search: {}, ignoreBlocker: true });
    };

    return (
        <div className="space-y-6">
            <UserDetailHero
                name={user.name}
                reference={referenceOf({ id: user.id, email: user.email, isGuest: !!guest })}
                subtitle={user.email}
            />

            <FormShell className="space-y-6" onSubmit={() => (hasChanges ? run(handleSave) : undefined)}>
                <div className="space-y-4">
                    {!guest && (
                        <div className="flex items-center justify-between gap-3">
                            <label htmlFor={roleId} className="text-sm text-muted-foreground">
                                Role
                            </label>
                            {user.role === null ? (
                                <span className="text-sm text-muted-foreground">No organization</span>
                            ) : user.role === 'owner' ? (
                                <Badge variant="default">owner</Badge>
                            ) : (
                                <Select
                                    value={draftRole ?? undefined}
                                    // The two items below are the whole of what this can hand back.
                                    onValueChange={(value) => setDraftRole(value === 'admin' ? 'admin' : 'member')}
                                >
                                    <SelectTrigger id={roleId} className="w-32">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="admin">Admin</SelectItem>
                                        <SelectItem value="member">Member</SelectItem>
                                    </SelectContent>
                                </Select>
                            )}
                        </div>
                    )}
                    {user.sso && (
                        <div className="flex items-center justify-between gap-3">
                            <span className="text-sm text-muted-foreground">Single sign-on</span>
                            <SsoState user={user} />
                        </div>
                    )}
                    {!guest && (
                        <div className="flex items-center justify-between gap-3">
                            <span className="text-sm text-muted-foreground">Two-factor</span>
                            <span className="text-sm">{TWO_FACTOR_STATE[user.twoFactor]}</span>
                        </div>
                    )}
                    <div className="flex items-center justify-between gap-3">
                        <span className="text-sm text-muted-foreground">Last active</span>
                        <span className="text-sm">{user.lastActiveAt ? formatTimeAgo(user.lastActiveAt) : '—'}</span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                        <span className="text-sm text-muted-foreground">Joined</span>
                        <span className="text-sm">{formatDate(user.createdAt)}</span>
                    </div>
                </div>

                {hasChanges && (
                    <div className="flex items-center justify-end gap-2">
                        <Button variant="outline" onClick={() => setDraftRole(user.role)} disabled={pending}>
                            Cancel
                        </Button>
                        <Button type="submit" pending={pending}>
                            Save
                        </Button>
                    </div>
                )}
                <LeaveGuard active={hasChanges} />
            </FormShell>

            {/* Not tied to promotionNeedsPassword, which a failed promotion changes while the dialog stays open. */}
            {user.role !== null && (
                <MakeAdminDialog
                    open={showMakeAdmin}
                    onOpenChange={setShowMakeAdmin}
                    userId={user.id}
                    userName={user.name}
                />
            )}

            {/* Only a member of the organization can join one of its teams. */}
            {!guest && user.role !== null && (
                <>
                    <Separator />
                    <UserTeamsSection user={user} />
                </>
            )}

            {!guest && (
                <>
                    <Separator />
                    <DetailSection label="Storage">
                        {usage ? <StorageUsageBars data={usage} /> : <p className="text-muted-foreground">—</p>}
                    </DetailSection>

                    {canManagePasswordAndBackups(user, me?.id) && (
                        <>
                            <Separator />
                            <BackupSection ownerId={user.id} />
                        </>
                    )}
                </>
            )}

            {/* DangerZone brings its own top rule. */}
            {user.role !== 'owner' && (
                <DangerZone
                    description="Permanently delete this user account and all associated data."
                    buttonLabel="Delete user"
                    confirmTitle="Delete user"
                    confirmDescription={
                        <>
                            Permanently delete <strong>{user.name}</strong> and all their data? This removes the user
                            account, files, emails, contacts, and calendars. This cannot be undone.
                        </>
                    }
                    onConfirm={handleDelete}
                />
            )}
        </div>
    );
}

const TWO_FACTOR_STATE: Record<AdminUserRow['twoFactor'], string> = { on: 'On', off: 'Off', sso: 'Through SSO' };

function SsoState({ user }: { user: AdminUserRow }) {
    const [showAllowSso, setShowAllowSso] = useState(false);
    if (user.sso === 'linked') return <span className="text-sm">Signs in with SSO</span>;
    if (user.sso === 'allowed') return <span className="text-sm">Allowed</span>;
    return (
        <>
            <Button variant="outline" size="sm" onClick={() => setShowAllowSso(true)}>
                Allow SSO
            </Button>
            <AllowSsoDialog open={showAllowSso} onOpenChange={setShowAllowSso} members={[user]} />
        </>
    );
}

function canManagePasswordAndBackups(user: AdminUserRow, myId: string | undefined): boolean {
    return user.role !== 'owner' || user.id === myId;
}

function canRemoveTwoFactor(user: AdminUserRow, myId: string | undefined): boolean {
    return user.twoFactor === 'on' && user.role !== 'owner' && user.id !== myId;
}
