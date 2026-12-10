// The mail address part of a team's settings form: a switch that gives the team an address on the server's mail
// domain, and once it is on, the address and whether it is internal only. The settings form shows it while hosted mail
// is on and saves it with the rest. A problem with the address, or the server's word that it is taken, shows under it.

import type { TeamAddress } from '@workspace/lib/types/settings';
import { memberAddress, validateTeamLocalPart } from '@workspace/lib/validation';
import { Field, FieldContent, FieldError, FieldLabel } from '@workspace/ui/components/field';
import { useFormSubmitted } from '@workspace/ui/components/form-shell';
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@workspace/ui/components/input-group';
import { Label } from '@workspace/ui/components/label';
import { Switch } from '@workspace/ui/components/switch';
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
            <div className="flex items-center justify-between">
                <Label htmlFor={`${id}-enabled`}>Mail address</Label>
                <Switch
                    id={`${id}-enabled`}
                    checked={draft.addressEnabled}
                    onCheckedChange={(addressEnabled) => onChange({ addressEnabled })}
                />
            </div>
            {draft.addressEnabled && (
                <>
                    <Field>
                        <FieldLabel htmlFor={`${id}-address`}>Address</FieldLabel>
                        <FieldContent>
                            <InputGroup>
                                <InputGroupInput
                                    id={`${id}-address`}
                                    value={draft.address}
                                    onChange={(e) => onChange({ address: e.target.value })}
                                    autoComplete="off"
                                    aria-invalid={!!problem || undefined}
                                    aria-describedby={problem ? `${id}-address-error` : undefined}
                                />
                                <InputGroupAddon align="inline-end">
                                    <InputGroupText>@{mailDomain}</InputGroupText>
                                </InputGroupAddon>
                            </InputGroup>
                            {problem && <FieldError id={`${id}-address-error`}>{problem}</FieldError>}
                        </FieldContent>
                    </Field>
                    <SwitchRow
                        label="Internal only"
                        description="Everyone with a mailbox on this server can still write to it, in the team or not. Mail from outside is refused."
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
    return JSON.stringify(next) === JSON.stringify(wanted(saved)) ? undefined : next;
}
