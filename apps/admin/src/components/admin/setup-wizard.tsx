// The first-run wizard that names the organization, picks where files are stored, and creates the admin account.
// The admin app shows it in place of everything else while the server reports that setup is still required, and
// the setup link's token proves the visitor ran the setup command. Complete setup with a field missing or wrong says
// so under that field and sends nothing.

import { useCheckSetupS3, useCompleteSetup, useHardenSetupS3 } from '@workspace/lib/admin';
import { getAdminAppUrl } from '@workspace/lib/api';
import { MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import { defaultSenderAddress } from '@workspace/lib/constants/mail';
import { ORG_NAME_MAX_LENGTH, SENDER_NAME_MAX_LENGTH } from '@workspace/lib/constants/settings';
import type { S3Config } from '@workspace/lib/types/mount';
import { EMPTY_S3 } from '@workspace/lib/types/mount';
import type { ServerStorageType, SetupStatus } from '@workspace/lib/types/settings';
import {
    EMAIL_MAX_LENGTH,
    FIELD_MESSAGES,
    MIN_PASSWORD_LENGTH,
    validateEmailAddress,
    validateUsername,
} from '@workspace/lib/validation';
import { EigenLoader } from '@workspace/ui/components/braket';
import { Button } from '@workspace/ui/components/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@workspace/ui/components/card';
import { FormShell } from '@workspace/ui/components/form-shell';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { TextField } from '@workspace/ui/components/text-field';
import { useDialogPending } from '@workspace/ui/hooks/use-dialog-pending';
import { CheckCircle2, KeyRound } from 'lucide-react';
import { useCallback, useState } from 'react';
import { StorageTypePicker } from './storage-type-picker';

const ORG_NAME_PLACEHOLDER = 'My organization';

export function SetupWizard({ status, setupToken }: { status: SetupStatus; setupToken: string | undefined }) {
    if (!setupToken) {
        return (
            <div className="h-screen bg-background">
                <EmptyState
                    icon={<KeyRound className="h-10 w-10" />}
                    message="Open the setup link that ./eigen setup printed."
                    hint="Lost it? Run ./eigen setup again on your server for a fresh one."
                />
            </div>
        );
    }
    return <SetupForm status={status} setupToken={setupToken} />;
}

function SetupForm({ status, setupToken }: { status: SetupStatus; setupToken: string }) {
    const completeSetup = useCompleteSetup(setupToken);
    const s3Check = useCheckSetupS3(setupToken);
    const s3Harden = useHardenSetupS3(setupToken);
    const { pending, run } = useDialogPending();

    const [completed, setCompleted] = useState(false);
    const [fields, setFields] = useState({
        orgName: '',
        // Empty means the org name; the server stores only a sender that differs from the defaults.
        senderName: '',
        senderAddress: defaultSenderAddress(status.mailDomain),
        adminName: '',
        adminUsername: '',
        adminPassword: '',
    });
    const [storageType, setStorageType] = useState<ServerStorageType>('local-fullnames');
    const [s3Config, setS3Config] = useState<S3Config>(EMPTY_S3);
    const [s3Verified, setS3Verified] = useState(true);
    const onS3Verified = useCallback((verified: boolean) => setS3Verified(verified), []);

    const update = (patch: Partial<typeof fields>) => setFields((prev) => ({ ...prev, ...patch }));
    const username = fields.adminUsername.trim().toLowerCase();
    const problems = {
        orgName: !fields.orgName && FIELD_MESSAGES.nameMissing,
        senderAddress: !validateEmailAddress(fields.senderAddress) && FIELD_MESSAGES.invalidEmail,
        adminName: !fields.adminName.trim() && FIELD_MESSAGES.nameMissing,
        adminUsername: username ? (validateUsername(username) ?? undefined) : FIELD_MESSAGES.usernameMissing,
        adminPassword: fields.adminPassword.length < MIN_PASSWORD_LENGTH && FIELD_MESSAGES.passwordTooShort,
    };

    const handleSubmit = async () => {
        if (Object.values(problems).some(Boolean) || !s3Verified) return false;
        await completeSetup.mutateAsync({
            orgName: fields.orgName.trim(),
            senderName: fields.senderName,
            senderAddress: fields.senderAddress,
            storageType,
            adminUsername: username,
            adminPassword: fields.adminPassword,
            adminName: fields.adminName,
            s3Config: storageType === 's3' ? s3Config : undefined,
        });
        setCompleted(true);
    };

    if (completed) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-background p-4">
                <Card className="w-full max-w-md">
                    <CardHeader className="text-center">
                        <CheckCircle2 className="mx-auto h-16 w-16 text-success mb-4" />
                        <CardTitle className="text-2xl">Setup complete!</CardTitle>
                        <CardDescription>
                            Eigen has been configured successfully. You can now log in with your admin account.
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <Button className="w-full" onClick={() => (window.location.href = getAdminAppUrl('login'))}>
                            Go to login
                        </Button>
                    </CardContent>
                </Card>
            </div>
        );
    }

    return (
        <div className="min-h-screen flex items-center justify-center bg-background p-4">
            <Card className="w-full max-w-lg">
                <CardHeader className="text-center">
                    <div className="mx-auto mb-4">
                        <EigenLoader className="h-12 w-auto" />
                    </div>
                    <CardTitle className="text-2xl">Welcome to Eigen</CardTitle>
                    <CardDescription>Let's configure your instance</CardDescription>
                </CardHeader>
                <CardContent>
                    <FormShell className="space-y-6" onSubmit={() => run(handleSubmit)} autoFocus>
                        <div className="space-y-4">
                            <h3 className="font-medium text-lg">Server configuration</h3>
                            <TextField
                                label="Organization name"
                                placeholder={ORG_NAME_PLACEHOLDER}
                                maxLength={ORG_NAME_MAX_LENGTH}
                                value={fields.orgName}
                                onChange={(orgName) => update({ orgName: orgName.trimStart() })}
                                problem={problems.orgName}
                            />
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <TextField
                                    label="Sender name"
                                    placeholder={fields.orgName.trim() || ORG_NAME_PLACEHOLDER}
                                    maxLength={SENDER_NAME_MAX_LENGTH}
                                    value={fields.senderName}
                                    onChange={(senderName) => update({ senderName })}
                                />
                                <TextField
                                    label="Sender address"
                                    type="email"
                                    maxLength={EMAIL_MAX_LENGTH}
                                    value={fields.senderAddress}
                                    onChange={(address) => update({ senderAddress: address.trim() })}
                                    description="Notifications, codes and invitations are sent from this address. Your mail relay must be allowed to send from it."
                                    problem={problems.senderAddress}
                                    error={fields.senderAddress !== '' && problems.senderAddress}
                                />
                            </div>
                            <StorageTypePicker
                                storageType={storageType}
                                onStorageTypeChange={setStorageType}
                                s3Config={s3Config}
                                onS3ConfigChange={setS3Config}
                                checkS3={(config) => s3Check.mutateAsync(config)}
                                hardenS3={(config, noncurrentDays) =>
                                    s3Harden.mutateAsync({ ...config, noncurrentDays })
                                }
                                onS3Verified={onS3Verified}
                            />
                        </div>

                        <div className="space-y-4 pt-6 border-t">
                            <h3 className="font-medium text-lg">Admin account</h3>
                            <TextField
                                label="Name"
                                autoComplete="name"
                                maxLength={MEMBER_NAME_MAX_LENGTH}
                                value={fields.adminName}
                                onChange={(adminName) => update({ adminName })}
                                problem={problems.adminName}
                            />
                            <TextField
                                label="Username"
                                endAddon={`@${status.mailDomain}`}
                                placeholder="jane"
                                autoComplete="off"
                                value={fields.adminUsername}
                                onChange={(adminUsername) => update({ adminUsername })}
                                description="You sign in with this address"
                                problem={problems.adminUsername}
                                error={username !== '' && problems.adminUsername}
                            />
                            <TextField
                                label="Password"
                                type="password"
                                autoComplete="new-password"
                                value={fields.adminPassword}
                                onChange={(adminPassword) => update({ adminPassword })}
                                description={`At least ${MIN_PASSWORD_LENGTH} characters`}
                                problem={problems.adminPassword}
                            />
                        </div>

                        <div className="space-y-1.5">
                            <Button type="submit" pending={pending} className="w-full">
                                Complete setup
                            </Button>
                            {!s3Verified && (
                                <p className="text-xs text-muted-foreground text-center">
                                    Test the S3 connection first.
                                </p>
                            )}
                        </div>
                    </FormShell>
                </CardContent>
            </Card>
        </div>
    );
}
