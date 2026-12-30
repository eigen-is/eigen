// The form that changes the user's password, on PageForm: the current one, the new one with a strength meter, and the
// choice to sign out all other browsers. Space's password page shows it. useChangePassword sends the change, and a done
// change returns to Space's start page.

import { useNavigate } from '@tanstack/react-router';
import { isWrongPassword, useChangePassword } from '@workspace/lib/auth';
import { FIELD_MESSAGES, MIN_PASSWORD_LENGTH, validatePasswordStrength } from '@workspace/lib/validation';
import { PageForm, SettingsRows, SettingsSection, SwitchRow } from '@workspace/ui/components/layout/app';
import { Progress } from '@workspace/ui/components/progress';
import { TextField } from '@workspace/ui/components/text-field';
import { useState } from 'react';

export function ChangePassword() {
    const navigate = useNavigate();
    const changePassword = useChangePassword();
    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [revokeOtherSessions, setRevokeOtherSessions] = useState(true);

    const problems = {
        currentPassword: !currentPassword && 'Current password is required',
        newPassword: newPassword.length < MIN_PASSWORD_LENGTH && FIELD_MESSAGES.passwordTooShort,
        confirmPassword: confirmPassword !== newPassword && FIELD_MESSAGES.passwordsDiffer,
    };

    const onSubmit = async () => {
        if (Object.values(problems).some(Boolean)) return false;
        try {
            await changePassword.mutateAsync({ currentPassword, newPassword, revokeOtherSessions });
        } catch (error) {
            if (isWrongPassword(error)) return false;
            throw error;
        }
        await navigate({ to: '/', ignoreBlocker: true });
    };

    return (
        <PageForm
            changed={!!(currentPassword || newPassword || confirmPassword) || !revokeOtherSessions}
            onSubmit={onSubmit}
            submitLabel="Change password"
        >
            <SettingsSection>
                <SettingsRows>
                    <TextField
                        label="Current password"
                        name="currentPassword"
                        type="password"
                        autoComplete="current-password"
                        value={currentPassword}
                        onChange={(value) => {
                            setCurrentPassword(value);
                            if (changePassword.error) changePassword.reset();
                        }}
                        problem={problems.currentPassword}
                        error={isWrongPassword(changePassword.error) && changePassword.error.message}
                    />
                    <TextField
                        label="New password"
                        description={`At least ${MIN_PASSWORD_LENGTH} characters. Don't reuse it for other accounts.`}
                        name="newPassword"
                        type="password"
                        autoComplete="new-password"
                        value={newPassword}
                        onChange={setNewPassword}
                        problem={problems.newPassword}
                        status={newPassword && <PasswordStrength strength={validatePasswordStrength(newPassword)} />}
                    />
                    <TextField
                        label="Confirm new password"
                        name="confirmPassword"
                        type="password"
                        autoComplete="new-password"
                        value={confirmPassword}
                        onChange={setConfirmPassword}
                        problem={problems.confirmPassword}
                    />
                    <SwitchRow
                        label="Sign out all other browsers"
                        description="Your mail, calendar and file apps stay signed in."
                        checked={revokeOtherSessions}
                        onChange={setRevokeOtherSessions}
                    />
                </SettingsRows>
            </SettingsSection>
        </PageForm>
    );
}

// The meter under the new password, for a strength between 0 and 1.
function PasswordStrength({ strength }: { strength: number }) {
    const [label, color] = strength < 0.4 ? STRENGTHS[0] : strength < 0.7 ? STRENGTHS[1] : STRENGTHS[2];
    return (
        <div className="space-y-1.5">
            <Progress
                aria-label="Password strength"
                value={strength * 100}
                className="h-1.5"
                indicatorClassName={color}
            />
            <div className="flex justify-between text-xs text-muted-foreground">
                <span>Password strength</span>
                <span>{label}</span>
            </div>
        </div>
    );
}

const STRENGTHS = [
    ['Weak', 'bg-destructive'],
    ['Good', 'bg-warning'],
    ['Strong', 'bg-success'],
] as const;
