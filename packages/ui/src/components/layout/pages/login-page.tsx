// The sign-in page every app shows a visitor with no session: a member signs in with username and password, or by SSO
// on a server that has it, and a guest asks for a one-time code by email and types it in. An app only admins use shows
// the password form alone. Each form goes through its sign-in hook. A refusal of what was typed shows under its field;
// a refusal of the account itself, such as a deactivated one, and a failed SSO sign-in's code show above the form.
// Anything else is the hook's toast.

import { useRouter } from '@tanstack/react-router';
import { getDemoEnterUrl } from '@workspace/lib/api';
import { SERVER_UNREACHABLE } from '@workspace/lib/api-error';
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
import { GUEST_CODE_LENGTH } from '@workspace/lib/constants/auth';
import { useDemoMode, usePublicConfig } from '@workspace/lib/public';
import { FIELD_MESSAGES, memberAddress, validateEmailAddress, wireAddress } from '@workspace/lib/validation';
import type { MouseEvent, ReactNode } from 'react';
import { useEffect, useState } from 'react';
import type { DialogAction } from '../../../hooks/use-dialog-pending';
import { useDialogPending } from '../../../hooks/use-dialog-pending';
import { useReturnedSsoError } from '../../../hooks/use-returned-sso-error';
import { Alert, AlertDescription } from '../../alert';
import { Bar } from '../../braket/bar';
import { BrandName } from '../../braket/brand-name';
import { Ket } from '../../braket/ket';
import { Button } from '../../button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../card';
import { FormShell } from '../../form-shell';
import { Separator } from '../../separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../tabs';
import { EMAIL_INPUT, TextField } from '../../text-field';
import { ErrorState } from '../app/error-state';
import { useApp } from '../app/layout-context';

