// The Sign-in section of Space's Integrations page: the username and the app passwords an external client such as
// Thunderbird signs in with, a form that generates a new one and shows it once, and a delete that asks first, since a
// deleted password can't be brought back and every client using it stops signing in. A member without a password whose
// session is too old for a new one is asked to confirm with SSO, which brings them back to this page, and a confirm
// that failed says why in fixed words.

import { getErrorMessage } from '@workspace/lib/api-error';
import {
    isRefusedSsoAddress,
    isStaleSession,
    ssoErrorMessage,
    useAppPasswords,
    useCreateAppPassword,
    useDeleteAppPassword,
    useSsoSignIn,
} from '@workspace/lib/auth';
import { APP_PASSWORD_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import { formatDate } from '@workspace/lib/date';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import { Alert, AlertDescription } from '@workspace/ui/components/alert';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { CopyInput } from '@workspace/ui/components/copy-input';
import { FormShell } from '@workspace/ui/components/form-shell';
import { SettingsRows, SettingsSection } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@workspace/ui/components/table';
import { TextField } from '@workspace/ui/components/text-field';
import { useDialogPending } from '@workspace/ui/hooks/use-dialog-pending';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { useReturnedSsoError } from '@workspace/ui/hooks/use-returned-sso-error';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';

export function AppPasswords({ email }: { email: string }) {
    const { error: ssoError } = useReturnedSsoError();
    const { data: passwords, error: loadError } = useAppPasswords();
    const createAppPassword = useCreateAppPassword();
    const deleteAppPassword = useDeleteAppPassword();
    const confirmSignIn = useSsoSignIn({ confirm: true });
    const { pending, run } = useDialogPending();
    const deleteDialog = useDialogValue<{ id: string; name: string }>();
    const deleting = deleteDialog.value;
    const [name, setName] = useState('');
    const [newKey, setNewKey] = useState<string | null>(null);
    const [mustConfirm, setMustConfirm] = useState(Boolean(ssoError));
    const failure = isRefusedSsoAddress(confirmSignIn.error)
        ? getErrorMessage(confirmSignIn.error)
        : ssoError && ssoErrorMessage(ssoError);

    const problem = !name.trim() && FIELD_MESSAGES.nameMissing;
    const handleCreate = async () => {
        if (problem) return false;
        try {
            const { key } = await createAppPassword.mutateAsync(name.trim());
            setNewKey(key);
            setName('');
            setMustConfirm(false);
        } catch (error) {
            if (!isStaleSession(error)) throw error;
            setMustConfirm(true);
        }
    };

    return (
        <SettingsSection title="Sign-in">
            <SettingsRows wideControls>
                <CopyInput label="Username" value={email} />
                <FormShell onSubmit={() => run(handleCreate)}>
                    <TextField
                        label="New app password"
                        description="Name it after the app that will use it."
                        placeholder="e.g. Thunderbird"
                        value={name}
                        onChange={setName}
                        problem={problem}
                        maxLength={APP_PASSWORD_NAME_MAX_LENGTH}
                        action={
                            <Button type="submit" pending={pending}>
                                Generate
                            </Button>
                        }
                    />
                </FormShell>
            </SettingsRows>

            {newKey && (
                <Alert className="space-y-2">
                    <AlertDescription className="font-medium">
                        Copy this password now. You won't be able to see it again.
                    </AlertDescription>
                    <CopyInput label="App password" value={newKey} successMessage="App password copied to clipboard" />
                </Alert>
            )}

            {mustConfirm && (
                <Alert className="space-y-2">
                    <AlertDescription className="font-medium">
                        For your security, confirm with SSO, then generate the app password again.
                    </AlertDescription>
                    {failure && (
                        <Alert variant="destructive">
                            <AlertDescription>{failure}</AlertDescription>
                        </Alert>
                    )}
                    <Button
                        variant="outline"
                        size="sm"
                        pending={confirmSignIn.isPending}
                        onClick={() => confirmSignIn.mutate({ email })}
                    >
                        Confirm with SSO
                    </Button>
                </Alert>
            )}

            {!passwords && loadError && <p className="text-sm text-destructive">Could not load your app passwords.</p>}
            {passwords && passwords.length > 0 && (
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Name</TableHead>
                            <TableHead>Created</TableHead>
                            <TableHead>Last used</TableHead>
                            <TableHead className="w-10" />
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {passwords.map((pw) => {
                            const label = pw.name ?? 'Unnamed';
                            return (
                                <TableRow key={pw.id}>
                                    <TableCell className="font-medium">{label}</TableCell>
                                    <TableCell className="text-muted-foreground">{formatDate(pw.createdAt)}</TableCell>
                                    <TableCell className="text-muted-foreground">
                                        {pw.lastRequest ? formatDate(pw.lastRequest) : 'Never'}
                                    </TableCell>
                                    <TableCell>
                                        <TooltipButton
                                            icon={Trash2}
                                            tooltipText="Delete"
                                            onClick={() => deleteDialog.openDialog({ id: pw.id, name: label })}
                                        />
                                    </TableCell>
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>
            )}

            {deleting && (
                <ConfirmDialog
                    open={deleteDialog.open}
                    onOpenChange={deleteDialog.setOpen}
                    title="Delete app password"
                    description={
                        <>
                            Delete <strong>{deleting.name}</strong>? Apps that sign in with it stop working. This cannot
                            be undone.
                        </>
                    }
                    onConfirm={() => deleteAppPassword.mutateAsync(deleting.id)}
                    confirmText="Delete"
                    destructive
                />
            )}
        </SettingsSection>
    );
}
