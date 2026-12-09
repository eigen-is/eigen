// The list on Space's Signed-in devices page: each browser signed in to the account, with its address and day of
// sign-in and its last day of use, a sign-out for each other one and one for all of them, which asks first. Signing out
// leaves app passwords and trusted browsers, so a note says what else a lost device needs.

import { Link } from '@tanstack/react-router';
import { useHasPassword, useSignedInDevices, useSignOutDevice, useSignOutOtherDevices } from '@workspace/lib/auth';
import { formatDate } from '@workspace/lib/date';
import { Alert, AlertDescription } from '@workspace/ui/components/alert';
import { Badge } from '@workspace/ui/components/badge';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { ErrorState, LoadingState } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@workspace/ui/components/table';
import { LogOut } from 'lucide-react';
import { useState } from 'react';

export function SignedInDevices() {
    const { data, isError } = useSignedInDevices();
    const { data: hasPassword } = useHasPassword();
    const signOut = useSignOutDevice();
    const signOutOthers = useSignOutOtherDevices();
    const [confirmOthers, setConfirmOthers] = useState(false);

    if (!data) return isError ? <ErrorState message="Failed to load your signed-in devices." /> : <LoadingState />;

    return (
        <div className="space-y-6">
            <p className="text-sm text-muted-foreground">
                These browsers are signed in to your account. Sign out any you don't recognize or no longer use.
            </p>

            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>Device</TableHead>
                        <TableHead>Signed in</TableHead>
                        <TableHead>Last active</TableHead>
                        <TableHead className="w-10" />
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {data.map((device) => (
                        <TableRow key={device.token}>
                            <TableCell className="whitespace-normal">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium">{device.browser}</span>
                                    {device.current && <Badge variant="secondary">This device</Badge>}
                                </div>
                                {device.ipAddress && (
                                    <div className="text-xs text-muted-foreground">{device.ipAddress}</div>
                                )}
                            </TableCell>
                            <TableCell className="text-muted-foreground">{formatDate(device.signedInAt)}</TableCell>
                            <TableCell className="text-muted-foreground">{formatDate(device.lastActiveAt)}</TableCell>
                            <TableCell>
                                {!device.current && (
                                    <TooltipButton
                                        icon={LogOut}
                                        tooltipText="Sign out"
                                        onClick={() => signOut.mutate(device.token)}
                                    />
                                )}
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>

            {data.some((device) => !device.current) && (
                <Button variant="outline" onClick={() => setConfirmOthers(true)}>
                    Sign out all other devices
                </Button>
            )}

            {hasPassword !== undefined && (
                <Alert>
                    <AlertDescription>
                        {hasPassword ? (
                            <>
                                Lost a device? Sign it out here, then{' '}
                                <Link to="/security/password" className="text-link hover:underline">
                                    change your password
                                </Link>{' '}
                                so it can't sign back in. Delete any app password it used under{' '}
                                <Link to="/services" className="text-link hover:underline">
                                    Integrations
                                </Link>
                                .
                            </>
                        ) : (
                            <>
                                Lost a device? Sign it out here, delete any app password it used under{' '}
                                <Link to="/services" className="text-link hover:underline">
                                    Integrations
                                </Link>
                                , and sign out of your organization's login system too, or ask your admin to.
                            </>
                        )}
                    </AlertDescription>
                </Alert>
            )}

            <ConfirmDialog
                open={confirmOthers}
                onOpenChange={setConfirmOthers}
                title="Sign out all other devices"
                description="Every browser but this one is signed out. Apps that use an app password stay signed in; you delete those under Integrations."
                onConfirm={async () => {
                    await signOutOthers.mutateAsync();
                }}
                confirmText="Sign out"
                destructive
            />
        </div>
    );
}