export function LoginPage({ email: initialEmail, adminsOnly = false }: { email?: string; adminsOnly?: boolean } = {}) {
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
        } else if (adminsOnly) {
            formContent = <PasswordLoginForm mailDomain={config.mailDomain} />;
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
                            ssoDomains={config.ssoDomains}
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
                message={`${SERVER_UNREACHABLE}.`}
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
                            if (ssoDomains.length > 1) {
                                setAskWorkEmail(true);
                            } else {
                                onSsoStart();
                                ssoSignIn.mutate({ domain: ssoDomains[0] });
                            }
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
    const problem = !validateEmailAddress(email) && FIELD_MESSAGES.invalidEmail;

    const onSubmit = async () => {
        if (problem) return false;
        try {
            // An SSO user is a member, and better-auth finds the provider by the domain's `xn--` form.
            await signIn.mutateAsync({ email: wireAddress(email) });
        } catch (error) {
            if (isRefusedSsoAddress(error)) return false;
            throw error;
        }
    };

    return (
        <>
            <SignInForm onSubmit={onSubmit} submitLabel="Continue">
                <TextField
                    label="Work email"
                    name="email"
                    {...EMAIL_INPUT}
                    placeholder="you@company.com"
                    autoFocus
                    value={email}
                    onChange={(value) => {
                        setEmail(value);
                        if (signIn.error) signIn.reset();
                    }}
                    problem={problem}
                    error={isRefusedSsoAddress(signIn.error) && signIn.error.message}
                />
            </SignInForm>
            <div className="mt-2 text-center">
                <Button variant="link" size="sm" onClick={onBack}>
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
    const problems = {
        username: !username && 'Username is required',
        password: !password && 'Password is required',
    };

    const onSubmit = async () => {
        if (problems.username || problems.password) return false;
        try {
            // A full address is a member on another domain, such as an SSO domain, who was given a password.
            await signIn.mutateAsync({ email: memberAddress(username, mailDomain), password });
        } catch (error) {
            if (isRefusedAccount(error)) return;
            if (isRefusedCredentials(error)) return false;
            throw error;
        }
    };

    // The route then goes on to the page that asked for sign-in.
    useEffect(() => {
        if (isAuthenticated) router.invalidate();
    }, [isAuthenticated, router]);

    return (
        <SignInForm
            onSubmit={onSubmit}
            submitLabel="Sign in"
            refusal={isRefusedAccount(signIn.error) && signIn.error.message}
        >
            <TextField
                label="Username"
                name="email"
                endAddon={!username.includes('@') && `@${mailDomain}`}
                autoComplete="username"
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
                    if (signIn.error) signIn.reset();
                }}
                problem={problems.password}
                error={isRefusedCredentials(signIn.error) && signIn.error.message}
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
    refusal?: string | false;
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

// The address the code went to is what the code step sends with it, and what asking again starts from.
function GuestLoginForm({ initialEmail = '' }: { initialEmail?: string }) {
    const [email, setEmail] = useState(initialEmail);
    const [codeSent, setCodeSent] = useState(false);
    if (codeSent) return <GuestCodeForm email={email} onAskAgain={() => setCodeSent(false)} />;
    return (
        <GuestEmailForm
            initialEmail={email}
            onSent={(sentTo) => {
                setEmail(sentTo);
                setCodeSent(true);
            }}
        />
    );
}

function GuestEmailForm({ initialEmail, onSent }: { initialEmail: string; onSent: (email: string) => void }) {
    const requestCode = useRequestGuestCode();
    const [email, setEmail] = useState(initialEmail);
    const problem = !validateEmailAddress(email) && FIELD_MESSAGES.invalidEmail;

    const onSubmit = async () => {
        if (problem) return false;
        try {
            await requestCode.mutateAsync(email.trim());
        } catch (error) {
            if (isRefusedAddress(error)) return false;
            throw error;
        }
        onSent(email.trim());
    };

    return (
        <SignInForm onSubmit={onSubmit} submitLabel="Send code">
            <TextField
                label="Email"
                name="email"
                {...EMAIL_INPUT}
                placeholder="you@example.com"
                autoFocus
                value={email}
                onChange={(value) => {
                    setEmail(value);
                    if (requestCode.error) requestCode.reset();
                }}
                problem={problem}
                error={isRefusedAddress(requestCode.error) && requestCode.error.message}
            />
        </SignInForm>
    );
}

function GuestCodeForm({ email, onAskAgain }: { email: string; onAskAgain: () => void }) {
    const verifyCode = useVerifyGuestCode();
    const [typed, setTyped] = useState('');
    // A copied code brings spaces or a line break along, and small letters are fine.
    const otp = typed.replace(/[^a-z]/gi, '').toUpperCase();
    const problem = otp.length !== GUEST_CODE_LENGTH && FIELD_MESSAGES.guestCodeIncomplete;

    const onSubmit = async () => {
        if (problem) return false;
        try {
            await verifyCode.mutateAsync({ email, otp });
        } catch (error) {
            if (isRefusedAccount(error)) return;
            if (isRefusedCode(error)) return false;
            throw error;
        }
        await loadIntoSession(withoutSsoError(window.location.href).href);
    };

    return (
        <>
            <SignInForm
                onSubmit={onSubmit}
                submitLabel="Verify"
                refusal={isRefusedAccount(verifyCode.error) && verifyCode.error.message}
            >
                <TextField
                    label="One-time code"
                    name="otp"
                    type="text"
                    autoComplete="one-time-code"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    inputClassName="uppercase"
                    autoFocus
                    value={typed}
                    onChange={(value) => {
                        setTyped(value);
                        if (verifyCode.error) verifyCode.reset();
                    }}
                    description={`We sent ${GUEST_CODE_LENGTH} letters to ${email}. It can take a few minutes, so look in your spam folder too.`}
                    problem={problem}
                    error={isRefusedCode(verifyCode.error) && verifyCode.error.message}
                />
            </SignInForm>
            <div className="mt-2 text-center">
                <Button variant="link" size="sm" onClick={onAskAgain}>
                    Ask for a code again
                </Button>
            </div>
        </>
    );
}
