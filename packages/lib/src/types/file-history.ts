// The history of a Drive item: the events the server records, such as created, renamed or a card added, the shapes
// written and read, and the words a timeline row says for each. The server writes most events itself; a client may
// post only a few kinds.

import type { ChatPreviewOpts } from '../core/chat/format-preview';
import { formatChatPreview, peopleInChatPreview } from '../core/chat/format-preview';
import { formatFileSize } from '../core/format';
import type { DrivePathType } from './drive';
import { DRIVE_TYPE_STICKIES, stripEigenExtension } from './drive';
import type { DriveVisibility } from './drive-access';
import { GENERAL_ACCESS_LABELS } from './drive-access';
import type { Reference } from './owner';
import { unresolvedLabel } from './owner';

// What one save of an item's sharing changed. Beside added and removed, only what changed is set. An older row names
// only the people added and removed, without their role.
export type SharingChange = {
    added: Reference[];
    removed: Reference[];
    // The role a save gave, for each one it added and each one it switched to the other role.
    editors?: Reference[];
    viewers?: Reference[];
    // Its end as it is now, in milliseconds as the row is stored as JSON. The visibility is set only when the save
    // changed it, so a save of the end alone does not read as opening the link.
    generalAccess?: { visibility?: DriveVisibility; expiresAt: number | null };
    editorsCanShare?: boolean;
};

export type FileEventDetailsMap = {
    uploaded: { size: number };
    renamed: { oldName: string; newName: string };
    moved: { oldParentId: string; newParentId: string };
    'acl-changed': SharingChange;
    'version-restored': { versionName: string };
    // A row may lack chatName, and then its link opens the document.
    commented: { preview: string; chatName?: string };
    'card-added': { card: string; toColumn: string; cardId: string };
    'card-moved': { card: string; toColumn: string; cardId: string };
    'card-removed': { card: string; cardId: string };
    // card is the card's title, named as in the card events.
    assigned: { assignee: Reference; card?: string; chatName?: string };
    resolved: { card?: string; chatName?: string };
    reopened: { card?: string; chatName?: string };
};

export type FileEventType =
    | 'created'
    | 'edited'
    | 'trashed'
    | 'restored'
    | 'deleted'
    | 'versions-deleted'
    | 'copied'
    | keyof FileEventDetailsMap;

// More than the two lines an activity row shows, so a clip is never visible. The route caps a posted detail at it.
export const CARD_TITLE_MAX_LENGTH = 200;

// Only a card event names something a person can read, so a structural change, such as a slide added or a sheet row
// inserted, shows as the plain 'edited'.
type ClientFileEventType = Extract<FileEventType, 'card-added' | 'card-moved' | 'card-removed'>;

// What a writer records: details are required exactly when the event type has them.
export type FileEventRecord = {
    [K in FileEventType]: { eventType: K } & (K extends keyof FileEventDetailsMap
        ? { details: FileEventDetailsMap[K] }
        : { details?: undefined });
}[FileEventType];

export type ClientFileEventRecord = Extract<FileEventRecord, { eventType: ClientFileEventType }>;

// What a client may post to the history route.
export type ClientFileEventInput = {
    [K in ClientFileEventType]: { eventType: K; details: FileEventDetailsMap[K] };
}[ClientFileEventType];

// An event as it is read. The path's name and type are read with it, so a folder's timeline can name and link the
// item inside it that the event happened on.
export type FileEvent = {
    id: string;
    pathId: string;
    pathName: string;
    pathType: DrivePathType;
    // A member's id or a guest's address, never a team.
    actor: Reference;
    createdAt: Date;
} & {
    [K in FileEventType]: {
        eventType: K;
        details: K extends keyof FileEventDetailsMap ? FileEventDetailsMap[K] | null : null;
    };
}[FileEventType];

export type PathWatchStatus = {
    direct: boolean;
    viaAncestor?: { pathId: string; name: string };
};

