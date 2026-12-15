// The email address rows of a team's settings form: one choice between no address, a copy of its mail to every member
// and a mailbox of the team's own, with the address under the last two. The settings form shows it while hosted mail
// is on and saves it with the rest. A problem with the address, or the server's word that it is taken, shows under it,
// and one note at the foot says before Save what the change costs the team, its mail or its guests.

import type { TeamAddress } from '@workspace/lib/types/settings';
import { addressLocalPart, memberAddress, validateTeamLocalPart } from '@workspace/lib/validation';
import { Alert, AlertDescription } from '@workspace/ui/components/alert';
import { SwitchRow } from '@workspace/ui/components/layout/app';
import { SelectField } from '@workspace/ui/components/select-field';
import { TextField } from '@workspace/ui/components/text-field';
import { AlertTriangle } from 'lucide-react';

type TeamMailChoice = 'off' | 'copies' | 'mailbox';

export const TEAM_MAIL_LABELS: Record<TeamMailChoice, string> = {
    off: 'Off',
    copies: 'Copy to every member',
    mailbox: 'Team mailbox',
};

const TEAM_MAIL_OPTIONS = (['off', 'copies', 'mailbox'] as const).map((value) => ({
    value,
    label: TEAM_MAIL_LABELS[value],
}));

const TEAM_MAIL_HINTS: Record<TeamMailChoice, string> = {
    off: 'The team has no address, so it gets no mail.',
    copies: 'Each member gets a copy in their own inbox and answers from their own address.',
    mailbox: 'Mail lands in one mailbox that every member opens in Mail and answers from as the team.',
};

export const NO_MEMBERS_NOTE = 'This team has no members, so nobody can read its mailbox.';

// The address as the admin types it: its local part, which the field shows before the mail domain. It and internalOnly
// keep their values under a choice that doesn't show them, so switching back finds them again.
export type TeamAddressDraft = { mail: TeamMailChoice; address: string; internalOnly: boolean };

export function TeamAddressFields({
    saved,
    draft,
    onChange,
    mailDomain,
    noMembers,
    hasAliases,
    taken,
}: {
    saved: TeamAddressDraft;
    draft: TeamAddressDraft;
    onChange: (patch: Partial<TeamAddressDraft>) => void;
    mailDomain: string;
    noMembers: boolean;
    hasAliases: boolean;
    taken?: string;
}) {
    const warnings: string[] = [];
    if (saved.mail === 'mailbox' && draft.mail !== 'mailbox') {
        warnings.push(
            "The mailbox's mail stays on this server out of sight, and comes back when the mailbox is turned on again. Until then members can't open it, and the team's events stop sending updates to guests outside this server.",
        );
    }
    if (
        saved.mail !== 'off' &&
        draft.mail !== 'off' &&
        memberAddress(draft.address, mailDomain) !== memberAddress(saved.address, mailDomain)
    ) {
        warnings.push('The old address stays as an extra address, so its mail still arrives.');
        if (saved.mail === 'mailbox' && draft.mail === 'mailbox') {
            warnings.push('Members must sign in again with the new address in their mail apps.');
        }
    }
    if (saved.internalOnly && draft.mail === 'mailbox') {
        warnings.push('Internal only turns off, so people outside this server can write to the team.');
    }
    if (saved.mail !== 'mailbox' && draft.mail === 'mailbox' && noMembers) warnings.push(NO_MEMBERS_NOTE);
    if (hasAliases && draft.mail === 'off') {
        warnings.push('The extra addresses are removed for good, and mail to them is refused.');
    }

    return (
        <>
            <SelectField
                label="Team mail"
                description={TEAM_MAIL_HINTS[draft.mail]}
                value={draft.mail}
                onChange={(mail) => onChange({ mail })}
                options={TEAM_MAIL_OPTIONS}
            />
            {draft.mail !== 'off' && (
                <TextField
                    label="Address"
                    endAddon={`@${mailDomain}`}
                    value={draft.address}
                    onChange={(address) => onChange({ address })}
                    problem={teamAddressProblem(draft)}
                    error={taken}
                />
            )}
            {draft.mail === 'copies' && (
                <SwitchRow
                    label="Internal only"
                    description="Only people with a mailbox on this server can send to it, in the team or not."
                    checked={draft.internalOnly}
                    onChange={(internalOnly) => onChange({ internalOnly })}
                />
            )}
            {warnings.length > 0 && (
                <Alert variant="warning">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertDescription className="space-y-2">
                        {warnings.map((warning) => (
                            <p key={warning}>{warning}</p>
                        ))}
                    </AlertDescription>
                </Alert>
            )}
        </>
    );
}

// A team's local part has a username's format and none of the names blocked for everyone.
export function teamAddressProblem(draft: TeamAddressDraft): string | null | undefined {
    if (draft.mail === 'off') return undefined;
    const localPart = draft.address.trim().toLowerCase();
    if (!localPart) return 'Add an address';
    return validateTeamLocalPart(localPart);
}

// The form's choice for an address as it is saved, undefined while the team loads.
export function teamAddressDraft(saved: TeamAddress | undefined): TeamAddressDraft {
    if (!saved?.address) return { mail: 'off', address: '', internalOnly: false };
    return {
        mail: saved.mailbox ? 'mailbox' : 'copies',
        address: addressLocalPart(saved.address),
        internalOnly: saved.internalOnly,
    };
}

// What the address write sends, or undefined while the address is as saved. An address switched off goes as none,
// which frees it and the extra ones.
export function teamAddressChange(
    saved: TeamAddressDraft,
    draft: TeamAddressDraft,
    mailDomain: string,
): TeamAddress | undefined {
    const wanted = ({ mail, address, internalOnly }: TeamAddressDraft): TeamAddress => ({
        address: mail === 'off' ? null : memberAddress(address, mailDomain),
        mailbox: mail === 'mailbox',
        internalOnly: mail === 'copies' && internalOnly,
    });
    const next = wanted(draft);
    const was = wanted(saved);
    return next.address === was.address && next.mailbox === was.mailbox && next.internalOnly === was.internalOnly
        ? undefined
        : next;
}
