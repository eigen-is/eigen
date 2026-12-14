// The sign-in page every app shows a visitor with no session: a member signs in with username and password, or by SSO
// on a server that has it, and a guest asks for a one-time code by email and types it in. Each form goes through its
// sign-in hook. A refusal of what was typed shows under its field, in the server's words where it gave some; a rate
// limit, a server error or no connection is the hook's toast. A refusal of the account itself, such as a deactivated
// one, and a failed SSO sign-in's code show above the form until the next try. A config read that fails says the server
// can't be reached, with a retry button.

import { zodResolver } from '@hookform/resolvers/zod';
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
import type { FieldValues, UseFormReturn } from 'react-hook-form';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { useDialogPending } from '../../../hooks/use-dialog-pending';
import { useReturnedSsoError } from '../../../hooks/use-returned-sso-error';
import { Alert, AlertDescription } from '../../alert';
import { Bar } from '../../braket/bar';
import { Ket } from '../../braket/ket';
import { Button } from '../../button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../card';
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '../../form';
import { FormShell } from '../../form-shell';
import { Input } from '../../input';
import { MailDomainInput } from '../../mail-domain-input';
import { Separator } from '../../separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../tabs';
import { ErrorState } from '../app/error-state';
import { useApp } from '../app/layout-context';

const loginFormSchema = z.object({
    email: z.string().min(1, 'Username is required'),
    password: z.string().min(1, 'Password is required'),
});

const guestEmailSchema = z.object({
    email: z.string().refine(validateEmailAddress, FIELD_MESSAGES.invalidEmail),
});

const workEmailSchema = z.object({
    email: z.string().trim().refine(validateEmailAddress, FIELD_MESSAGES.invalidEmail),
});

const guestCodeSchema = z.object({
    otp: z.string().min(6, 'Code must be 6 digits'),
});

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
    const form = useForm<z.infer<typeof workEmailSchema>>({
        resolver: zodResolver(workEmailSchema),
        defaultValues: { email: '' },
    });

    const signIn = useSsoSignIn();

    const onSubmit = async ({ email }: z.infer<typeof workEmailSchema>) => {
        try {
            await signIn.mutateAsync({ email: email.toLowerCase() });
        } catch (error) {
            if (!isRefusedSsoAddress(error)) throw error;
            form.setError('email', { message: getErrorMessage(error) }, { shouldFocus: true });
        }
    };

    return (
        <>
            <SignInForm form={form} onSubmit={onSubmit} submitLabel="Continue">
                <FormField
                    control={form.control}
                    name="email"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>Work email</FormLabel>
                            <FormControl>
                                <Input
                                    type="email"
                                    maxLength={EMAIL_MAX_LENGTH}
                                    placeholder="you@company.com"
                                    autoFocus
                                    {...field}
                                />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                    )}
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

    const form = useForm<z.infer<typeof loginFormSchema>>({
        resolver: zodResolver(loginFormSchema),
        defaultValues: { email: '', password: '' },
    });

    const onSubmit = async ({ email, password }: z.infer<typeof loginFormSchema>) => {
        try {
            // A full address is a member on another domain, such as an SSO domain, who was given a password.
            await signIn.mutateAsync({ email: memberAddress(email, mailDomain), password });
        } catch (error) {
            if (isRefusedAccount(error)) form.setError('root', { message: getErrorMessage(error) });
            else if (isRefusedCredentials(error)) {
                form.setError('password', { message: getErrorMessage(error) }, { shouldFocus: true });
            } else throw error;
        }
    };

    // The route then goes on to the page that asked for sign-in.
    useEffect(() => {
        if (isAuthenticated) router.invalidate();
    }, [isAuthenticated, router]);

    return (
        <SignInForm form={form} onSubmit={onSubmit} submitLabel="Sign in">
            <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                    <FormItem>
                        <FormLabel>Username</FormLabel>
                        <FormControl>
                            <MailDomainInput
                                mailDomain={field.value.includes('@') ? null : mailDomain}
                                placeholder="username"
                                autoFocus
                                {...field}
                            />
                        </FormControl>
                        <FormMessage />
                    </FormItem>
                )}
            />

            <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                    <FormItem>
                        <FormLabel>Password</FormLabel>
                        <FormControl>
                            <Input type="password" {...field} />
                        </FormControl>
                        <FormMessage />
                    </FormItem>
                )}
            />
        </SignInForm>
    );
}

// The form and its full-width submit button, which spins while the sign-in runs. A second Enter or Cmd+Enter in that
// time sends nothing. A refusal of the account shows above the fields, and react-hook-form drops it on the next submit.
// A failure its hook toasted ends here.
function SignInForm<Values extends FieldValues>({
    form,
    onSubmit,
    submitLabel,
    children,
}: {
    form: UseFormReturn<Values>;
    onSubmit: (values: Values) => Promise<void>;
    submitLabel: string;
    children: ReactNode;
}) {
    const { pending, run } = useDialogPending();
    const refusal = form.formState.errors.root?.message;
    return (
        <Form {...form}>
            <FormShell className="space-y-6" onSubmit={() => run(form.handleSubmit(onSubmit))}>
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
        </Form>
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
    const form = useForm<z.infer<typeof guestEmailSchema>>({
        resolver: zodResolver(guestEmailSchema),
        defaultValues: { email: initialEmail },
    });

    const requestCode = useRequestGuestCode();

    const onSubmit = async ({ email }: z.infer<typeof guestEmailSchema>) => {
        try {
            await requestCode.mutateAsync(email);
        } catch (error) {
            if (!isRefusedAddress(error)) throw error;
            form.setError('email', { message: getErrorMessage(error) }, { shouldFocus: true });
            return;
        }
        onSent(email);
    };

    return (
        <SignInForm form={form} onSubmit={onSubmit} submitLabel="Send code">
            <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                    <FormItem>
                        <FormLabel>Email</FormLabel>
                        <FormControl>
                            <Input
                                type="email"
                                maxLength={EMAIL_MAX_LENGTH}
                                placeholder="you@example.com"
                                autoFocus
                                {...field}
                            />
                        </FormControl>
                        <FormMessage />
                    </FormItem>
                )}
            />
        </SignInForm>
    );
}

function GuestCodeForm({ email }: { email: string }) {
    const form = useForm<z.infer<typeof guestCodeSchema>>({
        resolver: zodResolver(guestCodeSchema),
        defaultValues: { otp: '' },
    });

    const verifyCode = useVerifyGuestCode();

    const onSubmit = async ({ otp }: z.infer<typeof guestCodeSchema>) => {
        try {
            await verifyCode.mutateAsync({ email, otp });
        } catch (error) {
            if (isRefusedAccount(error)) form.setError('root', { message: getErrorMessage(error) });
            else if (isRefusedCode(error)) {
                form.setError('otp', { message: getErrorMessage(error) }, { shouldFocus: true });
            } else throw error;
            return;
        }
        await loadIntoSession(withoutSsoError(window.location.href).href);
    };

    return (
        <SignInForm form={form} onSubmit={onSubmit} submitLabel="Verify">
            <FormField
                control={form.control}
                name="otp"
                render={({ field }) => (
                    <FormItem>
                        <FormLabel>One-time code</FormLabel>
                        <FormControl>
                            <Input
                                type="text"
                                inputMode="numeric"
                                placeholder="123456"
                                maxLength={6}
                                autoFocus
                                {...field}
                            />
                        </FormControl>
                        <FormDescription>
                            Check your email for the 6-digit code. If you asked for more than one, use the newest.
                        </FormDescription>
                        <FormMessage />
                    </FormItem>
                )}
            />
        </SignInForm>
    );
}
