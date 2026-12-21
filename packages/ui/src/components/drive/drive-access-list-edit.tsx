// The editable half of the Share dialog: add people or a team, change or remove each one's access, set the link's
// general access and the day it ends and, for the owner, whether editors may share. It mounts with the dialog, so each
// opening starts from the item as it is. Save sends only what changed, by the reference stored, so an old dialog can't
// undo what another sharer added since. A person the server refuses shows under the people field. Anyone with the link
// is offered where the server takes it, and always on an item that has it, so it can be closed.

import { getDriveShareUrl } from '@workspace/lib/api';
import { useAuth, useMyReference } from '@workspace/lib/auth';
import { addDays } from '@workspace/lib/calendar';
import { copyToClipboard } from '@workspace/lib/clipboard';
import {
    isRefusedPerson,
    useDriveAccess,
    useEffectiveMembers,
    useIsEffectiveOwner,
    useUpdateACL,
} from '@workspace/lib/drive';
import { useMyTeams } from '@workspace/lib/home';
import { usePeople, usePublicConfig } from '@workspace/lib/public';
import type { DrivePath } from '@workspace/lib/types/drive';
import { canHaveLink } from '@workspace/lib/types/drive';
import type { DirectAccessItem, DriveACLDelta, DriveVisibility } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference, referenceKind, teamOwnerId } from '@workspace/lib/types/owner';
import { cleanAddress, FIELD_MESSAGES } from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import { Checkbox } from '@workspace/ui/components/checkbox';
import { DateCalendar } from '@workspace/ui/components/date-calendar';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { FooterTool, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { Popover, PopoverContent, PopoverTrigger } from '@workspace/ui/components/popover';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from '@workspace/ui/components/select';
import { Separator } from '@workspace/ui/components/separator';
import { useNow } from '@workspace/ui/hooks/use-now';
import { ClipboardCopy, Link, Mail, Pencil, Timer, Trash2, Users } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ContactAddRow } from '../contacts/contact-add-row';
import { useContactInput } from '../contacts/use-contact-input';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { UserItem } from '../user/user-item';
import { AccessEnds, GENERAL_ACCESS, GeneralAccess } from './drive-access-list';

const GENERAL_ACCESS_CHOICES = (['private', 'public-read', 'link'] as const).map((value) => ({
    value,
    label: GENERAL_ACCESS[value].label,
}));
const LINK_PERMISSIONS = [
    { value: 'public-write', label: 'Can edit' },
    { value: 'public-read', label: 'Can view' },
] as const;

const PUBLIC_LINK_NOTE = 'Anyone on the internet with the link can view';
const PUBLIC_LINKS_OFF_NOTE = 'Public links are turned off on this server, so this link opens nothing.';

export type DriveAccessListEditProps = {
    path: DrivePath;
    onEmailClick: () => void;
    requester?: Reference;
};

