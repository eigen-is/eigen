// The read-only view of who can open a Drive item: the people with access, each with their role, and each general
// access that opens it, its own or a folder's, with the day it expires. A long list collapses under a header that
// counts the roles. It shows where someone may look but not edit, such as an item's details pane. The Share dialog's
// form draws its general access with the same parts, so every place says the same thing.

import { formatDate } from '@workspace/lib/date';
import { useDriveAccess } from '@workspace/lib/drive';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { DriveAccessItem, DriveVisibility, OpenAccess } from '@workspace/lib/types/drive-access';
import { ACCESS_ROLE_LABELS, GENERAL_ACCESS_LABELS } from '@workspace/lib/types/drive-access';
import { referenceKind } from '@workspace/lib/types/owner';
import { AvatarIcon } from '@workspace/ui/components/avatar';
import { cn } from '@workspace/ui/lib/utils';
import type { LucideIcon } from 'lucide-react';
import { Globe, Lock, Unlock, UserRoundPlus } from 'lucide-react';
import type { ReactNode } from 'react';
import { TooltipButton } from '../layout/toolbar';
import { CollapsibleUserList } from '../user/collapsible-user-list';
import { UserItem } from '../user/user-item';

const SIGNED_IN = { description: 'They sign in to open it', icon: Unlock };

export const GENERAL_ACCESS: Record<DriveVisibility, { label: string; description: string; icon: LucideIcon }> = {
    private: { label: GENERAL_ACCESS_LABELS.private, description: 'Only people with access', icon: Lock },
    'public-read': { label: GENERAL_ACCESS_LABELS['public-read'], ...SIGNED_IN },
    'public-write': { label: GENERAL_ACCESS_LABELS['public-write'], ...SIGNED_IN },
    link: { label: GENERAL_ACCESS_LABELS.link, description: 'No sign-in needed', icon: Globe },
};

export const FOLDERS_FAILED_NOTE = 'Could not load what the folders above give';

export type DriveAccessListProps = {
    path: DrivePath;
    // False while the item's own answer is awaited: the folders above then show only if another view has loaded them.
    isAnswered?: boolean;
    className?: string;
    onShareClick?: (path: DrivePath) => void;
    scrollable?: boolean;
};

export function DriveAccessList({
    path,
    isAnswered = true,
    className,
    onShareClick,
    scrollable,
}: DriveAccessListProps) {
    const { allEntries, openAccess, foldersFailed } = useDriveAccess(path, undefined, isAnswered);

    const count = allEntries.length;
    const title = count === 1 ? '1 person with access' : `${count} people with access`;
    const summary = buildSummary(allEntries);

    return (
        <div className={cn('flex flex-col min-h-0', className)}>
            <div className={cn(scrollable && 'app-gutter-bleed min-h-0 overflow-y-auto')}>
                <CollapsibleUserList
                    title={title}
                    summaryLines={summary ? [summary] : undefined}
                    count={count}
                    actions={
                        onShareClick ? (
                            <TooltipButton
                                icon={UserRoundPlus}
                                tooltipText="Share"
                                variant="ghost"
                                className="h-7 w-7"
                                onClick={() => onShareClick(path)}
                            />
                        ) : undefined
                    }
                >
                    {allEntries.map((access) => (
                        <UserItem
                            key={access.id}
                            reference={access.id}
                            label={access.owner ? 'Owner' : <AccessLabel access={access} />}
                            popover={referenceKind(access.id) === 'team'}
                        />
                    ))}
                </CollapsibleUserList>
            </div>
            <div className="shrink-0 pt-4">
                <h4 className="text-sm font-medium mb-2">General access</h4>
                <div className="space-y-2">
                    {openAccess?.map((access) => (
                        <OpenAccessRow key={access.visibility} access={access} />
                    ))}
                    {openAccess?.length === 0 && <GeneralAccess visibility="private" />}
                    {!openAccess && foldersFailed && (
                        <GeneralAccess visibility="private" description={FOLDERS_FAILED_NOTE} />
                    )}
                    {/* As tall as the row it holds the place of. */}
                    {!openAccess && !foldersFailed && <div className="h-9" />}
                </div>
            </div>
        </div>
    );
}

