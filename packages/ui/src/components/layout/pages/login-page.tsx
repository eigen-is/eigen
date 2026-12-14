// The sign-in page every app shows a visitor with no session: a member signs in with username and password, or by SSO
// on a server that has it, and a guest asks for a one-time code by email and types it in. Each form goes through its
// sign-in hook. A refusal of what was typed shows under its field, in the server's words where it gave some; a rate
// limit, a server error or no connection is the hook's toast. A refusal of the account itself, such as a deactivated
// one, and a failed SSO sign-in's code show above the form until the next try. A config read that fails says the server
// can't be reached, with a retry button.

import { useRouter } from '@tanstack/react-router';
import { getDemoEnterUrl } from '@workspace/lib/api';
import { getErrorMessage } from '@workspace/lib/api-error';
import {
    isRefusedAccount,
    isRefusedAddress,
    isRefusedCode,
    isRefusedCredentials,
    isRefusedSsoAddress,
    loadIntoSession,
    ssoErrorMessage,
    useAuth,
    usePasswordSignIn,
    useRequestGuestCode,
    useSsoSignIn,
    useVerifyGuestCode,
    withoutSsoError,
} from '@workspace/lib/auth';
import { useDemoMode, usePublicConfig } from '@workspace/lib/public';
import { EMAIL_MAX_LENGTH, FIELD_MESSAGES, memberAddress, validateEmailAddress } from '@workspace/lib/validation';
import type { MouseEvent, ReactNode } from 'react';
import { useEffect, useState } from 'react';
import type { DialogAction } from '../../../hooks/use-dialog-pending';
import { useDialogPending } from '../../../hooks/use-dialog-pending';
import { useReturnedSsoError } from '../../../hooks/use-returned-sso-error';
import { Alert, AlertDescription } from '../../alert';
import { Bar } from '../../braket/bar';
import { Ket } from '../../braket/ket';
import { Button } from '../../button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../card';
import { FormShell } from '../../form-shell';
import { Separator } from '../../separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../tabs';
import { TextField } from '../../text-field';
import { ErrorState } from '../app/error-state';
import { useApp } from '../app/layout-context';

export function LoginPage({ email: initialEmail, sso = true }: { email?: string; sso?: boolean } = {}) {
    const { appName } = useApp();
    const { data: config, isError, isFetching, refetch } = usePublicConfig();
    const { error, clearError } = useReturnedSsoError();
    // A demo box hands every visitor a seeded persona, so its card holds only the entry button.
    const demoMode = useDemoMode();

    // Empty while the config loads, so a demo box never flashes the password form.
    let formContent: ReactNode = null;
    if (config) {
        if (demoMode) {
            formContent = (
                <Button asChild className="w-full">
                    <a href={getDemoEnterUrl()}>Enter demo</a>
                </Button>
            );
        } else {
            formContent = (
                <Tabs defaultValue={initialEmail && !error ? 'guest' : 'signin'} onSubmitCapture={clearError}>
                    {error && (
                        <Alert variant="destructive" className="mb-6">
                            <AlertDescription>{ssoErrorMessage(error)}</AlertDescription>
                        </Alert>
                    )}
                    <TabsList className="w-full mb-6">
                        <TabsTrigger
                            value="signin"
                            className="flex-1"
                            onMouseDown={focusPanelField}
                            onClick={focusPanelField}
                        >
                            Sign in
                        </TabsTrigger>
                        <TabsTrigger
                            value="guest"
                            className="flex-1"
                            onMouseDown={focusPanelField}
                            onClick={focusPanelField}
                        >
                            Guest
                        </TabsTrigger>
                    </TabsList>
                    <TabsContent value="signin">
                        <MemberSignIn
                            mailDomain={config.mailDomain}
                            ssoDomains={sso ? config.ssoDomains : []}
                            onSsoStart={clearError}
                        />
                    </TabsContent>
                    <TabsContent value="guest">
                        <GuestLoginForm initialEmail={initialEmail} />
                    </TabsContent>
                </Tabs>
            );
        }
    } else if (isError) {
        formContent = (
            <ErrorState
                message="Can't reach the server."
                action={
                    <Button pending={isFetching} onClick={() => refetch()}>
                        Try again
                    </Button>
                }
            />
        );
    }

    return (
        <div className="flex w-full h-[calc(100vh-64px)] items-center justify-center">
            <Card className="w-full max-w-md">
                <CardHeader className="text-center">
                    <CardTitle className="text-2xl">
                        <span className="font-medium">eigen</span>
                        <span className="font-normal text-app">
                            <Bar />
                            {appName}
                            <Ket />
                        </span>
                    </CardTitle>
                    {config && (
                        <CardDescription>
                            {demoMode ? 'Explore a shared demo workspace.' : 'Sign in to access your account'}
                        </CardDescription>
                    )}
                </CardHeader>

                <CardContent>{formContent}</CardContent>
            </Card>
        </div>
    );
}

