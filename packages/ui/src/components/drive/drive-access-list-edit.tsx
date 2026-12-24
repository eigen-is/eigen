// The editable half of the Share dialog: add people or a team, change or remove each one's access, set the link's
// general access and the day it ends and, for the owner, whether editors may share. It mounts with the dialog, so each
// opening starts from the item as it is, and Save sends only what changed, so an old dialog can't undo what another
// sharer added since. A person the server refuses shows under the people field. What a folder above gives, a person or
// everyone, shows with the folder's name and is changed on that folder.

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
import { cn } from '@workspace/ui/lib/utils';
import { ClipboardCopy, Link, Mail, Pencil, Users } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useMemo, useState } from 'react';
import { ContactAddRow } from '../contacts/contact-add-row';
import { useContactInput } from '../contacts/use-contact-input';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { UserItem } from '../user/user-item';
import {
    AccessExpiry,
    AccessLabel,
    FOLDERS_FAILED_NOTE,
    GENERAL_ACCESS,
    GeneralAccess,
    GeneralAccessRole,
    lastDayBefore,
    OpenAccessRow,
} from './drive-access-list';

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
    const [directListOverride, setDirectListOverride] = useState<DirectAccessItem[] | undefined>();

    const { baseDirectList, directList, inheritedList, folderAccess, foldersFailed } = useDriveAccess(
        path,
        directListOverride,
    );

    // Undefined until picked here, so a save that only changes people never sends back a general access or a sharing
    // rule another sharer has changed since.
    const [visibilityOverride, setVisibilityOverride] = useState<DriveVisibility | undefined>();
    const visibility = visibilityOverride ?? path.visibility;
    const [sharingRestrictedOverride, setSharingRestrictedOverride] = useState<boolean | undefined>();
    const sharingRestricted = sharingRestrictedOverride ?? path.sharingRestricted;
    // The same for the moment the access ends; null removes it.
    const [endOverride, setEndOverride] = useState<Date | null>();
    const end = endOverride === undefined ? path.visibilityExpiresAt : endOverride;
    const hasChanges =
        directListOverride !== undefined || visibilityOverride !== undefined || sharingRestrictedOverride !== undefined;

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
    // An item that has a link keeps the choice, so it can be closed.
    const offersLink = path.visibility === 'link' || (publicConfig?.publicLinks === true && canHaveLink(path.type));
    const [widest, ...otherFolderAccess] = folderAccess ?? [];
    const inherited = visibility === 'private' ? widest : undefined;
    // With no access of its own the item still has the folder's, so that choice says so and not Restricted.
    const privateChoice = widest && {
        label: `Same as /${widest.sourceFolderName}`,
        shortLabel: GENERAL_ACCESS[widest.visibility].label,
    };
    const choices = GENERAL_ACCESS_CHOICES.filter(({ value }) => value !== 'link' || offersLink).map((choice) =>
        choice.value === 'private' ? { ...choice, ...privateChoice } : choice,
    );
    // The server keeps no date on Restricted, so one there is an access that expired.
    const shownEnd = inherited ? inherited.visibilityExpiresAt : !visibilityOverride && path.visibilityExpiresAt;
    const linkNote = publicConfig?.publicLinks === false ? PUBLIC_LINKS_OFF_NOTE : PUBLIC_LINK_NOTE;
    const needsFolders = visibility === 'private' && !folderAccess;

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
    // The suggestions also leave out a person set to Remove, and you. Someone only a folder gives access is suggested, as
    // a share of their own outlasts the folder's.
    const notSuggested = [...listed, ...directList.map((item) => item.id), myEmail];

    // One row per person: what a folder gives someone the item names too is a note on their own row.
    const inheritedOnly = inheritedList.filter(({ id }) => !directList.some((item) => item.id === id));
    const alsoFromFolder = (id: Reference) => {
        const fromFolder = inheritedList.find((item) => item.id === id);
        return (
            fromFolder && (
                <>
                    (also <AccessLabel access={fromFolder} /> from /{fromFolder.sourceFolderName})
                </>
            )
        );
    };

    const contactInput = useContactInput({
        listed,
        onAdd: (person) => {
            const id = rowId(person);
            if (!id) return FIELD_MESSAGES.invalidEmail;
            const setToRemove = directList.some((item) => item.id === id && !item.read);
            if (id === myRef && !setToRemove) return 'You already have access';
            setDirectListOverride(withPerson(id));
        },
    });

    // The person an access request names waits in the list, so Save shares with them, or the server says why not.
    const addRequester = useEffectEvent((ref: Reference) => {
        if (directList.some((item) => item.id === ref && item.read)) return;
        setDirectListOverride(withPerson(ref));
    });
    useEffect(() => {
        if (requester) addRequester(requester);
    }, [requester]);

    const handleAddTeam = (teamId: string) => {
        const id = teamOwnerId(teamId);
        if (directList.some((item) => item.id === id)) return;
        setDirectListOverride((prev) => [...(prev ?? baseDirectList), { id, read: true, write: true, owner: false }]);
    };

    const handlePermissionChange = (id: string, permission: string) => {
        setDirectListOverride((prev) =>
            (prev ?? baseDirectList).map((item) =>
                item.id === id ? { ...item, read: permission !== 'remove', write: permission === 'editor' } : item,
            ),
        );
    };

    // A date travels with the access the person sees, even if another sharer changes it before Save.
    const handleEndChange = (newEnd: Date | null) => {
        setVisibilityOverride(visibility);
        setEndOverride(newEnd);
    };

    // Another access starts without a date.
    const handleGeneralAccessChange = (value: DriveVisibility) => {
        setVisibilityOverride(value);
        setEndOverride(null);
    };

    const handleSharingRestrictedChange = (checked: boolean | 'indeterminate') => {
        setSharingRestrictedOverride(!checked);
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
                // The server takes a date only with its access, so a changed date sends the access shown too.
                ...(visibilityOverride !== undefined && { visibility, visibilityExpiresAt: end }),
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
                    <div key={access.id} className="flex items-center justify-between gap-3">
                        <UserItem
                            id={`${formId}-${access.id}`}
                            reference={access.id}
                            label={alsoFromFolder(access.id)}
                            popover={referenceKind(access.id) === 'team'}
                        />
                        {access.owner ? (
                            <span className="text-xs text-muted-foreground w-28 shrink-0 text-right">Owner</span>
                        ) : (
                            <Select
                                value={access.read ? (access.write ? 'editor' : 'viewer') : 'remove'}
                                onValueChange={(value) => handlePermissionChange(access.id, value)}
                            >
                                <SelectTrigger aria-labelledby={`${formId}-${access.id}`} className="h-7 w-28 shrink-0">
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

                {inheritedOnly.map((access) => (
                    <div key={access.id} className="flex items-center justify-between gap-3">
                        <UserItem
                            reference={access.id}
                            label={<>(inherited from /{access.sourceFolderName})</>}
                            popover={referenceKind(access.id) === 'team'}
                        />
                        <span className="text-xs text-muted-foreground w-28 shrink-0 text-right">
                            <AccessLabel access={access} />
                        </span>
                    </div>
                ))}
            </div>

            <Separator />

            <div className="space-y-2">
                <h4 className="text-sm font-medium">General access</h4>
                {needsFolders && !foldersFailed ? (
                    // As tall as the row it holds the place of.
                    <div className="h-11" />
                ) : (
                    <GeneralAccess
                        visibility={inherited?.visibility ?? visibility}
                        choice={
                            <OptionSelect
                                aria-label="General access"
                                aria-describedby={`${formId}-general-access`}
                                // A signed-in link that lets people edit is the same choice; the picker on the right says.
                                value={visibility === 'public-write' ? 'public-read' : visibility}
                                onChange={handleGeneralAccessChange}
                                options={choices}
                                className="-ml-2 max-w-[calc(100%+0.5rem)] border-transparent px-2 font-medium shadow-none hover:bg-accent data-[size=default]:h-7"
                            />
                        }
                        description={visibility === 'link' ? linkNote : needsFolders ? FOLDERS_FAILED_NOTE : undefined}
                        descriptionId={`${formId}-general-access`}
                        inheritedFrom={inherited?.sourceFolderName}
                        note={
                            visibility !== 'private' ? (
                                <ExpiryPicker end={end} onChange={handleEndChange} />
                            ) : (
                                shownEnd && <AccessExpiry end={shownEnd} expired={!inherited} />
                            )
                        }
                    >
                        {inherited && (
                            // As tall as the picker, so the role stands beside its text.
                            <div className="flex h-7 items-center">
                                <GeneralAccessRole visibility={inherited.visibility} />
                            </div>
                        )}
                        {(visibility === 'public-read' || visibility === 'public-write') && (
                            <OptionSelect
                                aria-label="Link permission"
                                value={visibility}
                                onChange={setVisibilityOverride}
                                options={LINK_PERMISSIONS}
                                className="h-7 w-28"
                            />
                        )}
                    </GeneralAccess>
                )}
                {(inherited ? otherFolderAccess : folderAccess)?.map((access) => (
                    <OpenAccessRow key={access.visibility} access={access} />
                ))}

                {isEffectiveOwner && (
                    <label className="flex items-center cursor-pointer">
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

type ExpiryPickerProps = { end: Date | null; onChange: (end: Date | null) => void };

// The day the access expires, as words on the access's short line that open a calendar from tomorrow on. A picked day
// is the last one, so the access ends at the midnight after it.
function ExpiryPicker({ end, onChange }: ExpiryPickerProps) {
    const [open, setOpen] = useState(false);
    const now = useNow();
    const lastDay = end ? lastDayBefore(end) : undefined;
    return (
        // Modal, so the keyboard stays in the calendar and not in the dialog under it.
        <Popover open={open} onOpenChange={setOpen} modal>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                    {end ? <AccessExpiry end={end} /> : 'Add expiry'}
                    <Pencil className={cn('size-3', end && 'text-foreground')} />
                </button>
            </PopoverTrigger>
            <PopoverContent
                aria-label="Expiry"
                className="w-auto p-3"
                align="start"
                // Radix would focus the previous-month arrow, and the calendar's own autoFocus loses to the dialog's
                // focus trap, so the picked day, else the first that can be picked, is focused here.
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    if (!(event.currentTarget instanceof HTMLElement)) return;
                    const days = event.currentTarget;
                    (
                        days.querySelector<HTMLElement>('[aria-selected="true"] button:not(:disabled)') ??
                        days.querySelector<HTMLElement>('[data-day] button:not(:disabled)')
                    )?.focus();
                }}
            >
                <DateCalendar
                    mode="single"
                    required
                    selected={lastDay}
                    defaultMonth={lastDay ?? now}
                    today={now}
                    disabled={{ before: addDays(now, 1) }}
                    onSelect={(day) => onChange(addDays(day, 1))}
                />
                <div className="mt-2 flex items-center justify-between">
                    {end && (
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                                onChange(null);
                                setOpen(false);
                            }}
                        >
                            Remove expiry
                        </Button>
                    )}
                    <Button size="sm" className="ml-auto" onClick={() => setOpen(false)}>
                        Done
                    </Button>
                </div>
            </PopoverContent>
        </Popover>
    );
}
