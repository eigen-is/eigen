// The steps that turn two-factor on (confirm the password, scan the QR code or type the key into an authenticator app,
// check a code, save the recovery codes), which TwoFactorSetup shows one by one, and the form of Space's two-factor
// page that turns it off again. Each step's form sends its own request. A wrong password or code reads under its field, and leaving
// the codes step asks first, since those codes show only once. Turning it on signs the account's other browsers out,
// which the codes step says.

import { isWrongCode, isWrongPassword, useDisable2FA, useInitialize2FA, useVerifyTotp } from '@workspace/lib/auth';
import { copyToClipboard } from '@workspace/lib/clipboard';
import { SIGN_IN_CODE_LENGTH } from '@workspace/lib/constants/auth';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import { Alert, AlertDescription } from '@workspace/ui/components/alert';
import { Button } from '@workspace/ui/components/button';
import { Card, CardContent } from '@workspace/ui/components/card';
import { CopyInput } from '@workspace/ui/components/copy-input';
import { FormShell } from '@workspace/ui/components/form-shell';
import { LeaveGuard, PageFooter, SettingRow, SettingsRows, SettingsSection } from '@workspace/ui/components/layout/app';
import { TextField } from '@workspace/ui/components/text-field';
import { useDialogPending } from '@workspace/ui/hooks/use-dialog-pending';
import { Copy } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useState } from 'react';

export type TwoFactorSecret = { totpURI: string; backupCodes: string[] };

export function TwoFactorPasswordStep({
    onEnabled,
    onSignOut,
}: {
    onEnabled: (secret: TwoFactorSecret) => void;
    // Set where the setup is all the person can do, so signing out is the only way back.
    onSignOut?: () => void;
}) {
    const initialize2FA = useInitialize2FA();
    const { pending, run } = useDialogPending();
    const [password, setPassword] = useState('');
    const problem = !password && 'Password is required';

    const onSubmit = async () => {
        if (problem) return false;
        try {
            onEnabled(await initialize2FA.mutateAsync(password));
        } catch (error) {
            if (isWrongPassword(error)) return false;
            throw error;
        }
    };

    return (
        <FormShell autoFocus className="space-y-6" onSubmit={() => run(onSubmit)}>
            <SettingsSection description="Two-factor authentication adds an extra layer of security to your account. Once enabled, you'll need both your password and a verification code from your authenticator app to sign in.">
                <SettingsRows>
                    <TextField
                        label="Current password"
                        name="password"
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(value) => {
                            setPassword(value);
                            if (initialize2FA.error) initialize2FA.reset();
                        }}
                        problem={problem}
                        error={isWrongPassword(initialize2FA.error) && initialize2FA.error.message}
                    />
                </SettingsRows>
            </SettingsSection>

            <PageFooter>
                {onSignOut && (
                    <Button variant="outline" onClick={onSignOut} disabled={pending}>
                        Sign out
                    </Button>
                )}
                <Button type="submit" pending={pending}>
                    Enable two-factor authentication
                </Button>
            </PageFooter>
        </FormShell>
    );
}

export function TwoFactorQrStep({
    totpURI,
    onBack,
    onContinue,
}: {
    totpURI: string;
    onBack: () => void;
    onContinue: () => void;
}) {
    return (
        <div className="space-y-6">
            <SettingsSection
                title="Scan the QR code"
                description="Use an authenticator app, such as Google Authenticator, Authy or Microsoft Authenticator."
            >
                <Card className="border-dashed">
                    <CardContent className="flex items-center justify-center p-6">
                        <div className="w-48 h-48 flex items-center justify-center">
                            <QRCodeSVG value={totpURI} size={192} />
                        </div>
                    </CardContent>
                </Card>
            </SettingsSection>

            <SettingsSection title="Or enter the setup key" description="For an app that can't scan the QR code.">
                <SettingsRows>
                    <CopyInput
                        label="Setup key"
                        value={new URL(totpURI).searchParams.get('secret') ?? ''}
                        successMessage="Setup key copied to clipboard"
                    />
                </SettingsRows>
            </SettingsSection>

            <PageFooter>
                <Button variant="outline" onClick={onBack}>
                    Back
                </Button>
                <Button autoFocus onClick={onContinue}>
                    Continue
                </Button>
            </PageFooter>
        </div>
    );
}