// The browser focuses a pressed tab after the new panel's field took the focus, so the press hands it back a task
// later: the click may miss once the card re-centers on the panel. The click covers Enter and Space.
function focusPanelField(event: MouseEvent<HTMLButtonElement>) {
    const panelId = event.currentTarget.getAttribute('aria-controls') ?? '';
    setTimeout(() => document.getElementById(panelId)?.querySelector('input')?.focus());
}

// The password form, and SSO below it on a server that has it. One SSO domain's button goes to its provider at once
// and, as no form submits, clears a failed sign-in's words itself; with several the work email finds the provider.
function MemberSignIn({
    mailDomain,
    ssoDomains,
    onSsoStart,
}: {
    mailDomain: string;
    ssoDomains: readonly string[];
    onSsoStart: () => void;
}) {
    const ssoSignIn = useSsoSignIn();
    const [askWorkEmail, setAskWorkEmail] = useState(false);

    if (askWorkEmail) return <WorkEmailForm onBack={() => setAskWorkEmail(false)} />;
    return (
        <>
            <PasswordLoginForm mailDomain={mailDomain} />
            {ssoDomains.length > 0 && (
                <>
                    <div className="my-6 flex items-center gap-3 text-xs text-muted-foreground">
                        <Separator className="flex-1" />
                        or
                        <Separator className="flex-1" />
                    </div>
                    <Button
                        variant="outline"
                        className="w-full"
                        pending={ssoSignIn.isPending}
                        onClick={() => {
                            if (ssoDomains.length > 1) return setAskWorkEmail(true);
                            onSsoStart();
                            ssoSignIn.mutate({ domain: ssoDomains[0] });
                        }}
                    >
                        Sign in with SSO
                    </Button>
                </>
            )}
        </>
    );
}

function WorkEmailForm({ onBack }: { onBack: () => void }) {
    const signIn = useSsoSignIn();
    const [email, setEmail] = useState('');
    const [refusal, setRefusal] = useState<string>();
    const problem = !validateEmailAddress(email) && FIELD_MESSAGES.invalidEmail;

    const onSubmit = async () => {
        setRefusal(undefined);
        if (problem) return false;
        try {
            await signIn.mutateAsync({ email: email.trim().toLowerCase() });
        } catch (error) {
            if (!isRefusedSsoAddress(error)) throw error;
            setRefusal(getErrorMessage(error));
            return false;
        }
    };

    return (
        <>
            <SignInForm onSubmit={onSubmit} submitLabel="Continue">
                <TextField
                    label="Work email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    maxLength={EMAIL_MAX_LENGTH}
                    placeholder="you@company.com"
                    autoFocus
                    value={email}
                    onChange={(value) => {
                        setEmail(value);
                        setRefusal(undefined);
                    }}
                    problem={problem}
                    error={refusal}
                />
            </SignInForm>
            <div className="mt-2 text-center">
                <Button type="button" variant="link" size="sm" onClick={onBack}>
                    Use your password instead
                </Button>
            </div>
        </>
    );
}

function PasswordLoginForm({ mailDomain }: { mailDomain: string }) {
    const { isAuthenticated } = useAuth();
    const signIn = usePasswordSignIn();
    const router = useRouter();
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [refusal, setRefusal] = useState<string>();
    const [accountRefusal, setAccountRefusal] = useState<string>();
    const problems = {
        username: !username && 'Username is required',
        password: !password && 'Password is required',
    };

    const onSubmit = async () => {
        setRefusal(undefined);
        setAccountRefusal(undefined);
        if (problems.username || problems.password) return false;
        try {
            // A full address is a member on another domain, such as an SSO domain, who was given a password.
            await signIn.mutateAsync({ email: memberAddress(username, mailDomain), password });
        } catch (error) {
            if (isRefusedAccount(error)) {
                setAccountRefusal(getErrorMessage(error));
                return;
            }
            if (!isRefusedCredentials(error)) throw error;
            setRefusal(getErrorMessage(error));
            return false;
        }
    };

    // The route then goes on to the page that asked for sign-in.
    useEffect(() => {
        if (isAuthenticated) router.invalidate();
    }, [isAuthenticated, router]);

    return (
        <SignInForm onSubmit={onSubmit} submitLabel="Sign in" refusal={accountRefusal}>
            <TextField
                label="Username"
                name="email"
                mailDomain={username.includes('@') ? null : mailDomain}
                autoComplete="username"
                placeholder="username"
                autoFocus
                value={username}
                onChange={setUsername}
                problem={problems.username}
            />
            <TextField
                label="Password"
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(value) => {
                    setPassword(value);
                    setRefusal(undefined);
                }}
                problem={problems.password}
                error={refusal}
            />
        </SignInForm>
    );
}

