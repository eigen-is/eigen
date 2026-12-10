// The email address part of a team's settings form: a switch that gives the team an address on the server's mail
// domain, and once it is on, the address and whether it is internal only. The settings form shows it while hosted mail
// is on and saves it with the rest. A problem with the address, or the server's word that it is taken, shows under it.

import type { TeamAddress } from '@workspace/lib/types/settings';
import { memberAddress, validateTeamLocalPart } from '@workspace/lib/validation';
import { Field, FieldContent, FieldError, FieldLabel } from '@workspace/ui/components/field';
import { useFormSubmitted } from '@workspace/ui/components/form-shell';
import { MailDomainInput } from '@workspace/ui/components/mail-domain-input';
import { useId } from 'react';
import { SwitchRow } from './switch-row';

// The address as the admin types it: its local part, which the field shows before the mail domain.
export type TeamAddressDraft = { addressEnabled: boolean; address: string; internalOnly: boolean };

export function TeamAddressFields({
    draft,
    onChange,
    mailDomain,
    taken,
}: {
    draft: TeamAddressDraft;
    onChange: (patch: Partial<TeamAddressDraft>) => void;
    mailDomain: string;
    taken?: string;
}) {
    const id = useId();
    const submitted = useFormSubmitted();
    const problem = taken ?? (submitted ? teamAddressProblem(draft) : undefined);

    return (
        <div className="space-y-4">
            <SwitchRow
                label="Email address"
                checked={draft.addressEnabled}
                onChange={(addressEnabled) => onChange({ addressEnabled })}
            />
            {draft.addressEnabled && (
                <>
                    <Field>
                        <FieldLabel htmlFor={`${id}-address`}>Address</FieldLabel>
                        <FieldContent>
                            <MailDomainInput
                                id={`${id}-address`}
                                value={draft.address}
                                onChange={(e) => onChange({ address: e.target.value })}
                                mailDomain={mailDomain}
                                autoComplete="off"
                                aria-invalid={!!problem || undefined}
                                aria-describedby={problem ? `${id}-address-error` : undefined}
                            />
                            {problem && <FieldError id={`${id}-address-error`}>{problem}</FieldError>}
                        </FieldContent>
                    </Field>
                    <SwitchRow
                        label="Internal only"
                        description="Only people with a mailbox on this server can send to it, in the team or not."
                        checked={draft.internalOnly}
                        onChange={(internalOnly) => onChange({ internalOnly })}
                    />
                </>
            )}
        </div>
    );
}

// A team's local part has a username's format and none of the names blocked for everyone.
export function teamAddressProblem(draft: TeamAddressDraft): string | undefined {
    if (!draft.addressEnabled) return undefined;
    const localPart = draft.address.trim().toLowerCase();
    if (!localPart) return 'Add an address';
    return validateTeamLocalPart(localPart) ?? undefined;
}

// What the address write sends, or undefined while it is the saved one. An address switched off goes as none, which
// frees it; one saved on a mail domain the server has since left counts as changed.
export function teamAddressChange(
    saved: TeamAddress,
    draft: TeamAddressDraft,
    mailDomain: string,
): TeamAddress | undefined {
    const next: TeamAddress = draft.addressEnabled
        ? { address: memberAddress(draft.address, mailDomain), internalOnly: draft.internalOnly }
        : { address: null, internalOnly: false };
    return next.address === saved.address && next.internalOnly === saved.internalOnly ? undefined : next;
}
