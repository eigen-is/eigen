// The drives a Drive browser can open: the viewer's own drive, then the drives of their teams. The desktop draws
// them as a column of buttons and a phone as a select above the folders, both from one list, and both ask their host
// for a drive by owner and mount id. useMountLabel names a drive from the same list, such as for a breadcrumb.

import { useAuth } from '@workspace/lib/auth';
import { useMyTeams } from '@workspace/lib/home';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import type { Reference } from '@workspace/lib/types/owner';
import { teamOwnerId } from '@workspace/lib/types/owner';
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectTrigger,
    SelectValue,
} from '@workspace/ui/components/select';
import { UserAvatar } from '@workspace/ui/components/user';
import { cn } from '@workspace/ui/lib/utils';
import { Home } from 'lucide-react';

type DriveMountListProps = {
    activeMountId: string;
    activeOwnerId: string;
    onMountSelect: (ownerId: string, mountId: string) => void;
    ownMountsOnly?: boolean;
};

// A drive of a team names the team, whose picture it shows.
type MountEntry = { ownerId: string; mountId: string; name: string; team?: Reference };

const DRIVE_NAME = 'Drive';

export function useMountLabel(ownerId: string, mountId: string): string {
    const teamMounts = useTeamMounts();
    if (mountId === DEFAULT_MOUNT_ID) return DRIVE_NAME;
    return labelOf(teamMounts, ownerId, mountId);
}

export function DriveMountList({ activeMountId, activeOwnerId, onMountSelect, ownMountsOnly }: DriveMountListProps) {
    const { myDrive, teamMounts } = useMountEntries(ownMountsOnly);

    const activeClass = 'bg-muted text-primary font-medium';
    const baseClass = 'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm w-full text-left hover:bg-muted';
    const isActive = (entry: MountEntry) => isMount(entry, activeOwnerId, activeMountId);

    return (
        <div className="flex flex-col gap-1">
            <div className="px-2 py-1 text-xs font-medium text-muted-foreground">My Drive</div>
            <button
                type="button"
                className={cn(baseClass, isActive(myDrive) && activeClass)}
                onClick={() => onMountSelect(myDrive.ownerId, myDrive.mountId)}
            >
                <MountName entry={myDrive} />
            </button>

            {teamMounts.length > 0 && (
                <>
                    <div className="px-2 py-1 pt-3 text-xs font-medium text-muted-foreground">Teams</div>
                    {teamMounts.map((entry) => (
                        <button
                            key={mountKey(entry.ownerId, entry.mountId)}
                            type="button"
                            className={cn(baseClass, isActive(entry) && activeClass)}
                            onClick={() => onMountSelect(entry.ownerId, entry.mountId)}
                        >
                            <MountName entry={entry} />
                        </button>
                    ))}
                </>
            )}
        </div>
    );
}

export function DriveMountSelect({ activeMountId, activeOwnerId, onMountSelect, ownMountsOnly }: DriveMountListProps) {
    const { myDrive, teamMounts } = useMountEntries(ownMountsOnly);
    const entries = [myDrive, ...teamMounts];
    const pick = (key: string) => {
        const entry = entries.find((e) => mountKey(e.ownerId, e.mountId) === key);
        if (entry) onMountSelect(entry.ownerId, entry.mountId);
    };
    const item = (entry: MountEntry) => (
        <SelectItem
            key={mountKey(entry.ownerId, entry.mountId)}
            value={mountKey(entry.ownerId, entry.mountId)}
            className="pointer-coarse:min-h-11"
        >
            <MountName entry={entry} />
        </SelectItem>
    );

    return (
        <Select value={mountKey(activeOwnerId, activeMountId)} onValueChange={pick}>
            <SelectTrigger aria-label="Drive" className="w-full data-[size=default]:h-11">
                <SelectValue>
                    <MountName entry={entries.find((e) => isMount(e, activeOwnerId, activeMountId)) ?? myDrive} />
                </SelectValue>
            </SelectTrigger>
            <SelectContent>
                <SelectGroup>
                    <SelectLabel>My Drive</SelectLabel>
                    {item(myDrive)}
                </SelectGroup>
                {teamMounts.length > 0 && (
                    <SelectGroup>
                        <SelectLabel>Teams</SelectLabel>
                        {teamMounts.map(item)}
                    </SelectGroup>
                )}
            </SelectContent>
        </Select>
    );
}

function MountName({ entry }: { entry: MountEntry }) {
    return (
        <>
            {entry.team ? (
                <UserAvatar reference={entry.team} className="h-4 w-4 shrink-0" aria-hidden />
            ) : (
                <Home className="h-4 w-4 shrink-0" />
            )}
            <span className="truncate">{entry.name}</span>
        </>
    );
}

function useMountEntries(ownMountsOnly: boolean | undefined) {
    const { user } = useAuth();
    const teamMounts = useTeamMounts();
    const myDrive: MountEntry = { ownerId: user?.id ?? '', mountId: DEFAULT_MOUNT_ID, name: DRIVE_NAME };
    return { myDrive, teamMounts: ownMountsOnly ? [] : teamMounts };
}

// A drive's label needs only the teams, so it reads them without the signed-in user.
function useTeamMounts(): MountEntry[] {
    const { data: myTeams = [] } = useMyTeams();
    return myTeams.flatMap(({ id, mounts }) => {
        const team = teamOwnerId(id);
        return mounts.map((mount) => ({ ownerId: team, mountId: mount.id, name: mount.name, team }));
    });
}

// A drive missing from the list, such as one the teams haven't loaded yet, still gets a name.
function labelOf(entries: readonly MountEntry[], ownerId: string, mountId: string): string {
    return entries.find((entry) => isMount(entry, ownerId, mountId))?.name ?? DRIVE_NAME;
}

function isMount(entry: MountEntry, ownerId: string, mountId: string): boolean {
    return entry.ownerId === ownerId && entry.mountId === mountId;
}

function mountKey(ownerId: string, mountId: string) {
    return `${ownerId}/${mountId}`;
}
