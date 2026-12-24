// Who can reach a Drive item, as the share dialog and the detail panel show it: the owner and the item's own ACL
// entries first, then what the folders above grant, and the General access that opens it, its own or a folder's.
// What the folders above give is read from the parent's breadcrumb, which every item in that folder shares. Every row
// holds a reference, and the list shows each by looking it up. The rest of the file answers smaller questions, such
// as whether the user owns an item directly or through a team, had it shared, or may write in a folder.

import type { DrivePath } from '@workspace/lib/types/drive';
import { canHaveLink, DRIVE_ROOT_ALIAS } from '@workspace/lib/types/drive';
import type {
    DirectAccessItem,
    DriveACL,
    DriveAccessItem,
    FolderAccess,
    InheritedAccessItem,
    OpenAccess,
} from '@workspace/lib/types/drive-access';
import { holdsByName } from '@workspace/lib/types/drive-access';
import { parseOwnerId, parseReference } from '@workspace/lib/types/owner';
import { useCallback, useMemo } from 'react';
import { useAuth, useIsGuest, useMyReference } from '../../auth';
import { useMyTeams } from '../../home';
import { usePublicConfig } from '../../public';
import { useBreadcrumb } from './reads';
import { useCheckPermissions } from './sharing';

type DriveAccess = {
    baseDirectList: readonly DirectAccessItem[];
    directList: readonly DirectAccessItem[];
    inheritedList: readonly InheritedAccessItem[];
    allEntries: readonly DriveAccessItem[];
    // Undefined while the folders above are not known, or when they failed to load.
    folderAccess: readonly FolderAccess[] | undefined;
    // Empty is restricted. Undefined when only folders that are not known could open the item.
    openAccess: readonly OpenAccess[] | undefined;
    foldersFailed: boolean;
};

function grantsMore(a: DriveACL, b: DriveACL): boolean {
    return (a.read && !b.read) || (a.write && !b.write);
}

const WIDEST_FIRST = ['link', 'public-write', 'public-read'] as const;

// Whether everyone b lets in can do the same through a, for as long.
function covers(a: OpenAccess, b: OpenAccess): boolean {
    const isAsWide = a.visibility === b.visibility || b.visibility === 'public-read';
    const lastsAsLong =
        !a.visibilityExpiresAt || (!!b.visibilityExpiresAt && a.visibilityExpiresAt >= b.visibilityExpiresAt);
    return isAsWide && lastsAsLong;
}

// Leaves at most one of each visibility. Of two that cover each other the earlier stays.
function withoutCovered<T extends OpenAccess>(accesses: readonly T[]): T[] {
    const kept = accesses.filter(
        (access, index) =>
            !accesses.some(
                (other, at) => at !== index && covers(other, access) && (at < index || !covers(access, other)),
            ),
    );
    return WIDEST_FIRST.flatMap((visibility) => kept.filter((access) => access.visibility === visibility));
}

// Access only adds up, so inheritedList also holds what the folders give someone the item names itself: the most any of
// them gives. allEntries has each reference once, by the entry that gives the most. Not enabled, it asks nothing.
export function useDriveAccess(
    path: DrivePath,
    overrideDirectList?: readonly DirectAccessItem[],
    preloadedBreadcrumb?: readonly DrivePath[],
    enabled: boolean = true,
): DriveAccess {
    const parentId = path.parentId ?? undefined;
    const { data: breadcrumb, isError: foldersFailed } = useBreadcrumb(
        path.ownerId,
        path.mountId,
        parentId,
        enabled && !preloadedBreadcrumb,
    );
    const publicLinks = usePublicConfig().data?.publicLinks;

    // A Drive owner is a user or a team, so its owner id always parses; the server's path still types it a string.
    const baseDirectList = useMemo<DirectAccessItem[]>(() => {
        const owner = parseReference(path.ownerId)?.ref;
        return [
            ...(owner ? [{ id: owner, read: true, write: true, owner: true }] : []),
            ...(path.acl ?? [])
                .filter((access) => access.id !== path.ownerId)
                .map((access) => ({ id: access.id, read: access.read, write: access.write, owner: false })),
        ];
    }, [path.acl, path.ownerId]);

    const directList = overrideDirectList ?? baseDirectList;

    // Nearest first, and undefined until they are known. An item without a parent has none.
    const folders = useMemo(() => {
        const chain = preloadedBreadcrumb ?? (path.parentId ? breadcrumb : []);
        return chain && [...chain].reverse();
    }, [preloadedBreadcrumb, breadcrumb, path.parentId]);

    const inheritedList = useMemo<InheritedAccessItem[]>(() => {
        const strongest = new Map<string, InheritedAccessItem>();
        for (const folder of folders ?? []) {
            for (const entry of folder.acl ?? []) {
                const known = strongest.get(entry.id);
                if (entry.id === path.ownerId || (known && !grantsMore(entry, known))) continue;
                strongest.set(entry.id, { ...entry, sourceFolderName: folder.name });
            }
        }
        return [...strongest.values()];
    }, [folders, path.ownerId]);

    const allEntries = useMemo<DriveAccessItem[]>(() => {
        const entries = new Map<string, DriveAccessItem>(directList.map((item) => [item.id, item]));
        for (const item of inheritedList) {
            const own = entries.get(item.id);
            if (!own || grantsMore(item, own)) entries.set(item.id, item);
        }
        return [...entries.values()];
    }, [directList, inheritedList]);

    const { folderAccess, openAccess } = useMemo(() => {
        const accessOf = ({ visibility, visibilityExpiresAt }: DrivePath): OpenAccess[] => {
            if (visibility === 'private' || (visibility === 'link' && publicLinks === false)) return [];
            // Nobody opens a chat without signing in, so a link on a folder above gives it to signed-in people only.
            const isSignedInOnly = visibility === 'link' && !canHaveLink(path.type);
            return [{ visibility: isSignedInOnly ? 'public-read' : visibility, visibilityExpiresAt }];
        };
        const fromFolders = folders?.flatMap((folder) =>
            accessOf(folder).map((access): FolderAccess => ({ ...access, sourceFolderName: folder.name })),
        );
        const open = withoutCovered<OpenAccess>([...accessOf(path), ...(fromFolders ?? [])]);
        return {
            folderAccess: fromFolders && withoutCovered(fromFolders),
            openAccess: open.length > 0 || fromFolders ? open : undefined,
        };
    }, [path, folders, publicLinks]);

    return { baseDirectList, directList, inheritedList, allEntries, folderAccess, openAccess, foldersFailed };
}

