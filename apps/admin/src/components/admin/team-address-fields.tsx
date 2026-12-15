// The email address rows of a team's settings form: one choice between no address, a copy of its mail to every member
// and a mailbox of the team's own, with the address and the team's extra addresses under the last two. The settings form
// shows it while hosted mail is on and saves it with the rest. A problem with an address, or the server's word that it is
// taken, shows under it, and one note at the foot says before Save what the change costs the team, its mail or its guests.

import { TEAM_ALIASES_MAX } from '@workspace/lib/constants/settings';
import type { TeamAddress, TeamAddressSave, TeamMail } from '@workspace/lib/types/settings';
import {
    ALIAS_LOCAL_PART_MAX_LENGTH,
    addressLocalPart,
    memberAddress,
    validateAliasLocalPart,
    validateTeamLocalPart,
} from '@workspace/lib/validation';
import { Alert, AlertDescription } from '@workspace/ui/components/alert';
import { SwitchRow } from '@workspace/ui/components/layout/app';
import { SelectField } from '@workspace/ui/components/select-field';
import { TextField } from '@workspace/ui/components/text-field';
import { ValueRows } from '@workspace/ui/components/value-rows';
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

// The addresses as the admin types them, local parts before the mail domain but for an extra address saved off it. They
// and internalOnly keep their values under a choice that doesn't show them, so switching back finds them again.
export type TeamAddressDraft = { mail: TeamMailChoice; address: string; aliases: string[]; internalOnly: boolean };

// The server's word that an address is taken, with the field and the text it was about, so other text drops it.
export type TeamAddressTaken = { field: 'address' | 'alias'; value: string; message: string };

export function TeamAddressFields({
    saved,
    draft,
    onChange,
    mailDomain,
    noMembers,
    taken,
}: {
    saved: TeamAddressDraft;
    draft: TeamAddressDraft;
    onChange: (patch: Partial<TeamAddressDraft>) => void;
    mailDomain: string;
    noMembers: boolean;
    taken?: TeamAddressTaken;
}) {
    const warnings: string[] = [];
    if (saved.mail === 'mailbox' && draft.mail !== 'mailbox') {
        warnings.push(
            "The mailbox's mail stays on this server out of sight, and comes back when the mailbox is turned on again. Until then members can't open it, and the team's events stop sending updates to guests outside this server.",
        );
    }
    if (
        saved.mail === 'mailbox' &&
        draft.mail === 'mailbox' &&
        memberAddress(draft.address, mailDomain) !== memberAddress(saved.address, mailDomain)
    ) {
        const old = memberAddress(saved.address, mailDomain);
        const keptAsExtra = draft.aliases.some((alias) => alias.trim() && memberAddress(alias, mailDomain) === old);
        warnings.push(
            keptAsExtra
                ? 'Mail to the old address still arrives, as an extra address. Members must sign in again with the new address in their mail apps.'
                : "The old address is freed at once: mail to it is refused, and so is a guest's answer to an invitation already sent. Members must sign in again with the new address in their mail apps.",
        );
    }
    if (saved.internalOnly && draft.mail === 'mailbox') {
        warnings.push('Internal only turns off, so people outside this server can write to the team.');
    }
    if (saved.mail !== 'mailbox' && draft.mail === 'mailbox' && noMembers) warnings.push(NO_MEMBERS_NOTE);
    if (saved.aliases.length > 0 && draft.mail === 'off') {
        warnings.push('The extra addresses go too, and mail to them is refused.');
    }
    const takenAs = (field: TeamAddressTaken['field'], value: string) =>
        taken?.field === field && taken.value === value ? taken.message : undefined;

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
                <>
                    <TextField
                        label="Address"
                        endAddon={`@${mailDomain}`}
                        value={draft.address}
                        onChange={(address) => onChange({ address })}
                        problem={teamAddressProblem(draft)}
                        error={takenAs('address', draft.address)}
                    />
                    <ValueRows
                        label="Extra addresses"
                        description="Mail to these goes wherever the team's mail goes."
                        rowLabel="Extra address"
                        addLabel="Add address"
                        values={draft.aliases}
                        onChange={(aliases) => onChange({ aliases })}
                        problems={teamAliasProblems(draft, saved)}
                        errors={draft.aliases.map((alias) => takenAs('alias', alias))}
                        endAddon={(alias) => !alias.includes('@') && `@${mailDomain}`}
                        maxLength={ALIAS_LOCAL_PART_MAX_LENGTH}
                        allowNone
                        limit={{
                            max: TEAM_ALIASES_MAX,
                            note: `A team can have up to ${TEAM_ALIASES_MAX} extra addresses.`,
                        }}
                    />
                </>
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

// One problem per extra address, as teamAddressProblem's for the main one. An empty row is left out of the save, and a
// row kept as saved needs no check, though it may be on a mail domain the server had before.
export function teamAliasProblems(draft: TeamAddressDraft, saved: TeamAddressDraft): (string | null)[] {
    if (draft.mail === 'off') return [];
    const localParts = draft.aliases.map((alias) => alias.trim().toLowerCase());
    return draft.aliases.map((alias, index) => {
        const localPart = alias.trim().toLowerCase();
        if (!localPart) return null;
        if (localParts.indexOf(localPart) < index) return 'Already in the list';
        if (localPart === draft.address.trim().toLowerCase()) return "This is the team's address";
        if (saved.aliases.includes(alias)) return null;
        return validateAliasLocalPart(localPart);
    });
}

// The form's choice for an address as it is saved, undefined while the team loads. An extra address off the mail domain,
// as after the domain changed, stays whole, so it shows as it is and its removal names it.
export function teamAddressDraft(saved: TeamMail | undefined, mailDomain: string | undefined): TeamAddressDraft {
    if (!saved?.address) return { mail: 'off', address: '', aliases: [], internalOnly: false };
    const asTyped = (alias: string) => {
        const localPart = addressLocalPart(alias);
        return mailDomain && memberAddress(localPart, mailDomain) !== alias ? alias : localPart;
    };
    return {
        mail: saved.mailbox ? 'mailbox' : 'copies',
        address: addressLocalPart(saved.address),
        aliases: saved.aliases.map(asTyped),
        internalOnly: saved.internalOnly,
    };
}

// What the address write sends, or undefined while the addresses are as saved. The extra addresses go as what was added
// and removed, and not at all with the address switched off, which frees every address the team has.
export function teamAddressChange(
    saved: TeamAddressDraft,
    draft: TeamAddressDraft,
    mailDomain: string,
): TeamAddressSave | undefined {
    const wanted = ({ mail, address, internalOnly }: TeamAddressDraft): TeamAddress => ({
        address: mail === 'off' ? null : memberAddress(address, mailDomain),
        mailbox: mail === 'mailbox',
        internalOnly: mail === 'copies' && internalOnly,
    });
    const next = wanted(draft);
    const was = wanted(saved);
    const extras = ({ aliases }: TeamAddressDraft) =>
        new Set(aliases.filter((alias) => alias.trim()).map((alias) => memberAddress(alias, mailDomain)));
    const kept = extras(saved);
    const typed = extras(draft);
    const add = next.address === null ? [] : [...typed].filter((alias) => !kept.has(alias));
    const remove = next.address === null ? [] : [...kept].filter((alias) => !typed.has(alias));
    if (add.length > 0 || remove.length > 0) {
        return { ...next, aliases: { ...(add.length > 0 && { add }), ...(remove.length > 0 && { remove }) } };
    }
    return next.address === was.address && next.mailbox === was.mailbox && next.internalOnly === was.internalOnly
        ? undefined
        : next;
}
