// The admin's dialog for a new user account: name, address, role and password. The users table opens it, and its hook
// creates the account on the server. A username goes on the server's mail domain, and a full address may be on an SSO
// domain instead, where a member can sign in with SSO alone and gets no password. Otherwise it suggests a random
// password the admin may edit or copy. Create with a field missing or wrong, such as a password that is too short or
// an address the server already has, says so under that field and creates nothing.

import { useCreateUser } from '@workspace/lib/admin';
import { AppError } from '@workspace/lib/api-error';
import { MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import { usePublicConfig } from '@workspace/lib/public';
import type { AssignableRole } from '@workspace/lib/types/admin';
import {
    addressDomain,
    addressLocalPart,
    FIELD_MESSAGES,
    isSsoAddress,
    MIN_PASSWORD_LENGTH,
    memberAddress,
    validateEmailAddress,
    validateUsername,
} from '@workspace/lib/validation';
import { isPasswordAddress } from '@workspace/lib/validation/password-address';
import { Field, FieldLabel } from '@workspace/ui/components/field';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { LoadingState, SwitchRow } from '@workspace/ui/components/layout/app';
import { TextField } from '@workspace/ui/components/text-field';
import { useId, useState } from 'react';
import { generatePassword, NewPasswordField } from './new-password-field';
import { RoleSelect } from './role-select';

type CreateUserDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
};

export function CreateUserDialog({ open, onOpenChange }: CreateUserDialogProps) {
    const { data: config } = usePublicConfig();

    return (
        <FormDialog open={open} onOpenChange={onOpenChange} title="Create user">
            {config ? (
                <CreateUserForm mailDomain={config.mailDomain} ssoDomains={config.ssoDomains} />
            ) : (
                <LoadingState />
            )}
        </FormDialog>
    );
}

type Domains = { mailDomain: string; ssoDomains: readonly string[] };
type NewUser = { name: string; username: string; password: string };
// The server's word that an address is taken, kept with the username it was about, so another username drops it.
type Taken = { username: string; message: string };

function CreateUserForm({ mailDomain, ssoDomains }: Domains) {
    const [suggested] = useState(generatePassword);
    const [user, setUser] = useState<NewUser>({ name: '', username: '', password: suggested });
    const [role, setRole] = useState<AssignableRole>('member');
    const [ssoOnly, setSsoOnly] = useState(true);
    const [taken, setTaken] = useState<Taken>();
    const createUser = useCreateUser();
    const roleId = useId();
    const email = memberAddress(user.username, mailDomain);
    const offersSsoOnly = role === 'member' && ssoDomains.includes(addressDomain(email));
    const passwordless = offersSsoOnly && ssoOnly;
    const problems = {
        name: !user.name.trim() && FIELD_MESSAGES.nameMissing,
        username: addressProblem(user.username, { mailDomain, ssoDomains }, passwordless),
        password: !passwordless && user.password.length < MIN_PASSWORD_LENGTH && FIELD_MESSAGES.passwordTooShort,
    };
    const update = (patch: Partial<NewUser>) => setUser((prev) => ({ ...prev, ...patch }));

    return (
        <FormDialogForm
            changed={
                user.name !== '' || user.username !== '' || user.password !== suggested || role !== 'member' || !ssoOnly
            }
            submitLabel="Create"
            onSubmit={async () => {
                if (Object.values(problems).some(Boolean)) return false;
                try {
                    await createUser.mutateAsync({
                        name: user.name.trim(),
                        email,
                        password: passwordless ? undefined : user.password,
                        role,
                    });
                } catch (e) {
                    // The hook toasted every other failure.
                    if (!(e instanceof AppError) || e.status !== 409) throw e;
                    setTaken({ username: user.username, message: e.message });
                    return false;
                }
            }}
        >
            <TextField
                label="Name"
                maxLength={MEMBER_NAME_MAX_LENGTH}
                value={user.name}
                onChange={(name) => update({ name })}
                problem={problems.name}
            />
            <TextField
                label={ssoDomains.length > 0 ? 'Username or email' : 'Username'}
                endAddon={!user.username.includes('@') && `@${mailDomain}`}
                value={user.username}
                onChange={(username) => update({ username })}
                problem={problems.username}
                error={taken?.username === user.username && taken.message}
            />
            <Field>
                <FieldLabel htmlFor={roleId}>Role</FieldLabel>
                <RoleSelect id={roleId} value={role} onChange={setRole} />
            </Field>

            {offersSsoOnly && (
                <SwitchRow
                    label="Signs in with SSO only"
                    description="No password. Their first sign-in with SSO opens this account."
                    checked={ssoOnly}
                    onChange={setSsoOnly}
                />
            )}

            {!passwordless && (
                <NewPasswordField
                    label="Password"
                    password={user.password}
                    onPasswordChange={(password) => update({ password })}
                    problem={problems.password}
                />
            )}
        </FormDialogForm>
    );
}

// A member's address is a username on the mail domain, or typed whole on an SSO domain. The account must be able to sign
// in: with a password on any address better-auth takes, and without one on an address that is plain as typed.
function addressProblem(
    username: string,
    { mailDomain, ssoDomains }: Domains,
    passwordless: boolean,
): string | null | undefined {
    if (!username) return FIELD_MESSAGES.usernameMissing;
    const address = memberAddress(username, mailDomain);
    const domain = addressDomain(address);
    const signInProblem = !passwordless && !isPasswordAddress(address) ? FIELD_MESSAGES.invalidEmail : null;
    if (domain === mailDomain) return validateUsername(addressLocalPart(address)) ?? signInProblem;
    if (!ssoDomains.includes(domain)) {
        return `Use an address on ${[...new Set([mailDomain, ...ssoDomains])].join(' or ')}`;
    }
    if (!validateEmailAddress(address)) return FIELD_MESSAGES.invalidEmail;
    if (passwordless && !isSsoAddress(username.trim())) return FIELD_MESSAGES.ssoAddress;
    return signInProblem;
}