export function useIsEffectiveOwnerOf(): (ownerId: string) => boolean {
    const { user } = useAuth();
    const { data: myTeams } = useMyTeams();

    return useCallback(
        (ownerId: string) => {
            if (!user) return false;
            if (ownerId === user.id) return true;
            const parsed = parseOwnerId(ownerId);
            return parsed.type === 'team' && !!myTeams?.some((t) => t.id === parsed.id);
        },
        [user, myTeams],
    );
}

export function useIsEffectiveOwner(ownerId: string): boolean {
    return useIsEffectiveOwnerOf()(ownerId);
}

// An owner writes without asking the server; anyone else as the folder's share allows, undefined until that is known.
// The root alias names no folder to ask about until it resolves.
export function useCanWriteFolder(ownerId: string, mountId: string, pathId: string): boolean | undefined {
    const isOwner = useIsEffectiveOwner(ownerId);
    const askServer = !isOwner && pathId !== DRIVE_ROOT_ALIAS;
    const { data: permissions } = useCheckPermissions(ownerId, mountId, askServer ? pathId : undefined);
    return isOwner || permissions?.canWrite;
}

// Whether the user holds write by name on an item in or at a folder, as the server decides it. Write from "Anyone signed
// in can edit" changes the content only, so it neither moves the item nor shares it. Until the folder's chain loads,
// only the item itself counts.
export function useWritesByName(ownerId: string, mountId: string, folderId: string): (item: DrivePath) => boolean {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const { data: myTeams } = useMyTeams();
    const { data: chain } = useBreadcrumb(ownerId, mountId, folderId, !!user);
    const caller = useMemo(
        () => user && { id: user.id, email: user.email, isGuest, teamIds: myTeams?.map((team) => team.id) ?? [] },
        [user, isGuest, myTeams],
    );
    return useCallback(
        (item: DrivePath) => !!caller && holdsByName([...(chain ?? []), item], caller, 'write'),
        [caller, chain],
    );
}

// Whether the user may change who has access: write held by name, unless the owner restricted sharing. Nobody changes
// it on an item in the trash, whose access stays as it was for the restore.
export function useCanShare(path: DrivePath): boolean {
    const isGuest = useIsGuest();
    const isOwner = useIsEffectiveOwner(path.ownerId);
    const writesByName = useWritesByName(path.ownerId, path.mountId, path.parentId ?? '')(path);
    if (isGuest || path.trashedAt || !writesByName) return false;
    return isOwner || !path.sharingRestricted;
}

// Only the path's own ACL naming the user is a direct share, which a delete leaves instead of trashing the owner's
// copy. Access through a shared folder, a team drive or a team entry is not one.
export function useIsSharedWithMe(): (path: DrivePath) => boolean {
    const me = useMyReference();
    const isEffectiveOwnerOf = useIsEffectiveOwnerOf();
    return useCallback(
        (path: DrivePath) => !!me && !isEffectiveOwnerOf(path.ownerId) && !!path.acl?.some((entry) => entry.id === me),
        [me, isEffectiveOwnerOf],
    );
}
