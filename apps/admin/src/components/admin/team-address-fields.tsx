// The email address part of a team's settings form: a switch that gives the team an address on the server's mail
// domain, and once it is on, the address and whether it is internal only. The settings form shows it while hosted mail
// is on and saves it with the rest. A problem with the address, or the server's word that it is taken, shows under it,
// and before Save it says what turning a saved address off, closing it or changing it does to the team's guests.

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
    saved,
    draft,
    onChange,
    mailDomain,
    taken,
}: {
    saved: TeamAddressDraft;
    draft: TeamAddressDraft;
    onChange: (patch: Partial<TeamAddressDraft>) => void;
    mailDomain: string;
    taken?: string;
}) {
    const id = useId();
    const submitted = useFormSubmitted();
    const problem = taken ?? (submitted ? teamAddressProblem(draft) : undefined);
    const kept = saved.addressEnabled && draft.addressEnabled;
    const renamed = kept && draft.address.trim().toLowerCase() !== saved.address;
    const closed = kept && !saved.internalOnly && draft.internalOnly;

    return (
        <div className="space-y-4">
            <SwitchRow
                label="Email address"
                description="Mail to this address goes to every member."
                checked={draft.addressEnabled}
                onChange={(addressEnabled) => onChange({ addressEnabled })}
            />
            {saved.addressEnabled && !draft.addressEnabled && (
                <p className="text-xs text-muted-foreground">
                    Turning this off frees the address. The team's events stop sending updates to guests outside this
                    server, and mail to the address is refused.
                </p>
            )}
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
                            {renamed && (
                                <p className="text-xs text-muted-foreground">
                                    The old address is freed at once, and replies to it bounce.
                                </p>
                            )}
                        </FieldContent>
                    </Field>
                    <SwitchRow
                        label="Internal only"
                        description="Only people with a mailbox on this server can send to it, in the team or not."
                        checked={draft.internalOnly}
                        onChange={(internalOnly) => onChange({ internalOnly })}
                    />
                    {closed && (
                        <p className="text-xs text-muted-foreground">
                            Guests outside this server can't reply to the team's events any more: their replies to this
                            address are refused.
                        </p>
                    )}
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

// What the address write sends, or undefined while the address is as saved. An address switched off goes as none,
// which frees it.
export function teamAddressChange(
    saved: TeamAddressDraft,
    draft: TeamAddressDraft,
    mailDomain: string,
): TeamAddress | undefined {
    const wanted = (address: TeamAddressDraft): TeamAddress =>
        address.addressEnabled
            ? { address: memberAddress(address.address, mailDomain), internalOnly: address.internalOnly }
            : { address: null, internalOnly: false };
    const next = wanted(draft);
    const was = wanted(saved);
    return next.address === was.address && next.internalOnly === was.internalOnly ? undefined : next;
}
