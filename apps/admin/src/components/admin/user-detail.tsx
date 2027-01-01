// The detail of one account beside the list on the Admin app's users and guests pages. Its view shows the account's
// state, such as its role, 2FA and activity, then sections such as Sign-in, teams and backups, and a danger zone. Edit
// turns those rows into a form with each change beside its state: the role waits for Save, while Reactivate, Remove 2FA
// and Allow SSO ask and act at once. The owner's password and backups are the owner's alone, and Admin never ends the
// access of, or deletes, the owner's account or your own.

import { useNavigate } from '@tanstack/react-router';
import { useDeleteUser, useSetMemberRole } from '@workspace/lib/admin';
import { useAuth } from '@workspace/lib/auth';
import { formatDate, formatTimeAgo } from '@workspace/lib/date';
import type { AdminUserRow, AssignableRole } from '@workspace/lib/types/admin';
import { referenceOf } from '@workspace/lib/types/owner';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { DangerZone, DangerZoneRow } from '@workspace/ui/components/delete/danger-zone';
import { StorageUsageBars } from '@workspace/ui/components/home';
import { PageForm, SettingRow, SettingsRows, SettingsSection } from '@workspace/ui/components/layout/app';
import { UserDetailHero } from '@workspace/ui/components/user';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { useId, useState } from 'react';
import { AllowSsoDialog } from './allow-sso-dialog';
import { BackupSection } from './backup-section';
import { DeactivateDialog } from './deactivate-dialog';
import { DetailRow, DetailRows } from './detail-row';
import { MakeAdminDialog } from './make-admin-dialog';
import { RemoveTwoFactorDialog } from './remove-two-factor-dialog';
import { ResetPasswordDialog } from './reset-password-dialog';
import { ROLE_LABELS, RoleSelect } from './role-select';
import { SignOutEverywhereDialog } from './sign-out-everywhere-dialog';
import { UserTeamsSection } from './user-teams-section';

type UserDetailProps = {
    user: AdminUserRow;
    usage?: HomeSizeResponse;
    // A guest has no role, teams, storage or backup: it only reaches what others shared with it. It signs in with an
    // emailed code, so there is no password to reset.
    guest?: boolean;
};