// describeFileEvent says the plain verbs straight from this table and phrases the richer ones itself. The table also
// checks a stored type (toFileEventType), and the server writes notification titles with it, so it lives here.
const FILE_EVENT_PHRASES: Record<FileEventType, string> = {
    created: 'created',
    uploaded: 'uploaded',
    edited: 'edited',
    renamed: 'renamed',
    moved: 'moved',
    copied: 'copied',
    'acl-changed': 'updated sharing',
    trashed: 'trashed',
    restored: 'restored',
    deleted: 'deleted',
    'version-restored': 'restored a version',
    'versions-deleted': 'deleted the version history',
    commented: 'commented',
    'card-added': 'added a card',
    'card-moved': 'moved a card',
    'card-removed': 'removed a card',
    assigned: 'assigned',
    resolved: 'resolved',
    reopened: 'reopened',
};

// A stored row can hold a type this build doesn't know. It reads as 'edited', so every FileEvent has a known type
// and every row has words.
export function toFileEventType(raw: string): FileEventType {
    return isFileEventType(raw) ? raw : 'edited';
}

function isFileEventType(raw: string): raw is FileEventType {
    return Object.hasOwn(FILE_EVENT_PHRASES, raw);
}

export type ActivityLines = { action: string; primary?: string; secondary?: string };

// The people and teams a row's details name, such as who a sharing change added or who a comment mentions. The row's
// words and every list that looks up their names first read them here, so the lookup never misses one the row shows.
export function peopleNamedIn(details: FileEvent['details'] | undefined): Reference[] {
    if (details && 'added' in details) {
        const { added, removed, editors = [], viewers = [] } = details;
        return [...new Set([...added, ...removed, ...editors, ...viewers])];
    }
    if (details && 'assignee' in details) return [details.assignee];
    if (details && 'preview' in details) return [...new Set(peopleInChatPreview(details.preview))];
    return [];
}

// The last day depends on the reader's time zone. Without lastDayOf the row says there is an expiry date and not which.
type DescribeOpts = ChatPreviewOpts & { lastDayOf?: (expiresAt: number) => string };

// The caller puts the actor in front, and in 'own' the list's title names the item.
export function describeFileEvent(
    event: Pick<FileEvent, 'eventType' | 'details' | 'pathName' | 'pathType'>,
    ctx: 'own' | 'container',
    opts?: DescribeOpts,
): ActivityLines {
    const name = stripEigenExtension(event.pathName);
    const container = ctx === 'container';
    const details = event.details;
    // A comment on a Stickies board is one of its cards.
    const comment = event.pathType === DRIVE_TYPE_STICKIES ? 'a card' : 'a comment';
    const label = (ref: Reference) => opts?.nameOf?.(ref) ?? unresolvedLabel(ref);

    switch (event.eventType) {
        case 'renamed': {
            const d = details && 'oldName' in details ? details : null;
            return { action: 'renamed', primary: d ? `${d.oldName} → ${d.newName}` : undefined };
        }
        // A bare "created" on the item's own list reads as if a word were missing, so these two name the item.
        case 'created':
            return { action: container ? 'created' : `created "${name}"`, primary: container ? name : undefined };
        case 'uploaded': {
            const d = details && 'size' in details ? details : null;
            return {
                action: container ? 'uploaded' : `uploaded "${name}"`,
                primary: container ? name : undefined,
                secondary: d ? formatFileSize(d.size) : undefined,
            };
        }
        case 'acl-changed': {
            const d = details && 'added' in details ? details : null;
            const secondary = d ? describeSharingChange(d, label, opts?.lastDayOf) : undefined;
            return { action: 'updated sharing', primary: container ? name : undefined, secondary };
        }
        case 'version-restored': {
            const d = details && 'versionName' in details ? details : null;
            return {
                action: container ? `restored a version of "${name}"` : 'restored a version',
                primary: d?.versionName,
            };
        }
        case 'commented': {
            const d = details && 'preview' in details ? details : null;
            return {
                action: container ? `commented on "${name}"` : 'commented',
                primary: d ? `“${formatChatPreview(d.preview, opts)}”` : undefined,
            };
        }
        case 'card-added': {
            const d = details && 'toColumn' in details ? details : null;
            return {
                action: container ? `added a card to "${name}"` : d ? `added a card to ${d.toColumn}` : 'added a card',
                primary: d?.card,
                secondary: container && d ? `in ${d.toColumn}` : undefined,
            };
        }
        case 'card-moved': {
            const d = details && 'toColumn' in details ? details : null;
            return {
                action: container ? `moved a card in "${name}"` : 'moved a card',
                primary: d ? `${d.card} → ${d.toColumn}` : undefined,
            };
        }
        case 'card-removed': {
            const d = details && 'card' in details ? details : null;
            return {
                action: container ? `removed a card from "${name}"` : 'removed a card',
                primary: d?.card,
            };
        }
        case 'assigned': {
            const d = details && 'assignee' in details ? details : null;
            const who = d ? (d.assignee === opts?.viewer ? 'you' : label(d.assignee)) : undefined;
            return {
                action: container ? `assigned ${comment} in "${name}"` : `assigned ${comment}`,
                primary: d?.card ?? (who ? `to ${who}` : undefined),
                secondary: d?.card && who ? `to ${who}` : undefined,
            };
        }
        case 'resolved':
        case 'reopened': {
            const d = details && 'chatName' in details ? details : null;
            const action = `${FILE_EVENT_PHRASES[event.eventType]} ${comment}`;
            return {
                action: container ? `${action} in "${name}"` : action,
                primary: d && 'card' in d ? d.card : undefined,
            };
        }
        default:
            // The plain verbs, such as edited, moved or trashed: the phrase, with the name as the primary line.
            return { action: FILE_EVENT_PHRASES[event.eventType], primary: container ? name : undefined };
    }
}

