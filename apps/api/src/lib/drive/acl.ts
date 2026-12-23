// Who may read or write a Drive path, signed in or by its link, decided from the chain of folders above it, and what
// else that chain says, such as whether the path is in the trash or inside a document. Every access check reads it,
// such as SharedDrive's before a call it passes on. The merge of a change into an ACL, which checks each reference it
// adds before Drive saves it, lives here too, and so does what a save changed, for the item's history.

import { CONTAINER_CHAT_FOLDER, CONTAINER_MEDIA_FOLDER } from '@workspace/lib/constants/container';
import type { DrivePath, DrivePathType } from '@workspace/lib/types/drive';
import {
    DRIVE_TYPE_CHAT,
    DRIVE_TYPE_FILE,
    DRIVE_TYPE_FOLDER,
    isCollabType,
    isDocumentMediaFolder,
    isDocumentType,
} from '@workspace/lib/types/drive';
import type {
    Caller,
    DriveACL,
    DriveACLDelta,
    DrivePathPermissions,
    DriveVisibility,
} from '@workspace/lib/types/drive-access';
import { holdsByName } from '@workspace/lib/types/drive-access';
import type { SharingChange } from '@workspace/lib/types/file-history';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import { PERSON_REFUSALS } from '@workspace/lib/validation';
import { ApiError } from '../core';
import type { TransformPriority } from '../document/transform/runner';
import { isContainerDatabase } from '../mount/container-dbs';
import type { Memberships, User } from '../user';
import { isGuest } from '../user';
import { acceptReference } from '../user/references';
import { isVersionsFolder } from '../versioning/versions-folder';

export type ReaderAccess = DrivePathPermissions & { live: boolean; priority: TransformPriority };

// While public links are off a link is private to everyone. Its value stays, so turning them on opens it again.
export function grantsPublicRead(visibility: DriveVisibility, publicLinks: boolean): boolean {
    if (visibility === 'link') return publicLinks;
    return visibility === 'public-read' || visibility === 'public-write';
}

// Whether the path, or a folder above it, is in the trash. A path in the trash is the owner's alone until
// it is restored. Its ACL and visibility stay, so the restore gives everyone their access back.
export function isTrashedChain(ancestors: readonly DrivePath[]): boolean {
    return ancestors.some((path) => path.trashedAt);
}

// Whether a folder above the path is a document, so the path is one of its parts. The chain ends with the path itself.
export function isInsideDocument(chain: readonly DrivePath[]): boolean {
    return chain.slice(0, -1).some((crumb) => isDocumentType(crumb.type));
}

// Whether the path is a raw database: a container's own, such as a document's data.db or a thread's, or a saved version
// of one. Each keeps what a reader is not shown, such as deleted text. The chain ends with the path itself.
export function isRawDatabase(chain: readonly DrivePath[]): boolean {
    const [document, folder, path] = [chain.at(-3), chain.at(-2), chain.at(-1)];
    if (folder === undefined || path?.type !== DRIVE_TYPE_FILE) return false;
    const isVersion = document !== undefined && isDocumentType(document.type) && isVersionsFolder(folder);
    return isVersion || isContainerDatabase(path.name, folder.type);
}

const DOCUMENT_WRITE_ERROR = 'Cannot change the inside of a document';

// The folders of a document a person may add to, and what each takes.
const OPEN_DOCUMENT_FOLDERS = new Map<string, DrivePathType>([
    [CONTAINER_MEDIA_FOLDER, DRIVE_TYPE_FILE],
    [CONTAINER_CHAT_FOLDER, DRIVE_TYPE_CHAT],
]);

// A person's write: adding a child of type `adding` to the last crumb, or with no `adding` changing the last crumb
// itself. Inside a document a person only adds a file to its media/ or a thread to its chat/.
export function refuseDocumentWrite(crumbs: readonly DrivePath[], adding?: DrivePathType): void {
    const inside = adding ? crumbs.some((crumb) => isDocumentType(crumb.type)) : isInsideDocument(crumbs);
    if (!inside) return;
    const document = crumbs.at(-2);
    const folder = crumbs.at(-1);
    const intoOpenFolder =
        adding !== undefined &&
        document !== undefined &&
        isDocumentType(document.type) &&
        folder?.type === DRIVE_TYPE_FOLDER &&
        OPEN_DOCUMENT_FOLDERS.get(folder.name) === adding;
    if (!intoOpenFolder) throw new ApiError(423, DOCUMENT_WRITE_ERROR);
}

// The index of the highest path with a link, for a visitor without a login, or null. Past its folders the chain may
// hold only a file, or a collab document with at most its media/ and a file in it, so no raw database.
export function canReadByLink(chain: readonly DrivePath[]): number | null {
    const head = chain.findIndex((path) => path.visibility === 'link');
    if (head < 0 || isTrashedChain(chain)) return null;
    const end = chain.findIndex((path) => path.type !== DRIVE_TYPE_FOLDER);
    if (end < 0) return head;
    if (head > end) return null;
    const [item, media, file, ...deeper] = chain.slice(end);
    const endsInFile = item?.type === DRIVE_TYPE_FILE && media === undefined;
    const endsInDocument = item !== undefined && isCollabType(item.type) && media === undefined;
    const endsInMedia =
        isDocumentMediaFolder(item, media) &&
        (file === undefined || file.type === DRIVE_TYPE_FILE) &&
        deeper.length === 0;
    return endsInFile || endsInDocument || endsInMedia ? head : null;
}

// Who asks, as an ACL entry names them: a member only by id and a guest only by address. A check builds it once, from
// the user and the memberships it read.
export function callerOf(user: User, memberships: Memberships): Caller {
    return { id: user.id, email: user.email, isGuest: isGuest(user), teamIds: memberships.teamIds };
}

