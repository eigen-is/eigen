// The list on Space's Signed-in browsers page: each browser signed in to the account, with its address and day of
// sign-in and its last day of use, a sign-out on every row and one for all the others, which asks first. This browser's
// row signs out as the top bar's Sign out does, without its question like every other row, and goes home. Apps that
// sign in with an app password aren't listed, so the intro points to Integrations, and a note says what else a lost
// device needs.

import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import {
    useAuth,
    useHasPassword,
    useSignedInBrowsers,
    useSignOutBrowser,
    useSignOutOtherBrowsers,
} from '@workspace/lib/auth';
import { formatDate } from '@workspace/lib/date';
import { Badge } from '@workspace/ui/components/badge';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import {
    ErrorState,
    LoadingState,
    SettingRow,
    SettingsRows,
    SettingsSection,
} from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@workspace/ui/components/table';
import { LogOut } from 'lucide-react';
import { useState } from 'react';

export function SignedInBrowsers() {
    const { data, isError } = useSignedInBrowsers();
    const { data: hasPassword } = useHasPassword();
    const signOut = useSignOutBrowser();
    const signOutOthers = useSignOutOtherBrowsers();
    const { logout } = useAuth();
    const router = useRouter();
    const navigate = useNavigate();
    const [confirmOthers, setConfirmOthers] = useState(false);
    const [signingOutHere, setSigningOutHere] = useState(false);

    const signOutHere = () => {
        setSigningOutHere(true);
        logout().then(() => {
            router.invalidate().finally(() => {
                navigate({ to: '/' });
            });
        });
    };

    if (!data) return isError ? <ErrorState message="Failed to load your signed-in browsers." /> : <LoadingState />;

    return (
        <SettingsSection
            description={
                <>
                    These browsers are signed in to your account. Mail, calendar and file apps aren't listed: they sign
                    in with an app password, which you manage under{' '}
                    <Link to="/services" className="text-link hover:underline">
                        Integrations
                    </Link>
                    .
                </>
            }
        >
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>Browser</TableHead>
                        <TableHead>Signed in</TableHead>
                        <TableHead>Last used</TableHead>
                        <TableHead className="w-10" />
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {data.map((session) => (
                        <TableRow key={session.token}>
                            <TableCell className="whitespace-normal">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium">{session.browser}</span>
                                    {session.current && <Badge variant="secondary">This browser</Badge>}
                                </div>
                                {session.ipAddress && (
                                    <div className="text-xs text-muted-foreground break-all">{session.ipAddress}</div>
                                )}
                            </TableCell>
                            <TableCell className="text-muted-foreground">{formatDate(session.signedInAt)}</TableCell>
                            <TableCell className="text-muted-foreground">{formatDate(session.lastActiveAt)}</TableCell>
                            <TableCell>
                                <TooltipButton
                                    icon={LogOut}
                                    tooltipText="Sign out"
                                    onClick={session.current ? signOutHere : () => signOut.mutate(session.token)}
                                    pending={
                                        session.current
                                            ? signingOutHere
                                            : signOut.isPending && signOut.variables === session.token
                                    }
                                />
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>

            {data.some((session) => !session.current) && (
                <SettingsRows>
                    <SettingRow label="Other browsers" description="Your mail, calendar and file apps stay signed in.">
                        <Button variant="outline" onClick={() => setConfirmOthers(true)}>
                            Sign out all other browsers
                        </Button>
                    </SettingRow>
                </SettingsRows>
            )}

            {hasPassword !== undefined && (
                <p className="text-sm text-muted-foreground">
                    Lost a device? Sign it out here and delete any{' '}
                    <Link to="/services" className="text-link hover:underline">
                        app password
                    </Link>{' '}
                    it used, then{' '}
                    {hasPassword ? (
                        <Link to="/security/password" className="text-link hover:underline">
                            change your password
                        </Link>
                    ) : (
                        "sign out of your organization's login system, or ask your admin to"
                    )}
                    .
                </p>
            )}

            <ConfirmDialog
                open={confirmOthers}
                onOpenChange={setConfirmOthers}
                title="Sign out all other browsers"
                description="Every other browser is signed out. Your mail, calendar and file apps stay signed in."
                onConfirm={() => signOutOthers.mutateAsync()}
                confirmText="Sign out"
            />
        </SettingsSection>
    );
}