function describeSharingChange(
    change: SharingChange,
    label: (ref: Reference) => string,
    lastDayOf: DescribeOpts['lastDayOf'],
): string | undefined {
    const { added, removed, editors = [], viewers = [], generalAccess, editorsCanShare } = change;
    const people: [Reference[], (names: string) => string][] = [
        [added.filter((ref) => !editors.includes(ref) && !viewers.includes(ref)), (names) => `Added ${names}`],
        [added.filter((ref) => editors.includes(ref)), (names) => `Added ${names} as editor`],
        [added.filter((ref) => viewers.includes(ref)), (names) => `Added ${names} as viewer`],
        [removed, (names) => `Removed ${names}`],
        [editors.filter((ref) => !added.includes(ref)), (names) => `Changed ${names} to editor`],
        [viewers.filter((ref) => !added.includes(ref)), (names) => `Changed ${names} to viewer`],
    ];
    const parts: string[] = [];
    // First, as a row shows two lines and a long list of names would push it off.
    if (generalAccess) parts.push(describeGeneralAccess(generalAccess, lastDayOf));
    if (editorsCanShare !== undefined)
        parts.push(editorsCanShare ? 'Editors can share' : 'Editors can no longer share');
    for (const [refs, say] of people) if (refs.length > 0) parts.push(say(refs.map(label).join(', ')));
    return parts.join(' · ') || undefined;
}

function describeGeneralAccess(
    { visibility, expiresAt }: NonNullable<SharingChange['generalAccess']>,
    lastDayOf: DescribeOpts['lastDayOf'],
): string {
    if (!visibility) {
        if (expiresAt === null) return 'Access no longer expires';
        return lastDayOf ? `Access expires ${lastDayOf(expiresAt)}` : 'Access has an expiry date';
    }
    if (visibility === 'private') return `General access: ${GENERAL_ACCESS_LABELS.private}`;
    const who = `${GENERAL_ACCESS_LABELS[visibility]} can ${visibility === 'public-write' ? 'edit' : 'view'}`;
    if (expiresAt === null) return who;
    return lastDayOf ? `${who} until ${lastDayOf(expiresAt)}` : `${who}, with an expiry date`;
}