export function TwoFactorVerifyStep({ onBack, onVerified }: { onBack: () => void; onVerified: () => void }) {
    const verifyTotp = useVerifyTotp();
    const { pending, run } = useDialogPending();
    const [code, setCode] = useState('');
    const problem = code.length !== SIGN_IN_CODE_LENGTH && FIELD_MESSAGES.codeIncomplete;

    const onSubmit = async () => {
        if (problem) return false;
        try {
            await verifyTotp.mutateAsync({ code });
        } catch (error) {
            if (isWrongCode(error)) return false;
            throw error;
        }
        onVerified();
    };

    return (
        <FormShell autoFocus className="space-y-6" onSubmit={() => run(onSubmit)}>
            <SettingsSection>
                <SettingsRows>
                    <TextField
                        label="Verification code"
                        name="verificationCode"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={SIGN_IN_CODE_LENGTH}
                        value={code}
                        onChange={(value) => {
                            setCode(value);
                            if (verifyTotp.error) verifyTotp.reset();
                        }}
                        description={`The ${SIGN_IN_CODE_LENGTH}-digit code from your authenticator app.`}
                        problem={problem}
                        error={isWrongCode(verifyTotp.error) && verifyTotp.error.message}
                    />
                </SettingsRows>
            </SettingsSection>

            <PageFooter>
                <Button variant="outline" onClick={onBack} disabled={pending}>
                    Back
                </Button>
                <Button type="submit" pending={pending}>
                    Verify and enable
                </Button>
            </PageFooter>
        </FormShell>
    );
}

export function TwoFactorCodesStep({ backupCodes, onSaved }: { backupCodes: readonly string[]; onSaved: () => void }) {
    return (
        <div className="space-y-6">
            <SettingsSection>
                <Alert>
                    <AlertDescription>
                        Save these recovery codes somewhere safe, such as a password manager. You won't be able to see
                        them again. If you lose your authenticator app, each code signs you in once.
                    </AlertDescription>
                </Alert>

                <Card>
                    <CardContent className="p-4">
                        <div className="grid grid-cols-2 gap-2 font-mono text-sm">
                            {backupCodes.map((code) => (
                                <div key={code} className="px-3 py-2 bg-muted rounded-md text-center">
                                    {code}
                                </div>
                            ))}
                        </div>
                    </CardContent>
                </Card>

                <p className="text-sm text-muted-foreground">
                    Your other browsers are signed out. Mail and calendar apps stay connected.
                </p>
            </SettingsSection>

            <PageFooter>
                <Button
                    variant="outline"
                    onClick={() => copyToClipboard(backupCodes.join('\n'), 'Recovery codes copied to clipboard')}
                >
                    <Copy />
                    Copy all codes
                </Button>
                <Button onClick={onSaved}>I've saved my recovery codes</Button>
            </PageFooter>

            <LeaveGuard active question={LEAVE_CODES_QUESTION} />
        </div>
    );
}

const LEAVE_CODES_QUESTION = {
    title: 'Leave without your recovery codes?',
    description: "These codes show only once. Without them you can't sign in if you lose your authenticator app.",
    cancelText: 'Stay',
    confirmText: 'Leave',
};

// The state once two-factor is on, with "Disable two-factor authentication" beside it, which asks for the password first.
export function TwoFactorDisable() {
    const disable2FA = useDisable2FA();
    const { pending, run } = useDialogPending();
    // Undefined until the first opening, so the button takes the focus back after Cancel and not as the page loads.
    const [open, setOpen] = useState<boolean>();
    const [password, setPassword] = useState('');
    const problem = !password && 'Password is required';

    const close = () => {
        setOpen(false);
        setPassword('');
        disable2FA.reset();
    };

    const onSubmit = async () => {
        if (problem) return false;
        try {
            await disable2FA.mutateAsync(password);
        } catch (error) {
            if (isWrongPassword(error)) return false;
            throw error;
        }
        close();
    };

    if (!open) {
        return (
            <SettingsSection>
                <SettingsRows>
                    <SettingRow
                        label="Two-factor authentication is on"
                        description="Signing in takes your password and a code from your authenticator app."
                    >
                        <Button autoFocus={open === false} variant="destructive" onClick={() => setOpen(true)}>
                            Disable two-factor authentication
                        </Button>
                    </SettingRow>
                </SettingsRows>
            </SettingsSection>
        );
    }

    return (
        <FormShell autoFocus className="space-y-6" onSubmit={() => run(onSubmit)}>
            <SettingsSection>
                <SettingsRows>
                    <TextField
                        label="Confirm your password"
                        description="Turns two-factor authentication off."
                        name="password"
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(value) => {
                            setPassword(value);
                            if (disable2FA.error) disable2FA.reset();
                        }}
                        problem={problem}
                        error={isWrongPassword(disable2FA.error) && disable2FA.error.message}
                    />
                </SettingsRows>
            </SettingsSection>
            <PageFooter>
                <Button variant="outline" onClick={close} disabled={pending}>
                    Cancel
                </Button>
                <Button type="submit" variant="destructive" pending={pending}>
                    Disable
                </Button>
            </PageFooter>
        </FormShell>
    );
}
