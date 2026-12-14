// The form that changes the user's password, on PageForm: the current one, the new one with a strength meter, and the
// choice to sign out all other browsers. Space's password page shows it. useChangePassword sends the change, and a done
// change returns to Space's start page.

import { useNavigate } from '@tanstack/react-router';
import { isWrongPassword, useChangePassword } from '@workspace/lib/auth';
import { FIELD_MESSAGES, MIN_PASSWORD_LENGTH, validatePasswordStrength } from '@workspace/lib/validation';
import { Checkbox } from '@workspace/ui/components/checkbox';
import { Label } from '@workspace/ui/components/label';
import { PageForm } from '@workspace/ui/components/layout/app';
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

            <div>
                <TextField
                    label="New password"
                    name="newPassword"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={setNewPassword}
                    problem={problems.newPassword}
                />
                {newPassword && <PasswordStrength strength={validatePasswordStrength(newPassword)} />}
            </div>

            <TextField
                label="Confirm new password"
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={setConfirmPassword}
                problem={problems.confirmPassword}
            />

            <div className="flex items-center gap-2">
                <Checkbox
                    id="revokeOtherSessions"
                    checked={revokeOtherSessions}
                    onCheckedChange={(checked) => setRevokeOtherSessions(checked === true)}
                />
                <Label htmlFor="revokeOtherSessions" className="cursor-pointer">
                    Sign out all other browsers
                </Label>
            </div>

            <p className="text-sm text-muted-foreground">
                Choose a strong password and don't reuse it for other accounts.
            </p>
        </PageForm>
    );
}

// The meter under the new password, for a strength between 0 and 1.
function PasswordStrength({ strength }: { strength: number }) {
    const [label, color] = strength < 0.4 ? STRENGTHS[0] : strength < 0.7 ? STRENGTHS[1] : STRENGTHS[2];
    return (
        <div className="mt-2 space-y-2">
            <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">Password strength:</span>
                <span className="text-xs font-medium">{label}</span>
            </div>
            <Progress value={strength * 100} className="h-1.5" indicatorClassName={color} />
        </div>
    );
}

const STRENGTHS = [
    ['Weak', 'bg-destructive'],
    ['Good', 'bg-chart-4'],
    ['Strong', 'bg-chart-2'],
] as const;