export function UserDetail({ user, usage, guest }: UserDetailProps) {
    const { user: me } = useAuth();
    // Undefined until the first opening, so Edit takes the focus back after Cancel or Save, not as the page loads.
    const [editing, setEditing] = useState<boolean>();
    const [showMakeAdmin, setShowMakeAdmin] = useState(false);
    const [showResetPassword, setShowResetPassword] = useState(false);
    const [showSignOutEverywhere, setShowSignOutEverywhere] = useState(false);
    const [showDelete, setShowDelete] = useState(false);
    const activeChange = useDialogValue<boolean>();
    const deleteUser = useDeleteUser();
    const navigate = useNavigate();

    // The owner's role never changes here, and a guest has none.
    const editableRole = !guest && (user.role === 'member' || user.role === 'admin') ? user.role : undefined;
    const ownsPasswordAndBackups = !guest && canManagePasswordAndBackups(user, me?.id);
    const canEndAccess = user.role !== 'owner' && user.id !== me?.id;
    // Deactivate ended a guest's sign-ins, and a guest has nothing else to sign out.
    const canSignOut = canEndAccess && !(guest && user.deactivatedAt);
    const canReactivate = canEndAccess && !!user.deactivatedAt;
    const editable = !!editableRole || canReactivate || user.sso === 'eligible' || canRemoveTwoFactor(user);

    const handleDelete = async () => {
        await deleteUser.mutateAsync(user.id);
        await navigate({ to: guest ? '/guests' : '/users', search: {}, ignoreBlocker: true });
    };

    return (
        <div>
            <UserDetailHero
                name={user.name}
                reference={referenceOf({ id: user.id, email: user.email, isGuest: !!guest })}
                subtitle={user.email}
            />

            <SettingsSection
                title="Account"
                action={
                    editable &&
                    !editing && (
                        <Button
                            autoFocus={editing === false}
                            variant="outline"
                            size="sm"
                            onClick={() => setEditing(true)}
                            data-focus-key={ACCESS_FOCUS_KEY}
                        >
                            Edit
                        </Button>
                    )
                }
            >
                {editing ? (
                    <AccountForm
                        user={user}
                        guest={guest}
                        savedRole={editableRole}
                        onReactivate={canReactivate ? () => activeChange.openDialog(true) : undefined}
                        onDone={() => setEditing(false)}
                        onPromoteWithPassword={() => {
                            setEditing(false);
                            setShowMakeAdmin(true);
                        }}
                    />
                ) : (
                    <AccountRows user={user} guest={guest} />
                )}
            </SettingsSection>

            {/* Not tied to promotionNeedsPassword, which a failed promotion changes while the dialog stays open. */}
            {user.role !== null && (
                <MakeAdminDialog
                    open={showMakeAdmin}
                    onOpenChange={setShowMakeAdmin}
                    userId={user.id}
                    userName={user.name}
                />
            )}

            {(ownsPasswordAndBackups || canSignOut) && (
                <SettingsSection title="Sign-in">
                    <SettingsRows>
                        {ownsPasswordAndBackups && (
                            <SettingRow label="Password" description="Set a new one and share it with them.">
                                <Button variant="outline" onClick={() => setShowResetPassword(true)}>
                                    Reset password
                                </Button>
                                <ResetPasswordDialog
                                    open={showResetPassword}
                                    onOpenChange={setShowResetPassword}
                                    user={user}
                                />
                            </SettingRow>
                        )}
                        {canSignOut && (
                            <SettingRow label="Signed-in devices" description="For a lost device, or someone who left.">
                                <Button variant="outline" onClick={() => setShowSignOutEverywhere(true)}>
                                    Sign out everywhere
                                </Button>
                                <SignOutEverywhereDialog
                                    open={showSignOutEverywhere}
                                    onOpenChange={setShowSignOutEverywhere}
                                    user={user}
                                    guest={guest}
                                />
                            </SettingRow>
                        )}
                    </SettingsRows>
                </SettingsSection>
            )}

            {/* Only a member of the organization can join one of its teams. */}
            {!guest && user.role !== null && <UserTeamsSection user={user} />}

            {!guest && (
                <SettingsSection title="Storage">
                    {usage ? <StorageUsageBars data={usage} /> : <p className="text-sm text-muted-foreground">—</p>}
                </SettingsSection>
            )}

            {ownsPasswordAndBackups && <BackupSection ownerId={user.id} ownerName={user.name} />}

            {/* The server refuses to delete your own account or the owner's. */}
            {canEndAccess && (
                <>
                    <DangerZone>
                        {!user.deactivatedAt && (
                            <DangerZoneRow
                                description="Lock this user out of every sign-in, and keep their files and mail."
                                buttonLabel="Deactivate"
                                onClick={() => activeChange.openDialog(false)}
                                focusKey={ACCESS_FOCUS_KEY}
                            />
                        )}
                        <DangerZoneRow
                            description="Permanently delete this user account and all associated data."
                            buttonLabel="Delete user"
                            onClick={() => setShowDelete(true)}
                        />
                    </DangerZone>
                    <ConfirmDialog
                        size="lg"
                        open={showDelete}
                        onOpenChange={setShowDelete}
                        title="Delete user"
                        description={
                            <>
                                Delete <strong>{user.name}</strong>? Their files, emails, contacts and calendars are
                                deleted too. This cannot be undone.
                            </>
                        }
                        onConfirm={handleDelete}
                        confirmText="Delete"
                        destructive
                    />
                </>
            )}

            {activeChange.value !== undefined && (
                <DeactivateDialog
                    open={activeChange.open}
                    onOpenChange={activeChange.setOpen}
                    user={user}
                    guest={guest}
                    active={activeChange.value}
                />
            )}
        </div>
    );
}

type AccountFormProps = {
    user: AdminUserRow;
    guest?: boolean;
    // Absent for an account whose role doesn't change here, such as a guest.
    savedRole?: AssignableRole;
    // Present while the account is deactivated and may be reactivated.
    onReactivate?: () => void;
    onDone: () => void;
    onPromoteWithPassword: () => void;
};

// Mounted by Edit, so each opening starts from the role as it is saved. The draft compares with the role as it was at
// that opening, so a refresh that brings another admin's change never turns an untouched form into a change.
function AccountForm({ user, guest, savedRole, onReactivate, onDone, onPromoteWithPassword }: AccountFormProps) {
    const [initialRole] = useState(savedRole);
    const [role, setRole] = useState(savedRole);
    const setMemberRole = useSetMemberRole();

    const handleSave = async () => {
        if (!role || role === initialRole) return onDone();
        if (role === 'admin' && user.promotionNeedsPassword) return onPromoteWithPassword();
        await setMemberRole.mutateAsync({ userId: user.id, role });
        onDone();
    };

    return (
        <PageForm changed={role !== initialRole} onSubmit={handleSave} onCancel={onDone} submitLabel="Save">
            <AccountRows user={user} guest={guest} edit={{ role, onRoleChange: setRole, onReactivate }} />
        </PageForm>
    );
}

