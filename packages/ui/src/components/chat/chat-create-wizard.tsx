// The New chat dialog: step 1 picks people or a team, step 2 names the chat and picks where it lives. Before it
// creates anything it looks for an existing chat with exactly those members and offers to open that one instead.
// Person-first surfaces open it, such as the chat sidebar's New chat button or a contact's Start chat. Each step is a
// form on FormShell's keys, and a close with people picked or typed asks first. useCreateChatRoom creates the
// chat already shared with the picked people.

import { openDocument } from '@workspace/lib/api';
import { AppError } from '@workspace/lib/api-error';
import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { useChatSections, useCreateChatRoom, useFindChatByMembers } from '@workspace/lib/chat';
import { useResolvedDriveLocation } from '@workspace/lib/drive';
import { useMyTeams } from '@workspace/lib/home';
import type { AuthUser } from '@workspace/lib/types/auth';
import { CHATS_FOLDER_NAME } from '@workspace/lib/types/chat';
import type { DrivePath } from '@workspace/lib/types/drive';
import { EIGEN_DOC_TYPE_INFO, stripEigenExtension } from '@workspace/lib/types/drive';
import type { DriveLocationValue } from '@workspace/lib/types/drive-view';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import type { Reference } from '@workspace/lib/types/owner';
import { emailReference, teamOwnerId } from '@workspace/lib/types/owner';
import { useDebouncedValue } from '@workspace/lib/use-debounced-value';
import { FIELD_MESSAGES, fitName } from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@workspace/ui/components/dialog';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { Field, FieldLabel } from '@workspace/ui/components/field';
import { Label } from '@workspace/ui/components/label';
import { useDialogPending } from '@workspace/ui/hooks/use-dialog-pending';
import { useDiscardChanges } from '@workspace/ui/hooks/use-discard-changes';
import { cn, HOVER_REVEAL_CLASS } from '@workspace/ui/lib/utils';
import { ChevronDown, MessageSquare, User, Users, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ContactAddRow } from '../contacts/contact-add-row';
import { useContactInput } from '../contacts/use-contact-input';
import { DriveLocationField } from '../drive/drive-location-field';
import { FooterTool } from '../form-dialog';
import { FormShell } from '../form-shell';
import { InfoBlock, STRETCHED_TRIGGER_CLASS } from '../info-block';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { RequiredTextField } from '../required-text-field';
import { UserItem } from '../user/user-item';

const MATCH_DEBOUNCE_MS = 300;

type PickedPerson = { email: string; displayName: string; ref?: Reference };

type InitialPerson = { email: string; name: string };

type ChatCreateWizardProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    initialPeople?: readonly InitialPerson[];
    // Opens the room through the app's typed router. Without it, openDocument loads the room's page.
    onNavigate?: (path: DrivePath) => void;
};

export function ChatCreateWizard({ open, onOpenChange, initialPeople = [], onNavigate }: ChatCreateWizardProps) {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const { pending, run } = useDialogPending({ open });
    const [changed, setChanged] = useState(false);
    const discard = useDiscardChanges({ open, changed, pending, onDiscard: () => onOpenChange(false) });

    // Radix keeps a closed dialog's content mounted while it fades out, so the form's key counts the openings, and the
    // times an open dialog got other people.
    const people = initialPeople.map((person) => person.email).join(',');
    const [shown, setShown] = useState({ open, people, form: 0 });
    if (shown.open !== open || (open && shown.people !== people)) {
        setShown({ open, people, form: open ? shown.form + 1 : shown.form });
    }

    if (!user || isGuest) return null;

    return (
        <>
            <Dialog open={open} onOpenChange={discard.onOpenChange}>
                <DialogContent className="flex flex-col h-[620px] max-h-[85vh]" onFocus={discard.onFocus}>
                    <DialogHeader>
                        <DialogTitle>New chat</DialogTitle>
                        <DialogDescription className="sr-only">
                            Choose who to chat with, then name the chat.
                        </DialogDescription>
                    </DialogHeader>
                    <ChatCreateForm
                        key={shown.form}
                        user={user}
                        initialPeople={initialPeople}
                        pending={pending}
                        run={run}
                        onChangedChange={setChanged}
                        onClose={() => onOpenChange(false)}
                        onNavigate={onNavigate}
                    />
                </DialogContent>
            </Dialog>
            {discard.dialog}
        </>
    );
}