// Held by name, or outside the trash a signed-in link or, while public links are on, a public link. A raw database
// keeps deleted text, so through a visibility alone only someone who may also write it reads it, a live reader.
export function canReadFromAncestors(chain: readonly DrivePath[], caller: Caller, publicLinks: boolean): boolean {
    if (holdsByName(chain, caller, 'read')) return true;
    if (isTrashedChain(chain) || !chain.some((path) => grantsPublicRead(path.visibility, publicLinks))) return false;
    return !isRawDatabase(chain) || canWriteFromAncestors(chain, caller);
}

export function canWriteFromAncestors(chain: readonly DrivePath[], caller: Caller): boolean {
    if (holdsByName(chain, caller, 'write')) return true;
    return !isTrashedChain(chain) && chain.some((path) => path.visibility === 'public-write');
}

// A live reader syncs the path over the collab socket. Only a reader by name runs transforms in the foreground, so a
// burst of views through a link can't take the one transform queue from the people it is shared with.
export function readerAccess(chain: readonly DrivePath[], caller: Caller, publicLinks: boolean): ReaderAccess {
    const readsByName = holdsByName(chain, caller, 'read');
    const canRead = canReadFromAncestors(chain, caller, publicLinks);
    const canWrite = canWriteFromAncestors(chain, caller);
    return {
        canRead,
        canWrite,
        live: readsByName || (canWrite && canRead),
        priority: readsByName ? 'foreground' : 'background',
    };
}

// What a call asks before it shows a document to one person. Null where nothing can be shown, such as a folder, a comment
// thread, which counts as its document, or a path in the trash.
export type CallAccess = { name: string; type: DrivePathType; canRead: boolean };

export function callAccess(chain: readonly DrivePath[], caller: Caller, publicLinks: boolean): CallAccess | null {
    const path = chain.at(-1);
    if (!path || !isDocumentType(path.type) || isInsideDocument(chain) || isTrashedChain(chain)) return null;
    return { name: path.name, type: path.type, canRead: readerAccess(chain, caller, publicLinks).canRead };
}

// The merge runs on the server, so two people who share at once keep each other's entries. An id the list holds keeps
// its entry's id, and any other added id is checked as someone to let in.
export async function mergeACLDelta(current: readonly DriveACL[] | null, delta: DriveACLDelta): Promise<DriveACL[]> {
    if (delta.add?.some((entry) => !entry.read && !entry.write)) {
        throw new ApiError(400, 'An added entry needs read or write');
    }
    const stored = new Set((current ?? []).map((entry) => entry.id));
    const removed = new Set<string>();
    for (const id of delta.remove ?? []) {
        if (!parseReference(id)) throw new ApiError(400, `${id} is not a person, team or address`);
        removed.add(id);
    }
    const added = await Promise.all(
        (delta.add ?? []).map(async ({ id, read, write }) => {
            const kept = parseReference(id);
            if (kept && stored.has(kept.ref)) return { id: kept.ref, read, write };
            const ref = await acceptReference(id, ['person', 'team', 'email']);
            if (stored.has(ref) && !removed.has(ref)) throw new ApiError(400, PERSON_REFUSALS.alreadyHasAccess);
            return { id: ref, read, write };
        }),
    );
    const merged = (current ?? []).filter((entry) => !removed.has(entry.id));
    for (const entry of added) {
        const existing = merged.findIndex((e) => e.id === entry.id);
        if (existing >= 0) {
            merged[existing] = entry;
        } else {
            merged.push(entry);
        }
    }
    return merged;
}

// What the item's history says about a save of its sharing, or null when it changed nothing.
export function sharingChange(before: DrivePath, after: DrivePath): SharingChange | null {
    const had = rolesIn(before.acl);
    const has = rolesIn(after.acl);
    const given = [...has].filter(([ref, role]) => had.get(ref) !== role);
    const editors = given.filter(([, role]) => role === 'editor').map(([ref]) => ref);
    const viewers = given.filter(([, role]) => role === 'viewer').map(([ref]) => ref);
    const removed = [...had.keys()].filter((ref) => !has.has(ref));
    const expiresAt = after.visibilityExpiresAt?.getTime() ?? null;
    const visibilityChanged = before.visibility !== after.visibility;
    // An access that expired reads as private and keeps its date, so clearing that date closes nothing.
    const accessChanged =
        visibilityChanged ||
        (after.visibility !== 'private' && (before.visibilityExpiresAt?.getTime() ?? null) !== expiresAt);
    const restrictionChanged = before.sharingRestricted !== after.sharingRestricted;
    if (given.length + removed.length === 0 && !accessChanged && !restrictionChanged) return null;
    return {
        added: given.map(([ref]) => ref).filter((ref) => !had.has(ref)),
        removed,
        ...(editors.length > 0 && { editors }),
        ...(viewers.length > 0 && { viewers }),
        ...(accessChanged && {
            generalAccess: { ...(visibilityChanged && { visibility: after.visibility }), expiresAt },
        }),
        ...(restrictionChanged && { editorsCanShare: !after.sharingRestricted }),
    };
}

function rolesIn(acl: DriveACL[] | null): Map<Reference, 'editor' | 'viewer'> {
    return new Map((acl ?? []).map((entry) => [entry.id, entry.write ? 'editor' : 'viewer']));
}

// The innermost collab container in a root-first chain, or null for a chat on its own.
export function findContainerFromAncestors(ancestors: readonly DrivePath[]): DrivePath | null {
    return ancestors.findLast((path) => isCollabType(path.type)) ?? null;
}