type AccountRowsProps = {
    user: AdminUserRow;
    guest?: boolean;
    // Set in the form: the role's select, and each row's action beside its state.
    edit?: {
        role?: AssignableRole;
        onRoleChange: (role: AssignableRole) => void;
        onReactivate?: () => void;
    };
};

// The account's state, one row each, in the same order in the view and in the form.
function AccountRows({ user, guest, edit }: AccountRowsProps) {
    const roleId = useId();
    return (
        <DetailRows>
            {!guest && (
                <DetailRow label="Role" htmlFor={edit?.role && roleId}>
                    {edit?.role ? (
                        <RoleSelect id={roleId} value={edit.role} onChange={edit.onRoleChange} className="w-32" />
                    ) : user.role === null ? (
                        <span className="text-muted-foreground">No organization</span>
                    ) : (
                        ROLE_LABELS[user.role]
                    )}
                </DetailRow>
            )}
            {user.sso && (
                <DetailRow label="Single sign-on">
                    <SsoState user={user} sso={user.sso} editing={!!edit} />
                </DetailRow>
            )}
            {!guest && (
                <DetailRow label="Two-factor">
                    <TwoFactorState user={user} editing={!!edit} />
                </DetailRow>
            )}
            {user.deactivatedAt && (
                <DetailRow label="Deactivated">
                    <span>{formatDate(user.deactivatedAt)}</span>
                    {edit?.onReactivate && (
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={edit.onReactivate}
                            data-focus-key={ACCESS_FOCUS_KEY}
                        >
                            Reactivate
                        </Button>
                    )}
                </DetailRow>
            )}
            <DetailRow label="Last active">{user.lastActiveAt ? formatTimeAgo(user.lastActiveAt) : '—'}</DetailRow>
            <DetailRow label="Joined">{formatDate(user.createdAt)}</DetailRow>
        </DetailRows>
    );
}

// Deactivate and Reactivate draw each other away, so the focus goes from the one to the other as the question closes:
// to Reactivate in the form, or to Edit, which opens it, in the view.
const ACCESS_FOCUS_KEY = 'user-access';

const TWO_FACTOR_STATE: Record<AdminUserRow['twoFactor'], string> = { on: 'On', off: 'Off', sso: 'Through SSO' };

function TwoFactorState({ user, editing }: { user: AdminUserRow; editing: boolean }) {
    const [showRemove, setShowRemove] = useState(false);
    return (
        <>
            <span>{TWO_FACTOR_STATE[user.twoFactor]}</span>
            {editing && canRemoveTwoFactor(user) && (
                <Button variant="outline" size="sm" onClick={() => setShowRemove(true)}>
                    Remove 2FA
                </Button>
            )}
            {/* Not tied to twoFactor, which someone else's removal changes while the dialog stays open. */}
            <RemoveTwoFactorDialog open={showRemove} onOpenChange={setShowRemove} user={user} />
        </>
    );
}

type SsoLink = NonNullable<AdminUserRow['sso']>;

const SSO_STATE: Record<SsoLink, string> = {
    linked: 'Signs in with SSO',
    allowed: 'Allowed',
    eligible: 'Not allowed',
};

function SsoState({ user, sso, editing }: { user: AdminUserRow; sso: SsoLink; editing: boolean }) {
    const [showAllowSso, setShowAllowSso] = useState(false);
    return (
        <>
            <span>{SSO_STATE[sso]}</span>
            {editing && sso === 'eligible' && (
                <Button variant="outline" size="sm" onClick={() => setShowAllowSso(true)}>
                    Allow SSO
                </Button>
            )}
            {/* Not tied to sso, which someone else's allow changes while the dialog stays open. */}
            <AllowSsoDialog open={showAllowSso} onOpenChange={setShowAllowSso} members={[user]} />
        </>
    );
}

// Admin takes 2FA off a member only: an admin's or the owner's comes off with their own password.
function canRemoveTwoFactor(user: AdminUserRow): boolean {
    return user.twoFactor === 'on' && user.role === 'member';
}

function canManagePasswordAndBackups(user: AdminUserRow, myId: string | undefined): boolean {
    return user.role !== 'owner' || user.id === myId;
}