type ChatCreateFormProps = {
    user: AuthUser;
    initialPeople: readonly InitialPerson[];
    pending: boolean;
    run: ReturnType<typeof useDialogPending>['run'];
    onChangedChange: (changed: boolean) => void;
    onClose: () => void;
    onNavigate?: (path: DrivePath) => void;
};

function ChatCreateForm({
    user,
    initialPeople,
    pending,
    run,
    onChangedChange,
    onClose,
    onNavigate,
}: ChatCreateFormProps) {
    const myEmail = user.email.toLowerCase();

    const { data: myTeams } = useMyTeams();

    const [step, setStep] = useState<1 | 2>(1);
    // A chat is always with other people, so the prefill drops the user. Two contacts can share one address.
    const [seeded] = useState<PickedPerson[]>(() =>
        initialPeople
            .map((person) => ({ email: person.email.toLowerCase(), displayName: person.name.trim() || person.email }))
            .filter(
                ({ email }, index, people) =>
                    email !== myEmail && people.findIndex((other) => other.email === email) === index,
            ),
    );
    const [picked, setPicked] = useState(seeded);
    const [typedName, setTypedName] = useState<string>();
    const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
    // None until the user opens it: the create then names no folder, and the route resolves the `chats` folder.
    const [location, setLocation] = useState<DriveLocationValue>();
    const [locationExpanded, setLocationExpanded] = useState(false);
    const [createError, setCreateError] = useState<string>();
    const myDrive = { ownerId: user.id, mountId: DEFAULT_MOUNT_ID, folderId: '' };
    const destination = useResolvedDriveLocation(location ?? myDrive);
    const peopleRef = useRef<HTMLDivElement>(null);
    const nameRef = useRef<HTMLInputElement>(null);

    const selectedTeam = myTeams?.find((t) => t.id === selectedTeamId);
    const teamMode = !!selectedTeam;
    // Until the user types a name, it follows the picked people. A team chat needs a typed topic.
    const name = typedName ?? (teamMode ? '' : defaultChatName(picked, user.name));
    // A team's mounts arrive without the disabled ones, so the first is the team drive. A team home has no
    // 'default' mount.
    const teamMount = selectedTeam?.mounts[0];
    // Only the team-mode panel needs the chat sections, so person mode skips the fetch.
    const { teams: teamSections, isLoading: teamChatsLoading } = useChatSections(teamMode);
    const teamChats = teamSections.find((t) => t.id === selectedTeamId)?.chats ?? [];

    const createRoom = useCreateChatRoom(
        selectedTeam ? teamOwnerId(selectedTeam.id) : user.id,
        selectedTeam ? (teamMount?.id ?? '') : destination.mountId,
    );

    const pickedEmails = picked.map((person) => person.email);
    const pickedMembers = picked.map((person) => person.ref ?? person.email);
    const pickedKey = pickedMembers.join(',');
    const debouncedKey = useDebouncedValue(pickedKey, MATCH_DEBOUNCE_MS);
    const { data: fetchedMatches = [], isPending: matchesPending } = useFindChatByMembers(
        user.id,
        teamMode || !debouncedKey ? [] : debouncedKey.split(','),
    );
    // Until the debounce catches up, the fetched chats are those of the people picked before.
    const settled = debouncedKey === pickedKey;
    const matches = settled ? fetchedMatches : [];
    // Step 1 waits for the lookup to settle, so a quick Enter can't skip past an existing chat. With nobody picked the
    // query is disabled, which isPending counts as pending. A failed lookup settles too, and the wizard falls through
    // to create.
    const lookupPending = teamMode ? teamChatsLoading : picked.length > 0 && (!settled || matchesPending);
    const existing: ExistingChat[] = teamMode
        ? teamChats.map((path) => ({ path }))
        : matches.map(({ path, canWrite }) => ({
              path,
              // Every match has exactly the picked people and the user as its members.
              details: `${picked.length + 1} members${canWrite ? '' : ' · view only'}`,
          }));
    const hasMatches = existing.length > 0;
    // A location the user opened has no folder until its drive's root has loaded.
    const locationLoading = !teamMode && !!location && !destination.folderId;

    // Someone with no name anywhere is named by the local part of their address.
    const contactInput = useContactInput({
        listed: pickedEmails,
        onAdd: ({ email, displayName, ref }) => {
            if (email === myEmail) return 'You are already in the chat';
            // A card's address is free text, so a picked one may be no address at all.
            if (!ref && !emailReference(email)) return FIELD_MESSAGES.invalidEmail;
            setPicked((prev) => [...prev, { email, displayName: displayName || email.split('@')[0], ref }]);
        },
    });
    // A team without a drive stays on step 1, which says so.
    const step1CanProceed =
        (teamMode ? !!teamMount?.rootPathId : picked.length > 0 || contactInput.hasText) && !lookupPending;

    const changed =
        pickedEmails.join(',') !== seeded.map((person) => person.email).join(',') ||
        contactInput.hasText ||
        typedName !== undefined ||
        teamMode;
    useEffect(() => {
        onChangedChange(changed);
        return () => onChangedChange(false);
    }, [changed, onChangedChange]);

    // Step 2 opens on the name, selected, so typing replaces the one made from the people.
    useEffect(() => {
        if (step === 2) nameRef.current?.select();
    }, [step]);

    const goToRoom = (path: DrivePath) => {
        onClose();
        if (onNavigate) onNavigate(path);
        else openDocument(path);
    };

    // Step 1's main button opens the first existing match, and without one, or from Create new chat, moves on to step
    // 2. A person still typed in the field is added first, and the next press goes on once their chats are looked up.
    const advance = (openMatch: boolean) => {
        if (!teamMode) {
            const typed = contactInput.commitTyped();
            if ('refused' in typed) return false;
            if (typed.added) return;
        }
        if (openMatch && hasMatches) {
            goToRoom(existing[0].path);
            return;
        }
        if (!step1CanProceed) return;
        setStep(2);
    };

    // The name was taken in the folder the chat leaves, so the reason goes.
    const moveTo = (next: DriveLocationValue) => {
        setLocation(next);
        setCreateError(undefined);
    };

    // An empty name would create a file called just '.eigenchat', so the name field says so instead.
    const createChat = async () => {
        if (locationLoading) return;
        const fileName = name.trim();
        if (!fileName) return false;
        try {
            goToRoom(
                await createRoom.mutateAsync({
                    parentId: !teamMode && location ? destination.folderId : undefined,
                    fileName,
                    // The whole team is in a team chat.
                    members: teamMode ? [] : pickedMembers,
                    // The server renames a suggested name that collides. A name the user typed gets a 409 instead.
                    dedupeName: typedName === undefined,
                }),
            );
        } catch (e) {
            // The hook toasted every other failure. A 409 means the typed name is taken, which the name field says.
            if (!(e instanceof AppError) || e.status !== 409) throw e;
            setCreateError(`A chat named "${fileName}" already exists here. Rename it, or open the existing one.`);
            return false;
        }
    };

    return (
        <FormShell
            // Each step is a form of its own, so it opens on its first field, Back included. A picked team leaves step 1
            // no field, and the first button there would remove the team.
            key={step}
            autoFocus={step === 2 || !teamMode}
            className="flex flex-1 flex-col min-h-0"
            onSubmit={() => run(step === 1 ? () => advance(true) : createChat)}
        >
            {step === 1 ? (
                <div className="-mx-6 flex flex-1 flex-col min-h-0">
                    {teamMode ? (
                        <div className="shrink-0 px-6 pb-2">
                            <InfoBlock className="w-full text-sm">
                                <div className="flex min-w-0 items-center gap-2">
                                    <Users className="h-4 w-4 shrink-0 text-muted-foreground" />
                                    <span className="truncate">
                                        Everyone in <span className="font-medium">{selectedTeam.name}</span> is a member
                                    </span>
                                </div>
                                <TooltipButton
                                    icon={X}
                                    tooltipText={`Remove ${selectedTeam.name}`}
                                    variant="ghost"
                                    className="h-7 w-7 shrink-0"
                                    onClick={() => setSelectedTeamId(null)}
                                />
                            </InfoBlock>
                            {!teamMount?.rootPathId && (
                                <p className="mt-1.5 text-sm text-muted-foreground">This team has no drive yet.</p>
                            )}
                        </div>
                    ) : (
                        <>
                            <div ref={peopleRef} className="shrink-0 px-6 pb-2">
                                <Label htmlFor="chat-wizard-people" className="sr-only">
                                    People
                                </Label>
                                <ContactAddRow
                                    id="chat-wizard-people"
                                    value={contactInput.value}
                                    onChange={contactInput.handleChange}
                                    onSubmit={contactInput.submit}
                                    onPick={contactInput.pick}
                                    error={contactInput.error}
                                    emptySubmitsForm
                                    // The suggestions leave out the people already picked and the user, as the share dialog's do.
                                    excludeIds={[...pickedEmails, myEmail]}
                                    placeholder="Add people by name or email…"
                                />
                            </div>
                            {picked.length > 0 && (
                                <div className="shrink-0 px-6 pb-2 max-h-32 space-y-0.5 overflow-y-auto">
                                    {picked.map((person) => (
                                        <div
                                            key={person.email}
                                            className="group flex items-center justify-between rounded-md pr-1 hover:bg-muted/50"
                                        >
                                            <UserItem
                                                reference={person.ref ?? emailReference(person.email)}
                                                name={person.displayName}
                                                email={person.email}
                                            />
                                            <div className={HOVER_REVEAL_CLASS}>
                                                <TooltipButton
                                                    icon={X}
                                                    tooltipText={`Remove ${person.email}`}
                                                    variant="ghost"
                                                    className="h-7 w-7"
                                                    onClick={() => {
                                                        setPicked((prev) =>
                                                            prev.filter((other) => other.email !== person.email),
                                                        );
                                                        peopleRef.current?.querySelector('input')?.focus();
                                                    }}
                                                />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    )}

                    {/* This spacer pushes the existing-chat panel down to just above the footer. */}
                    <div className="flex-1" />

                    {hasMatches && (
                        <MatchPanel
                            title={
                                teamMode
                                    ? `Chats in ${selectedTeam.name}`
                                    : existing.length === 1
                                      ? 'You already have a chat with these people'
                                      : 'Existing chats with these people'
                            }
                            chats={existing}
                            onOpen={goToRoom}
                        />
                    )}
                </div>
            ) : (
                <div className="-mx-6 flex flex-1 flex-col min-h-0">
                    <RequiredTextField
                        ref={nameRef}
                        id="chat-wizard-name"
                        label="Name"
                        className="shrink-0 px-6 pb-2"
                        value={name}
                        onChange={(value) => {
                            setTypedName(value);
                            setCreateError(undefined);
                        }}
                        message={FIELD_MESSAGES.nameMissing}
                        error={createError}
                    />

                    {teamMode ? (
                        <Field className="shrink-0 px-6 pb-2">
                            <FieldLabel>Location</FieldLabel>
                            <InfoBlock className="w-full justify-start gap-2 text-sm">
                                <Users className="h-4 w-4 shrink-0 text-muted-foreground" />
                                <span className="text-xs">
                                    {selectedTeam.name} team drive › {CHATS_FOLDER_NAME}
                                </span>
                            </InfoBlock>
                        </Field>
                    ) : location ? (
                        <DriveLocationField
                            value={location}
                            onChange={moveTo}
                            expanded={locationExpanded}
                            // The name keeps the focus, so Enter still creates once the folder is picked.
                            onExpandedChange={(expanded) => {
                                setLocationExpanded(expanded);
                                nameRef.current?.focus();
                            }}
                            ownMountsOnly
                        />
                    ) : (
                        <Field className="shrink-0 px-6 pb-2">
                            <FieldLabel>Location</FieldLabel>
                            <InfoBlock className="relative w-full gap-1.5 text-sm hover:bg-muted">
                                <span className="text-xs">My Drive › {CHATS_FOLDER_NAME}</span>
                                <button
                                    type="button"
                                    aria-label="Change location"
                                    aria-expanded={false}
                                    className={cn(
                                        STRETCHED_TRIGGER_CLASS,
                                        'ml-auto flex shrink-0 items-center gap-0.5',
                                    )}
                                    onClick={() => {
                                        moveTo(myDrive);
                                        setLocationExpanded(true);
                                        nameRef.current?.focus();
                                    }}
                                >
                                    <span className="mr-1 text-xs text-muted-foreground">Change</span>
                                    <ChevronDown className="h-4 w-4 text-muted-foreground" />
                                </button>
                            </InfoBlock>
                        </Field>
                    )}

                    <p className="shrink-0 px-6 pb-2 text-xs text-muted-foreground">
                        {teamMode
                            ? 'Each chat is saved as a file on the team drive.'
                            : 'Each chat is saved as a file in your Drive.'}
                    </p>
                </div>
            )}

            <DialogFooter
                start={
                    step === 1 ? (
                        myTeams &&
                        myTeams.length > 0 && (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <FooterTool icon={Users} label="Team chat" />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="start">
                                    {selectedTeam && (
                                        <DropdownMenuItem onClick={() => setSelectedTeamId(null)}>
                                            <User className="h-4 w-4" />
                                            Personal chat
                                        </DropdownMenuItem>
                                    )}
                                    {myTeams.map((team) => (
                                        <DropdownMenuItem
                                            key={team.id}
                                            onClick={() => setSelectedTeamId(team.id)}
                                            disabled={team.id === selectedTeamId}
                                        >
                                            <Users className="h-4 w-4" />
                                            {team.name}
                                        </DropdownMenuItem>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )
                    ) : (
                        <Button
                            variant="outline"
                            disabled={pending}
                            onClick={() => {
                                setCreateError(undefined);
                                setStep(1);
                            }}
                        >
                            Back
                        </Button>
                    )
                }
            >
                <Button variant="outline" disabled={pending} onClick={onClose}>
                    Cancel
                </Button>
                {step === 1 ? (
                    <>
                        {hasMatches && (
                            <Button variant="outline" disabled={!step1CanProceed} onClick={() => advance(false)}>
                                Create new chat
                            </Button>
                        )}
                        <Button type="submit" disabled={!step1CanProceed}>
                            {hasMatches ? 'Open' : 'Next'}
                        </Button>
                    </>
                ) : (
                    <Button type="submit" disabled={locationLoading} pending={pending}>
                        Create
                    </Button>
                )}
            </DialogFooter>
        </FormShell>
    );
}

// Both people see a 1:1 chat under the same file name, so it carries both names. A group lists only the picked people.
// Cut to what fits in a file name beside the extension.
function defaultChatName(picked: readonly PickedPerson[], myName: string): string {
    if (picked.length === 0) return '';
    const names = picked.map((person) => person.displayName);
    if (names.length === 1) names.push(myName);
    const name = `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
    return stripEigenExtension(fitName(name, EIGEN_DOC_TYPE_INFO.chat.extension));
}

type ExistingChat = { path: DrivePath; details?: string };

type MatchPanelProps = { title: string; chats: readonly ExistingChat[]; onOpen: (path: DrivePath) => void };

function MatchPanel({ title, chats, onOpen }: MatchPanelProps) {
    return (
        <div className="shrink-0 px-6 pb-2">
            <div className="rounded-md border">
                <div className="flex items-center gap-2 border-b px-3 py-2 text-sm text-muted-foreground">
                    <MessageSquare className="h-4 w-4 shrink-0" />
                    <span className="min-w-0">{title}</span>
                </div>
                <div className="max-h-40 space-y-0.5 overflow-y-auto p-1">
                    {chats.map(({ path, details }) => (
                        <div
                            key={path.id}
                            className="relative flex items-center justify-between gap-2 rounded-md px-2 py-1.5 eigen-list-item"
                        >
                            <div className="min-w-0">
                                <p className="truncate text-sm font-medium">{stripEigenExtension(path.name)}</p>
                                {details && <p className="text-xs text-muted-foreground">{details}</p>}
                            </div>
                            <Button
                                variant="outline"
                                size="sm"
                                // The row draws the focus ring, not the button.
                                className={cn(STRETCHED_TRIGGER_CLASS, 'focus-visible:ring-0')}
                                onClick={() => onOpen(path)}
                            >
                                Open
                            </Button>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