type GeneralAccessProps = {
    visibility: DriveVisibility;
    // A control in place of the name, and words in place of the short line under it.
    choice?: ReactNode;
    description?: ReactNode;
    descriptionId?: string;
    inheritedFrom?: string;
    // Words at the end of the short line, such as the day it expires.
    note?: ReactNode;
    // What the general access lets someone do, on the right: as text, or the picker that changes it.
    children?: ReactNode;
};

export function GeneralAccess({
    visibility,
    choice,
    description,
    descriptionId,
    inheritedFrom,
    note,
    children,
}: GeneralAccessProps) {
    const { label, description: shortDescription, icon: Icon } = GENERAL_ACCESS[visibility];
    return (
        <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-start">
                <AvatarIcon className="w-8 h-8 shrink-0">
                    <Icon />
                </AvatarIcon>
                <div className="ml-3 min-w-0">
                    {choice ?? <p className="text-sm font-medium">{label}</p>}
                    <p id={descriptionId} className="text-xs text-muted-foreground">
                        {description ?? shortDescription}
                        {inheritedFrom && <> · (inherited from /{inheritedFrom})</>}
                        {note && <> · {note}</>}
                    </p>
                </div>
            </div>
            {children}
        </div>
    );
}

export function OpenAccessRow({ access }: { access: OpenAccess }) {
    const { visibility, visibilityExpiresAt, sourceFolderName } = access;
    return (
        <GeneralAccess
            visibility={visibility}
            inheritedFrom={sourceFolderName}
            note={visibilityExpiresAt && <AccessExpiry end={visibilityExpiresAt} />}
        >
            <GeneralAccessRole visibility={visibility} />
        </GeneralAccess>
    );
}

export function GeneralAccessRole({ visibility }: Pick<OpenAccess, 'visibility'>) {
    return (
        <span className="shrink-0 text-xs text-muted-foreground">
            {visibility === 'public-write' ? ACCESS_ROLE_LABELS.write : ACCESS_ROLE_LABELS.read}
        </span>
    );
}

type AccessExpiryProps = { end: Date; expired?: boolean };

// "Access expires 20 Jan 2027", the last day an access is open, or a warning once it expired.
export function AccessExpiry({ end, expired }: AccessExpiryProps) {
    const lastDay = formatDate(lastDayBefore(end));
    return (
        <span className={cn('whitespace-nowrap', expired ? 'text-warning' : 'text-foreground')}>
            {expired ? `Access expired on ${lastDay}` : `Access expires ${lastDay}`}
        </span>
    );
}

// An access ends at the midnight after its last day. A moment before, not a day before, is that day also for a reader
// west of the saver, whose clock shows that midnight in the evening.
export function lastDayBefore(end: Date): Date {
    return new Date(end.getTime() - 1);
}

function buildSummary(entries: readonly DriveAccessItem[]): string {
    let owners = 0;
    let editors = 0;
    let viewers = 0;
    for (const entry of entries) {
        if (entry.owner) owners++;
        else if (entry.write) editors++;
        else if (entry.read) viewers++;
    }
    const parts: string[] = [];
    if (owners) parts.push(`${owners} owner${owners > 1 ? 's' : ''}`);
    if (editors) parts.push(`${editors} editor${editors > 1 ? 's' : ''}`);
    if (viewers) parts.push(`${viewers} viewer${viewers > 1 ? 's' : ''}`);
    return parts.join(', ');
}

export function AccessLabel({ access }: { access: DriveAccessItem }) {
    if (access.write) {
        return <span>{ACCESS_ROLE_LABELS.write}</span>;
    }
    if (access.read) {
        return <span>{ACCESS_ROLE_LABELS.read}</span>;
    }
    return null;
}
