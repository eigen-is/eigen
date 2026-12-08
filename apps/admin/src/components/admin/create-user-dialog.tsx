// The admin's dialog for a new user account: name, address, role and password. The users table opens it, and its hook
// creates the account on the server. A username goes on the server's mail domain, and a full address may be on a
// sign-on domain instead, where a member can sign in with the company account alone and gets no password. Otherwise it
// suggests a random password the admin may edit or copy. Create with a field missing or wrong, such as a password that
// is too short or an address the server already has, says so under that field and creates nothing.

import { useCreateUser } from '@workspace/lib/admin';
import { AppError } from '@workspace/lib/api-error';
import { usePublicConfig } from '@workspace/lib/public';
import type { AssignableRole } from '@workspace/lib/types/admin';
import {
    addressDomain,
    FIELD_MESSAGES,
    isSsoAddress,
    MIN_PASSWORD_LENGTH,
    memberAddress,
    validateEmailAddress,
    validateUsername,
} from '@workspace/lib/validation';
import { Field, FieldContent, FieldError, FieldLabel } from '@workspace/ui/components/field';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { useFormSubmitted } from '@workspace/ui/components/form-shell';
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@workspace/ui/components/input-group';
import { LoadingState } from '@workspace/ui/components/layout/app';
import { RequiredTextField } from '@workspace/ui/components/required-text-field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select';
import { useId, useState } from 'react';
import { generatePassword, NewPasswordField } from './new-password-field';
import { SwitchRow } from './switch-row';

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

// Mounted with the dialog, so each opening starts empty and suggests a new password.
function CreateUserForm({ mailDomain, ssoDomains }: Domains) {
    const [suggested] = useState(generatePassword);
    const [user, setUser] = useState<NewUser>({ name: '', username: '', password: suggested });
    const [role, setRole] = useState<AssignableRole>('member');
    const [companyOnly, setCompanyOnly] = useState(true);
    const [taken, setTaken] = useState<Taken>();
    const createUser = useCreateUser();
    const roleId = useId();
    const email = memberAddress(user.username, mailDomain);
    const offersCompanyOnly = role === 'member' && ssoDomains.includes(addressDomain(email));
    const passwordless = offersCompanyOnly && companyOnly;

    return (
        <FormDialogForm
            changed={
                user.name !== '' ||
                user.username !== '' ||
                user.password !== suggested ||
                role !== 'member' ||
                !companyOnly
            }
            submitLabel="Create"
            onSubmit={async () => {
                if (
                    !user.name.trim() ||
                    addressProblem(user.username, { mailDomain, ssoDomains }, passwordless) ||
                    (!passwordless && user.password.length < MIN_PASSWORD_LENGTH)
                ) {
                    return false;
                }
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
            <CreateUserFields
                user={user}
                onChange={(patch) => setUser((prev) => ({ ...prev, ...patch }))}
                domains={{ mailDomain, ssoDomains }}
                passwordless={passwordless}
                taken={taken?.username === user.username ? taken.message : undefined}
            />

            <Field>
                <FieldLabel htmlFor={roleId}>Role</FieldLabel>
                <FieldContent>
                    <Select
                        value={role}
                        // The two items below are the whole of what this can hand back.
                        onValueChange={(value) => setRole(value === 'admin' ? 'admin' : 'member')}
                    >
                        <SelectTrigger id={roleId}>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="member">Member</SelectItem>
                            <SelectItem value="admin">Admin</SelectItem>
                        </SelectContent>
                    </Select>
                </FieldContent>
            </Field>

            {offersCompanyOnly && (
                <SwitchRow
                    label="Signs in with their company account only"
                    description={
                        companyOnly
                            ? 'No password. Their first sign-in with the company account opens this account.'
                            : undefined
                    }
                    checked={companyOnly}
                    onChange={setCompanyOnly}
                />
            )}

            {!passwordless && (
                <NewPasswordField
                    label="Password"
                    password={user.password}
                    onPasswordChange={(password) => setUser((prev) => ({ ...prev, password }))}
                />
            )}
        </FormDialogForm>
    );
}

// Its own component, so it reads whether its form's Create was pressed.
function CreateUserFields({
    user,
    onChange,
    domains,
    passwordless,
    taken,
}: {
    user: NewUser;
    onChange: (patch: Partial<NewUser>) => void;
    domains: Domains;
    passwordless: boolean;
    taken?: string;
}) {
    const id = useId();
    const submitted = useFormSubmitted();
    const problem = taken ?? (submitted ? addressProblem(user.username, domains, passwordless) : undefined);

    return (
        <>
            <RequiredTextField
                label="Name"
                value={user.name}
                onChange={(name) => onChange({ name })}
                message={FIELD_MESSAGES.nameMissing}
            />

            <Field>
                <FieldLabel htmlFor={`${id}-username`}>Username</FieldLabel>
                <FieldContent>
                    <InputGroup>
                        <InputGroupInput
                            id={`${id}-username`}
                            value={user.username}
                            onChange={(e) => onChange({ username: e.target.value })}
                            autoComplete="off"
                            aria-invalid={!!problem || undefined}
                            aria-describedby={problem ? `${id}-username-error` : undefined}
                        />
                        {!user.username.includes('@') && (
                            <InputGroupAddon align="inline-end">
                                <InputGroupText>@{domains.mailDomain}</InputGroupText>
                            </InputGroupAddon>
                        )}
                    </InputGroup>
                    {problem && <FieldError id={`${id}-username-error`}>{problem}</FieldError>}
                </FieldContent>
            </Field>
        </>
    );
}

// A member's address is on the mail domain, where its local part is a username, or on a sign-on domain, where the
// company chose it and typed it whole. A login system signs in a plain address alone, so one without a password must be
// plain as typed, before lower-casing turns a Kelvin sign into a plain k.
function addressProblem(
    username: string,
    { mailDomain, ssoDomains }: Domains,
    passwordless: boolean,
): string | undefined {
    if (!username) return FIELD_MESSAGES.usernameMissing;
    const address = memberAddress(username, mailDomain);
    const domain = addressDomain(address);
    if (domain === mailDomain) return validateUsername(address.slice(0, address.lastIndexOf('@'))) ?? undefined;
    if (!ssoDomains.includes(domain)) return `Use an address on ${[mailDomain, ...ssoDomains].join(' or ')}`;
    if (!validateEmailAddress(address)) return FIELD_MESSAGES.invalidEmail;
    if (passwordless && !isSsoAddress(username.trim())) {
        return "A company account's address can only use letters, digits, dots, hyphens and underscores";
    }
}
