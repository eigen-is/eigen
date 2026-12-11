// The list on Space's Signed-in browsers page: each browser signed in to the account, with its address and day of
// sign-in and its last day of use, a sign-out for each other one, and one for all the others and one for every browser,
// which ask first. Signing out every browser ends this one too, so the page then goes where the top bar's Sign out
// goes. Apps that sign in with an app password aren't listed, so the intro points to Integrations, and a note says
// what else a lost device needs.

import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import {
    useHasPassword,
    useSignedInBrowsers,
    useSignOutBrowser,
    useSignOutEveryBrowser,
    useSignOutOtherBrowsers,
} from '@workspace/lib/auth';
import { formatDate } from '@workspace/lib/date';
import { Badge } from '@workspace/ui/components/badge';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { ErrorState, LoadingState } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@workspace/ui/components/table';
import { LogOut } from 'lucide-react';
import { useState } from 'react';

export function SignedInBrowsers() {
    const { data, isError } = useSignedInBrowsers();
    const { data: hasPassword } = useHasPassword();
    const signOut = useSignOutBrowser();
    const signOutOthers = useSignOutOtherBrowsers();
    const signOutEvery = useSignOutEveryBrowser();
    const router = useRouter();
    const navigate = useNavigate();
    const [confirmOthers, setConfirmOthers] = useState(false);
    const [confirmEvery, setConfirmEvery] = useState(false);

    if (!data) return isError ? <ErrorState message="Failed to load your signed-in browsers." /> : <LoadingState />;

    return (
        <div className="space-y-6">
            <p className="text-sm text-muted-foreground">
                These browsers are signed in to your account. Mail, calendar and file apps aren't listed: they sign in
                with an app password, which you manage under{' '}
                <Link to="/services" className="text-link hover:underline">
                    Integrations
                </Link>
                .
            </p>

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
                                {!session.current && (
                                    <TooltipButton
                                        icon={LogOut}
                                        tooltipText="Sign out"
                                        onClick={() => signOut.mutate(session.token)}
                                        pending={signOut.isPending && signOut.variables === session.token}
                                    />
                                )}
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>

            <div className="flex flex-wrap gap-2">
                {data.some((session) => !session.current) && (
                    <Button variant="outline" onClick={() => setConfirmOthers(true)}>
                        Sign out all other browsers
                    </Button>
                )}
                <Button variant="outline" onClick={() => setConfirmEvery(true)}>
                    Sign out of every browser
                </Button>
            </div>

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
                description="Every other browser is signed out. Apps that use an app password stay signed in."
                onConfirm={async () => {
                    await signOutOthers.mutateAsync();
                }}
                confirmText="Sign out"
                destructive
            />

            <ConfirmDialog
                open={confirmEvery}
                onOpenChange={setConfirmEvery}
                title="Sign out of every browser"
                description="Every browser, this one included, is signed out. Apps that use an app password stay signed in."
                onConfirm={async () => {
                    await signOutEvery.mutateAsync();
                    await router.invalidate();
                    await navigate({ to: '/' });
                }}
                confirmText="Sign out"
                destructive
            />
        </div>
    );
}