export function DriveAccessListEdit({ path, onEmailClick, requester }: DriveAccessListEditProps) {
    const [hasChanges, setHasChanges] = useState(false);
    const [directListOverride, setDirectListOverride] = useState<DirectAccessItem[] | undefined>();

    const { baseDirectList, directList, inheritedList } = useDriveAccess(path, directListOverride);

    // Undefined until picked here, so a save that only changes people never sends back a general access or a sharing
    // rule another sharer has changed since.
    const [visibilityOverride, setVisibilityOverride] = useState<DriveVisibility | undefined>();
    const visibility = visibilityOverride ?? path.visibility;
    const [sharingRestrictedOverride, setSharingRestrictedOverride] = useState<boolean | undefined>();
    const sharingRestricted = sharingRestrictedOverride ?? path.sharingRestricted;
    // The same for the moment the access ends; null removes it.
    const [endOverride, setEndOverride] = useState<Date | null>();
    const end = endOverride === undefined ? path.visibilityExpiresAt : endOverride;
    const now = useNow();

    const { data: myTeams } = useMyTeams();

    const isEffectiveOwner = useIsEffectiveOwner(path.ownerId);
    const { user } = useAuth();
    const updateACL = useUpdateACL(user?.id ?? '');
    const myRef = useMyReference();
    const myEmail = cleanAddress(user?.email ?? '');

    const { data: members } = useEffectiveMembers(path.ownerId, path.mountId, path.id);
    // Today's address of each person the item or the user's teams know, to the reference a share entry holds for them.
    // A teammate comes with theirs; for the others the lookup gives it.
    const people = usePeople(useMemo(() => (members ?? []).map((member) => member.ref), [members]));
    const refByAddress = useMemo(
        () =>
            new Map<string, Reference>([
                ...(members ?? []).flatMap((member): [string, Reference][] => {
                    const email = people[member.ref]?.resolvedEmail;
                    return email ? [[cleanAddress(email), member.ref]] : [];
                }),
                ...(myTeams ?? []).flatMap((team) =>
                    team.members.map((member): [string, Reference] => [cleanAddress(member.email), member.ref]),
                ),
            ]),
        [members, people, myTeams],
    );

    const formId = useId();

    const { data: publicConfig } = usePublicConfig();
    const offersLink = path.visibility === 'link' || (publicConfig?.publicLinks === true && canHaveLink(path.type));
    const choices = GENERAL_ACCESS_CHOICES.filter(({ value }) => value !== 'link' || offersLink);
    const linkNote = publicConfig?.publicLinks === false ? PUBLIC_LINKS_OFF_NOTE : PUBLIC_LINK_NOTE;

    // A pick's reference, else the one a known address names, else the address typed, which the server turns into a
    // member's when one holds it. Your own address is your own entry.
    const rowId = ({ email, ref }: { email: string; ref?: Reference }): Reference | undefined =>
        myRef && email === myEmail ? myRef : (ref ?? refByAddress.get(email) ?? parseReference(email)?.ref);

    // A person set to Remove comes back with the access they had, your own entry included.
    const withPerson = (id: Reference): DirectAccessItem[] => {
        const removed = directList.find((item) => item.id === id);
        const restored = baseDirectList.find((item) => item.id === id && item.read);
        return removed
            ? directList.map((item) => (item === removed ? (restored ?? { ...item, read: true, write: true }) : item))
            : [...directList, { id, read: true, write: true, owner: false }];
    };

    // Who has access here, by reference and by the address of a member the list holds by id, so typing or picking them
    // is refused either way. A person set to Remove may be added again, and your own address gets its own answer.
    const holders = directList.filter((item) => item.read).map((item) => item.id);
    const listed: string[] = [
        ...holders,
        ...[...refByAddress]
            .filter(([email, ref]) => email !== myEmail && holders.includes(ref))
            .map(([email]) => email),
    ];
    // The suggestions also leave out every row shown, and you.
    const notSuggested = [...listed, ...[...directList, ...inheritedList].map((item) => item.id), myEmail];

    const contactInput = useContactInput({
        listed,
        onAdd: (person) => {
            const id = rowId(person);
            if (!id) return FIELD_MESSAGES.invalidEmail;
            const setToRemove = directList.some((item) => item.id === id && !item.read);
            if (id === myRef && !setToRemove) return 'You already have access';
            setDirectListOverride(withPerson(id));
            setHasChanges(true);
        },
    });

    // The person an access request names waits in the list, so Save shares with them, or the server says why not.
    const addRequester = useEffectEvent((ref: Reference) => {
        if (directList.some((item) => item.id === ref && item.read)) return;
        setDirectListOverride(withPerson(ref));
        setHasChanges(true);
    });
    useEffect(() => {
        if (requester) addRequester(requester);
    }, [requester]);

    const handleAddTeam = (teamId: string) => {
        const id = teamOwnerId(teamId);
        if (directList.some((item) => item.id === id)) return;
        setDirectListOverride((prev) => [...(prev ?? baseDirectList), { id, read: true, write: true, owner: false }]);
        setHasChanges(true);
    };

    const handlePermissionChange = (id: string, permission: string) => {
        setDirectListOverride((prev) =>
            (prev ?? baseDirectList).map((item) =>
                item.id === id ? { ...item, read: permission !== 'remove', write: permission === 'editor' } : item,
            ),
        );
        setHasChanges(true);
    };

    const handleVisibilityChange = (newVisibility: DriveVisibility) => {
        setVisibilityOverride(newVisibility);
        setHasChanges(true);
    };

    const handleEndChange = (newEnd: Date | null) => {
        setEndOverride(newEnd);
        setHasChanges(true);
    };

    // The bin or the calendar that had the focus is gone once the date is, so General access takes it.
    const generalAccessTrigger = useRef<HTMLButtonElement>(null);
    const handleEndRemove = () => {
        flushSync(() => handleEndChange(null));
        generalAccessTrigger.current?.focus();
    };

    // Another access starts without a date, and Add end date leaves the access as it is.
    const handleGeneralAccessChange = (value: string) => {
        if (value === 'end-date') {
            // The last day is 30 days from today, so the access ends at the midnight after it.
            handleEndChange(addDays(now, 31));
            return;
        }
        const choice = choices.find((option) => option.value === value);
        if (!choice) return;
        handleVisibilityChange(choice.value);
        setEndOverride(null);
    };

    const handleSharingRestrictedChange = (checked: boolean | 'indeterminate') => {
        setSharingRestrictedOverride(!checked);
        setHasChanges(true);
    };

    const handleSave = async () => {
        // A person still typed in the field is saved with the rest, built here since the state update hasn't rendered
        // yet.
        const typed = contactInput.commitTyped();
        if ('refused' in typed) return false;
        const added = typed.added && rowId(typed.added);
        if (!hasChanges && !added) return;
        const list = added ? withPerson(added) : directList;
        const base = new Map(baseDirectList.filter((item) => !item.owner).map((item) => [item.id, item]));
        const add: NonNullable<DriveACLDelta['add']> = [];
        const remove: string[] = [];

        for (const item of list) {
            if (item.owner) continue;
            const prev = base.get(item.id);
            if (item.read || item.write) {
                if (!prev || prev.read !== item.read || prev.write !== item.write) {
                    add.push({ id: item.id, read: item.read, write: item.write });
                }
            } else if (prev) {
                // Remove in the picker clears both read and write.
                remove.push(item.id);
            }
        }

        try {
            await updateACL.mutateAsync({
                path,
                add,
                remove,
                visibility: visibilityOverride,
                // The server stores a picked access with the date sent beside it, and refuses a date on Restricted, such
                // as one another sharer set while this dialog was open.
                visibilityExpiresAt:
                    visibility !== 'private' && (visibilityOverride || endOverride !== undefined) ? end : undefined,
                sharingRestricted: sharingRestrictedOverride,
            });
        } catch (error) {
            // The hook toasted every other failure.
            if (!isRefusedPerson(error)) throw error;
            contactInput.refuse(error.message);
            return false;
        }
    };

    return (
        <FormDialogForm
            submitLabel="Save"
            changed={hasChanges || contactInput.hasText}
            onSubmit={handleSave}
            footerStart={
                myTeams &&
                myTeams.length > 0 && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <FooterTool icon={Users} label="Share with team" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                            {myTeams.map((team) => (
                                <DropdownMenuItem
                                    key={team.id}
                                    onClick={() => handleAddTeam(team.id)}
                                    disabled={directList.some((i) => i.id === teamOwnerId(team.id))}
                                >
                                    <Users className="h-4 w-4" />
                                    {team.name}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )
            }
        >
            <label htmlFor={formId} className="sr-only">
                Add people
            </label>
            {/* Enter here adds the person typed, and never submits. */}
            <ContactAddRow
                id={formId}
                value={contactInput.value}
                onChange={contactInput.handleChange}
                onSubmit={contactInput.submit}
                onPick={contactInput.pick}
                error={contactInput.error}
                excludeIds={notSuggested}
                className="mt-2"
            />

            <Separator />

            {/* A long list scrolls on its own, so General access and the footer stay in view. */}
            <div className="app-gutter-bleed space-y-2 overflow-y-auto max-h-[40vh]">
                <div className="flex items-center justify-between rounded-md bg-muted/50 px-2 py-1.5">
                    <h4 className="text-sm font-medium">People with access</h4>
                    <div className="flex items-center gap-0.5">
                        <TooltipButton
                            icon={ClipboardCopy}
                            tooltipText="Copy emails"
                            variant="ghost"
                            className="h-7 w-7"
                            onClick={() => {
                                const emails = (members ?? [])
                                    .flatMap((member) => people[member.ref]?.resolvedEmail || [])
                                    .join(', ');
                                copyToClipboard(emails, 'Emails copied to clipboard');
                            }}
                            disabled={!(members ?? []).every((member) => member.ref in people)}
                        />
                        <TooltipButton
                            icon={Link}
                            tooltipText="Copy link"
                            variant="ghost"
                            className="h-7 w-7"
                            onClick={() => copyToClipboard(getDriveShareUrl(path), 'Link copied to clipboard')}
                        />
                        <TooltipButton
                            icon={Mail}
                            tooltipText={hasChanges ? 'Save changes first' : 'Email collaborators'}
                            variant="ghost"
                            className="h-7 w-7"
                            disabled={hasChanges}
                            onClick={onEmailClick}
                        />
                    </div>
                </div>

                {directList.map((access) => (
                    <div key={access.id} className="flex items-center justify-between">
                        <UserItem
                            id={`${formId}-${access.id}`}
                            reference={access.id}
                            popover={referenceKind(access.id) === 'team'}
                        />
                        {access.owner ? (
                            <span className="text-xs text-muted-foreground w-28 text-right">Owner</span>
                        ) : (
                            <Select
                                value={access.read ? (access.write ? 'editor' : 'viewer') : 'remove'}
                                onValueChange={(value) => handlePermissionChange(access.id, value)}
                            >
                                <SelectTrigger aria-labelledby={`${formId}-${access.id}`} className="h-7 w-28">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="editor">Editor</SelectItem>
                                    <SelectItem value="viewer">Viewer</SelectItem>
                                    <SelectSeparator />
                                    <SelectItem value="remove" variant="destructive">
                                        Remove
                                    </SelectItem>
                                </SelectContent>
                            </Select>
                        )}
                    </div>
                ))}

                {inheritedList.map((access) => (
                    <div key={access.id} className="flex items-center justify-between">
                        <UserItem
                            reference={access.id}
                            label={<>(inherited from /{access.sourceFolderName})</>}
                            popover={referenceKind(access.id) === 'team'}
                        />
                        <span className="text-xs text-muted-foreground w-28 text-right">
                            {access.write ? 'Editor' : 'Viewer'}
                        </span>
                    </div>
                ))}
            </div>

            <Separator />

            <div>
                <h4 className="text-sm font-medium mb-2">General access</h4>
                <GeneralAccess
                    visibility={visibility}
                    choice={
                        <Select
                            // A signed-in link that lets people edit is the same choice; the picker on the right says.
                            value={visibility === 'public-write' ? 'public-read' : visibility}
                            onValueChange={handleGeneralAccessChange}
                        >
                            <SelectTrigger
                                ref={generalAccessTrigger}
                                aria-label="General access"
                                className="-ml-2 h-7 border-transparent px-2 font-medium shadow-none hover:bg-accent"
                            >
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {choices.map(({ value, label }) => (
                                    <SelectItem key={value} value={value}>
                                        {label}
                                    </SelectItem>
                                ))}
                                {visibility !== 'private' && !end && (
                                    <>
                                        <SelectSeparator />
                                        <SelectItem value="end-date">
                                            <Timer />
                                            Add end date
                                        </SelectItem>
                                    </>
                                )}
                            </SelectContent>
                        </Select>
                    }
                    description={visibility === 'link' ? linkNote : undefined}
                    note={
                        visibility !== 'private' && end ? (
                            <EndDateEdit end={end} now={now} onChange={handleEndChange} onRemove={handleEndRemove} />
                        ) : (
                            // An access read as Restricted once its date passed says so until another is picked.
                            !visibilityOverride &&
                            path.endedVisibility &&
                            path.visibilityExpiresAt && (
                                <AccessEnds end={path.visibilityExpiresAt} ended={path.endedVisibility} />
                            )
                        )
                    }
                >
                    {(visibility === 'public-read' || visibility === 'public-write') && (
                        <OptionSelect
                            aria-label="Link permission"
                            value={visibility}
                            onChange={handleVisibilityChange}
                            options={LINK_PERMISSIONS}
                            className="h-7 w-28"
                        />
                    )}
                </GeneralAccess>

                {isEffectiveOwner && (
                    <label className="mt-2 flex items-center cursor-pointer">
                        <div className="w-8 h-8 flex items-center justify-center shrink-0">
                            <Checkbox checked={!sharingRestricted} onCheckedChange={handleSharingRestrictedChange} />
                        </div>
                        <div className="ml-3">
                            <p className="text-sm">Editors can share</p>
                            <p className="text-xs text-muted-foreground">
                                When off, only the owner can add or remove people
                            </p>
                        </div>
                    </label>
                )}
            </div>
        </FormDialogForm>
    );
}

type EndDateEditProps = { end: Date; now: Date; onChange: (end: Date) => void; onRemove: () => void };

// The day the access ends, with a pencil that opens a calendar from tomorrow on and a bin that removes the date. A
// picked day is the last one, so the access ends at the midnight after it.
function EndDateEdit({ end, now, onChange, onRemove }: EndDateEditProps) {
    const [open, setOpen] = useState(false);
    const lastDay = addDays(end, -1);
    return (
        <AccessEnds end={end}>
            {/* Modal, so the keyboard stays in the calendar and not in the dialog under it. */}
            <Popover open={open} onOpenChange={setOpen} modal>
                <PopoverTrigger asChild>
                    <TooltipButton icon={Pencil} tooltipText="Change end date" className="h-7 w-7" />
                </PopoverTrigger>
                <PopoverContent
                    aria-label="End date"
                    className="w-auto p-3"
                    align="start"
                    // The picked day takes the focus, which Radix gives to the first button, the previous month. The
                    // calendar's own autoFocus is too early: the dialog's focus trap takes it back.
                    onOpenAutoFocus={(event) => {
                        event.preventDefault();
                        if (!(event.currentTarget instanceof HTMLElement)) return;
                        event.currentTarget.querySelector<HTMLElement>('[aria-selected="true"] button')?.focus();
                    }}
                >
                    <DateCalendar
                        mode="single"
                        required
                        selected={lastDay}
                        defaultMonth={lastDay}
                        today={now}
                        disabled={{ before: addDays(now, 1) }}
                        onSelect={(day) => onChange(addDays(day, 1))}
                    />
                    <div className="mt-2 flex items-center justify-between">
                        <Button variant="outline" size="sm" onClick={onRemove}>
                            Remove end date
                        </Button>
                        <Button size="sm" onClick={() => setOpen(false)}>
                            Done
                        </Button>
                    </div>
                </PopoverContent>
            </Popover>
            <TooltipButton icon={Trash2} tooltipText="Remove end date" className="h-7 w-7" onClick={onRemove} />
        </AccessEnds>
    );
}
