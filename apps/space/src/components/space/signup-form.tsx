// The form of the invite sign-up page: a name, a username at the server's mail domain, and a password typed twice.
// It checks them before it sends anything, with each problem under its field, as the server's word that the username is
// taken is, then creates the account through the invite and reloads into the new session on Space's start page.

import { getSpaceAppUrl } from '@workspace/lib/api';
import { isUsernameTaken, loadIntoSession, useInviteRegister } from '@workspace/lib/auth';
import { MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import { FIELD_MESSAGES, MIN_PASSWORD_LENGTH, validateUsername } from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import { FormShell } from '@workspace/ui/components/form-shell';
import { TextField } from '@workspace/ui/components/text-field';
import { useDialogPending } from '@workspace/ui/hooks/use-dialog-pending';
import { useState } from 'react';

export function SignupForm({ token, mailDomain }: { token: string; mailDomain: string }) {
    const register = useInviteRegister(token);
    const { pending, run } = useDialogPending();
    const [name, setName] = useState('');
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');

    const problems = {
        name: !name.trim() && FIELD_MESSAGES.nameMissing,
        username: username ? validateUsername(username.toLowerCase()) : FIELD_MESSAGES.usernameMissing,
        password: password.length < MIN_PASSWORD_LENGTH && FIELD_MESSAGES.passwordTooShort,
        confirmPassword: confirmPassword !== password && FIELD_MESSAGES.passwordsDiffer,
    };

    const onSubmit = async () => {
        if (Object.values(problems).some(Boolean)) return false;
        try {
            await register.mutateAsync({ name: name.trim(), username: username.toLowerCase(), password });
        } catch (error) {
            if (isUsernameTaken(error)) return false;
            throw error;
        }
        await loadIntoSession(getSpaceAppUrl());
    };

    return (
        <FormShell autoFocus className="space-y-6" onSubmit={() => run(onSubmit)}>
            <TextField
                label="Name"
                name="name"
                autoComplete="name"
                maxLength={MEMBER_NAME_MAX_LENGTH}
                value={name}
                onChange={setName}
                problem={problems.name}
            />
            <TextField
                label="Username"
                name="username"
                endAddon={`@${mailDomain}`}
                autoComplete="username"
                value={username}
                onChange={(value) => {
                    setUsername(value);
                    if (register.error) register.reset();
                }}
                problem={problems.username}
                error={isUsernameTaken(register.error) && register.error.message}
            />
            <TextField
                label="Password"
                name="password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={setPassword}
                problem={problems.password}
            />
            <TextField
                label="Confirm password"
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={setConfirmPassword}
                problem={problems.confirmPassword}
            />

            <Button type="submit" className="w-full" pending={pending}>
                Create account
            </Button>
        </FormShell>
    );
}