// The form and its full-width submit button, which spins while the sign-in runs. A second Enter or Cmd+Enter in that
// time sends nothing. A refusal of the account shows above the fields. A failure its hook toasted ends here.
function SignInForm({
    onSubmit,
    submitLabel,
    refusal,
    children,
}: {
    onSubmit: DialogAction;
    submitLabel: string;
    refusal?: string;
    children: ReactNode;
}) {
    const { pending, run } = useDialogPending();
    return (
        <FormShell className="space-y-6" onSubmit={() => run(onSubmit)}>
            {refusal && (
                <Alert variant="destructive">
                    <AlertDescription>{refusal}</AlertDescription>
                </Alert>
            )}
            {children}
            <Button type="submit" className="w-full" pending={pending}>
                {submitLabel}
            </Button>
        </FormShell>
    );
}

// The address the code went to is what the code step sends with it.
function GuestLoginForm({ initialEmail }: { initialEmail?: string }) {
    const [sentTo, setSentTo] = useState<string | null>(null);
    return sentTo === null ? (
        <GuestEmailForm initialEmail={initialEmail} onSent={setSentTo} />
    ) : (
        <GuestCodeForm email={sentTo} />
    );
}

function GuestEmailForm({ initialEmail = '', onSent }: { initialEmail?: string; onSent: (email: string) => void }) {
    const requestCode = useRequestGuestCode();
    const [email, setEmail] = useState(initialEmail);
    const [refusal, setRefusal] = useState<string>();
    const problem = !validateEmailAddress(email) && FIELD_MESSAGES.invalidEmail;

    const onSubmit = async () => {
        setRefusal(undefined);
        if (problem) return false;
        try {
            await requestCode.mutateAsync(email.trim());
        } catch (error) {
            if (!isRefusedAddress(error)) throw error;
            setRefusal(getErrorMessage(error));
            return false;
        }
        onSent(email.trim());
    };

    return (
        <SignInForm onSubmit={onSubmit} submitLabel="Send code">
            <TextField
                label="Email"
                name="email"
                type="email"
                autoComplete="email"
                maxLength={EMAIL_MAX_LENGTH}
                placeholder="you@example.com"
                autoFocus
                value={email}
                onChange={(value) => {
                    setEmail(value);
                    setRefusal(undefined);
                }}
                problem={problem}
                error={refusal}
            />
        </SignInForm>
    );
}

function GuestCodeForm({ email }: { email: string }) {
    const verifyCode = useVerifyGuestCode();
    const [otp, setOtp] = useState('');
    const [refusal, setRefusal] = useState<string>();
    const [accountRefusal, setAccountRefusal] = useState<string>();
    const problem = otp.length < 6 && 'Code must be 6 digits';

    const onSubmit = async () => {
        setRefusal(undefined);
        setAccountRefusal(undefined);
        if (problem) return false;
        try {
            await verifyCode.mutateAsync({ email, otp });
        } catch (error) {
            if (isRefusedAccount(error)) {
                setAccountRefusal(getErrorMessage(error));
                return;
            }
            if (!isRefusedCode(error)) throw error;
            setRefusal(getErrorMessage(error));
            return false;
        }
        await loadIntoSession(withoutSsoError(window.location.href).href);
    };

    return (
        <SignInForm onSubmit={onSubmit} submitLabel="Verify" refusal={accountRefusal}>
            <TextField
                label="One-time code"
                name="otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                maxLength={6}
                autoFocus
                value={otp}
                onChange={(value) => {
                    setOtp(value);
                    setRefusal(undefined);
                }}
                description="Check your email for the 6-digit code. If you asked for more than one, use the newest."
                problem={problem}
                error={refusal}
            />
        </SignInForm>
    );
}
