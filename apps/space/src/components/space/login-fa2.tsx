// The second sign-in step for a user with two-factor authentication: a code from their app, or one of their
// recovery codes, each its own form, so switching opens the other on its field. A wrong code reads under the field;
// any other refusal is its hook's toast. After it, the user goes back to the page that sent them to sign in. A sign-in
// that expired before its code came starts over at the password, with the same way back.

import { useNavigate } from '@tanstack/react-router';
import { isExpiredSignIn, isWrongCode, loadIntoSession, useVerifyBackupCode, useVerifyTotp } from '@workspace/lib/auth';
import { SIGN_IN_CODE_LENGTH } from '@workspace/lib/constants/auth';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import { Bar, BrandName, Ket } from '@workspace/ui/components/braket';
import { Button } from '@workspace/ui/components/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@workspace/ui/components/card';
import { Checkbox } from '@workspace/ui/components/checkbox';
import { FormShell } from '@workspace/ui/components/form-shell';
import { Label } from '@workspace/ui/components/label';
import { useApp } from '@workspace/ui/components/layout/app';
import { TextField } from '@workspace/ui/components/text-field';
import { useDialogPending } from '@workspace/ui/hooks/use-dialog-pending';
import { useId, useState } from 'react';

type Mode = 'totp' | 'backup';

const MODES = {
    totp: {
        problemOf: (code: string) => code.length !== SIGN_IN_CODE_LENGTH && FIELD_MESSAGES.codeIncomplete,
        label: 'Verification code',
        description: 'Enter the code from your authenticator app',
        input: {
            placeholder: 'Enter 6-digit code',
            maxLength: SIGN_IN_CODE_LENGTH,
            inputMode: 'numeric',
            autoComplete: 'one-time-code',
        },
        submitLabel: 'Verify',
        switchLabel: 'Use a recovery code instead',
        other: 'backup',
    },
    backup: {
        problemOf: (code: string) => !code && 'Recovery code is required',
        label: 'Recovery code',
        description: 'Enter one of your saved recovery codes',
        input: {},
        submitLabel: 'Verify with recovery code',
        switchLabel: 'Use authenticator app instead',
        other: 'totp',
    },
} as const;

// `redirect` is the page that sent the user to sign in.
export function LoginFa2Page({ redirect }: { redirect?: string }) {
    const { appName } = useApp();
    const [mode, setMode] = useState<Mode>('totp');

    return (
        <div className="flex w-full h-[calc(100vh-64px)] items-center justify-center">
            <Card className="w-full max-w-md">
                <CardHeader className="text-center">
                    <CardTitle className="eigen-heading">
                        <span className="font-medium">
                            <BrandName />
                        </span>
                        <span className="font-normal text-app">
                            <Bar />
                            {appName}
                            <Ket />
                        </span>
                    </CardTitle>
                    <CardDescription>Your account is protected with two-factor authentication</CardDescription>
                </CardHeader>
                <CardContent>
                    <CodeForm key={mode} mode={mode} redirect={redirect} onSwitch={() => setMode(MODES[mode].other)} />
                </CardContent>
            </Card>
        </div>
    );
}

function CodeForm({ mode, redirect, onSwitch }: { mode: Mode; redirect?: string; onSwitch: () => void }) {
    const verifyTotp = useVerifyTotp();
    const verifyBackupCode = useVerifyBackupCode();
    const verify = mode === 'totp' ? verifyTotp : verifyBackupCode;
    const { problemOf, label, description, input, submitLabel, switchLabel } = MODES[mode];
    const { pending, run } = useDialogPending();
    const navigate = useNavigate();

    const [code, setCode] = useState('');
    const [trustDevice, setTrustDevice] = useState(false);
    const trustId = useId();
    const problem = problemOf(code);

    const onSubmit = async () => {
        if (problem) return false;
        try {
            await verify.mutateAsync({ code, trustDevice });
        } catch (error) {
            if (isExpiredSignIn(error)) {
                await navigate({ to: '/login', search: { redirect } });
                return;
            }
            if (isWrongCode(error)) return false;
            throw error;
        }
        await loadIntoSession(redirect || '/');
    };

    return (
        <FormShell autoFocus className="space-y-6" onSubmit={() => run(onSubmit)}>
            <TextField
                label={label}
                name="code"
                description={description}
                {...input}
                value={code}
                onChange={(value) => {
                    setCode(value);
                    if (verify.error) verify.reset();
                }}
                problem={problem}
                error={isWrongCode(verify.error) && verify.error.message}
            />

            <div className="flex items-start gap-3">
                <Checkbox
                    id={trustId}
                    aria-describedby={`${trustId}-description`}
                    checked={trustDevice}
                    onCheckedChange={(checked) => setTrustDevice(checked === true)}
                />
                <div className="space-y-1 leading-none">
                    <Label htmlFor={trustId}>Trust this device</Label>
                    <p id={`${trustId}-description`} className="text-sm text-muted-foreground">
                        Don't ask for verification on this device for 30 days
                    </p>
                </div>
            </div>

            <Button type="submit" className="w-full" pending={pending}>
                {submitLabel}
            </Button>

            <div className="text-center">
                <Button variant="link" size="sm" onClick={onSwitch}>
                    {switchLabel}
                </Button>
            </div>
        </FormShell>
    );
}
