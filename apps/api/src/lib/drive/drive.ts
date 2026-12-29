// Drive is one owner's file tree, spread over the owner's mounts. It does the work behind every file action, such as
// upload, move, trash, sharing and history, some of it in functions beside it that take the drive, and tells open
// tabs what changed. A home with files builds one Drive and destructs it when the home closes. Most routes reach it
// through getSharedDrive, which checks access, and the few owner-only routes check the owner themselves. Other
// public methods serve server code, such as chat, collab and the home relay.

import { SWEEP_GRACE_MS } from '@workspace/lib/constants/sweep';
import { driveNotOpenTag } from '@workspace/lib/notification/tags';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type {
    DriveCopyResult,
    DrivePath,
    DrivePathDetails,
    DrivePathRef,
    DrivePathType,
    EigenDocType,
} from '@workspace/lib/types/drive';
import {
    canHaveLink,
    DRIVE_TYPE_CHAT,
    DRIVE_TYPE_FILE,
    DRIVE_TYPE_FOLDER,
    isContainerType,
    isDocumentMediaFolder,
    isDocumentType,
    withEigenExtension,
} from '@workspace/lib/types/drive';
import type {
    DriveACL,
    DriveACLDelta,
    DriveAccessCheckResult,
    EffectiveMember,
    InviteResult,
} from '@workspace/lib/types/drive-access';
import { aclGrants } from '@workspace/lib/types/drive-access';
import type {
    ClientFileEventRecord,
    FileEvent,
    FileEventRecord,
    PathWatchStatus,
} from '@workspace/lib/types/file-history';
import type { MountConfig, MountInfo } from '@workspace/lib/types/mount';
import type { Reference } from '@workspace/lib/types/owner';
import { parseOwnerId } from '@workspace/lib/types/owner';
import type { SSEventDrive } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import type { Snapshot } from '@workspace/lib/types/versioning';
import { Semaphore } from '../../utils/semaphore';
import { describeError } from '../backup/errors';
import { ChatRoom } from '../chat';
import { CollabDocument } from '../collab/collab-document';
import { enforceMaxUploadSize, getMountRoom } from '../config/enforcement';
import { arePublicLinksEnabled } from '../config/server-settings';
import type { DatabaseConfig, ManagedDatabase, SchemaType } from '../core';
import { ApiError, cleanMediaType, computeEtag, eventLoopTurn, insufficientStorage, storageGone } from '../core';
import type { Home } from '../home';
import type { DatabaseHold, RemovedFile } from '../mount';
import { createMountConfig, DEFAULT_MOUNT_ID, Mount, REMOVE_OBJECTS_BATCH } from '../mount';
import type { CheckCopy, CopyTree } from '../mount/copy';
import { copySize } from '../mount/copy';
import { nameTakenError } from '../mount/helpers';
import { cleanName, validateName } from '../mount/names';
import type { FileHit } from '../mount/search-index';
import { mergeHits } from '../mount/search-index';
import { extractText } from '../search/extract-text';
import type { FileBytes, StorageFile } from '../storage';
import { writeTempWithHash } from '../storage';
import type { Memberships, User } from '../user';
import { getMemberships } from '../user';
import { alertOwner } from '../user/alert-owner';
import { deleteVersions } from '../versioning/delete';
import { listVersions } from '../versioning/list';
import { restoreContainer } from '../versioning/restore';
import { saveVersion } from '../versioning/save';
import type { ReaderAccess } from './acl';
import {
    callerOf,
    canReadFromAncestors,
    canWriteFromAncestors,
    chatOfMediaFile,
    findContainerFromAncestors,
    grantsPublicRead,
    isInsideDocument,
    isTrashedChain,
    mergeACLDelta,
    readerAccess,
    refuseDocumentWrite,
    sharingChange,
} from './acl';
import type { ACLPropagationOptions } from './acl-propagation';
import { propagateSharedPathChange } from './acl-propagation';
import { eachPath } from './bulk';
import { assignComment, ensureChatsFolder, seedCommentRow, setCommentStatus } from './chats';
import { CollabRegistry } from './collab-registry';
import type { DriveLike } from './get-drive';
import { LockManager } from './lock-manager';
import { folderIn, withFreeName } from './naming';
import type { RecentRow } from './recent';
import { listRecent, touchRecent } from './recent';
import type { SharedDb } from './shared';
import { getSharedDatabase } from './shared';
import { listSharedOwnerIds, listSharedWithMe, receiveSharedPathChange } from './shared-with-me';
import {
    checkAccessForEmails,
    emailCollaborators,
    inviteToChat,
    membersFromCrumbs,
    readersFromCrumbs,
} from './sharing';
import { broadcastFileHistoryUpdated, broadcastToOwnerAndMembers, buildDriveEvent, loadedReaders } from './sse-events';
import { streamFilesToTemp } from './streaming';
import { sweepCopy, sweepDocument } from './sweep';
import { deleteFailedCopy, deleteForGood, deletePath, permanentlyDelete, restorePath } from './trash';
import { commitFromTemp, finalizeNamedUpload, finalizeUpload, thumbnailInBackground } from './upload';

// How a content write is guarded and recorded. ifMatch is an If-Match value, checked under the file's
// lock. The history row says `uploaded`, or `edited` for a save from the inline editor.
export type ContentWriteOptions = { user: User; ifMatch?: string; event?: 'uploaded' | 'edited' };

// The row and its etag as this write committed them, under the file's lock. A write that lands right
// after can't show in either. The caller sends them back, so its next save is checked against its own bytes.
export type ContentWriteResult = { path: DrivePath; etag: string };

// The folder a copy lands in, reached as the copying user reaches it.
export type CopyTarget = { drive: DriveLike; mountId: string; parentId: string };

// What one copy request may still write into its target drive: the room, read on its first item so the quota is
// summed once per request, less the bytes of the copies that landed since.
export type CopyBudget = { room?: number; spent: number };

// A path a person's write changes, with its chain from the root as the access check read it.
type ChangedPath = { path: DrivePath; chain: readonly DrivePath[] };

const UNKNOWN_TYPE = 'application/octet-stream';

// The files of one upload that land at once. On S3 each waits for the network, so fewer would slow down a big upload.
const COMMITS_AT_ONCE = 32;

// The UTC day the owner last heard of each drive that can't open, by the alert's tag. A home reopens many times a day.
const alertedOn = new Map<string, string>();

export class Drive {
    // A live WebDAV lock holds the home, so only a close for another reason, such as a restore, drops it.
    public readonly lockManager = new LockManager(() => this.home.hold());

    private readonly home: Home;
    private readonly owner: User;
    private readonly mounts = new Map<string, Mount>();
    // Every addMount still running, including the close of a mount it built for a closing home.
    private readonly addingMounts = new Set<Promise<void>>();
    private defaultMountId: string = DEFAULT_MOUNT_ID;
    private sharedDb!: SharedDb;
    private readonly documents: CollabRegistry;
    // The last change queued for each key, such as the ACL of one path.
    private readonly chains = new Map<string, Promise<void>>();

    public constructor(home: Home) {
        this.home = home;
        this.owner = home.user;
        this.documents = new CollabRegistry(this.owner.id);
    }

    // Whether the server's public links are on, which every signed-in read counts. It is asked anew each time, as the
    // owner can switch it while the server runs.
    public get publicLinks(): boolean {
        return arePublicLinksEnabled();
    }

    public async init(): Promise<void> {
        for (const [id, settings] of Object.entries(this.home.settings.get().mounts ?? {})) {
            if (!settings.enabled) continue;
            const config = createMountConfig(id, settings);
            // One broken mount must not take the rest of the drive down with it.
            try {
                await this.addMount(config);
            } catch (e) {
                const reason = describeError(e);
                console.error(`[Drive] Failed to init mount '${id}' of ${this.owner.id}:`, reason);
                const tag = driveNotOpenTag(this.owner.id, id);
                const day = new Date().toISOString().slice(0, 10);
                if (alertedOn.get(tag) === day) continue;
                alertedOn.set(tag, day);
                alertOwner("A drive can't open", `${config.name} (${this.owner.name}): ${reason}`, tag).catch(() => {});
            }
        }

        this.sharedDb = await getSharedDatabase(this.home);
    }

    public async destruct(): Promise<void> {
        // A mount still starting is not in this.mounts yet, and the home closes its metadata.db after destruct returns.
        // So destruct waits for that addMount, which sees the home closing and closes the mount itself.
        await Promise.allSettled(this.addingMounts);

        // An open document may still write to its database while it closes, so documents close before the mount
        // databases. A document still loading would keep destructAll waiting, so every mount stops its downloads first.
        for (const mount of this.mounts.values()) mount.downloads.abort();
        await this.documents.destructAll();

        for (const mount of this.mounts.values()) {
            try {
                await mount.closeAllDatabases();
            } catch (error) {
                console.error(`Failed to close mount databases:`, error);
            }
        }

        this.lockManager.clear();
    }

    // Keeps the home open, such as for a collab socket, until the returned release is called. onClosing runs
    // when the home starts to close. The home refuses with a 503 once it is closing.
    public holdHome(onClosing?: () => void): () => void {
        return this.home.hold(onClosing);
    }

    public withHomeHeld<T>(fn: () => Promise<T>): Promise<T> {
        return this.home.withHomeHeld(fn);
    }

    // ---- Mounts ----

    // The home's close only closes the mounts this Drive holds. So a closing home gets no new mount,
    // and a mount that finishes starting after the close began is closed by startMount instead of added.
    public addMount(config: MountConfig): Promise<void> {
        const adding = this.startMount(config).finally(() => this.addingMounts.delete(adding));
        this.addingMounts.add(adding);
        return adding;
    }

    private async startMount(config: MountConfig): Promise<void> {
        this.home.refuseIfClosing();
        // The mount gets the text extractor from here, so the document loaders stay out of the mount code. Its upload
        // queue holds the home while a PUT is on the wire.
        const mount = await Mount.open(
            this.owner.id,
            this.home.homeDir,
            config,
            this.home.getLocalDatabase.bind(this.home),
            extractText,
            () => this.home.hold(),
        );
        await mount.init();
        if (this.home.closing) {
            await mount.closeAllDatabases();
            this.home.refuseIfClosing();
        }
        this.mounts.set(config.id, mount);
        if (config.isDefault) this.defaultMountId = config.id;
    }

    // Gives the live mount a saved name or quota. New storage or an on/off switch needs a fresh home, because a mount
    // binds its storage when it opens.
    public updateMount(config: MountConfig): void {
        this.mounts.get(config.id)?.applyConfig(config);
    }

    public getMounts(): Mount[] {
        return [...this.mounts.values()];
    }

    public getMountConfig(mountId: string): MountConfig {
        return this.getMount(mountId).config;
    }

    public async listMounts(): Promise<MountInfo[]> {
        const infos: MountInfo[] = [];
        for (const [id, mount] of this.mounts) {
            infos.push({
                id,
                name: mount.name,
                storageType: mount.config.storageType,
                isDefault: id === this.defaultMountId,
                ...mount.getFileTotals(),
            });
        }
        return infos;
    }

    public size(mountId: string): number {
        return this.getMount(mountId).totalSize;
    }

    private getMount(mountId: string): Mount {
        const mount = this.mounts.get(mountId);
        if (!mount) throw new ApiError(404, `Mount not found: ${mountId}`);
        return mount;
    }

    // ---- Reading the tree ----

    public async getRootFolder(mountId: string): Promise<DrivePath> {
        return this.getMount(mountId).getRootFolder();
    }

    public async getPath(mountId: string, pathId: string): Promise<DrivePath | null> {
        return this.getMount(mountId).getPath(pathId);
    }

    public async resolvePath(mountId: string, pathStr: string): Promise<DrivePath | null> {
        return this.getMount(mountId).resolvePath(pathStr);
    }

    public async resolveFile(mountId: string, pathId: string): Promise<{ mount: Mount; path: DrivePath }> {
        const mount = this.getMount(mountId);
        const path = await mount.getActivePath(pathId);
        return { mount, path };
    }

    public async getFolderContents(mountId: string, pathId: string): Promise<DrivePath[]> {
        const mount = this.getMount(mountId);
        const folder = await mount.getActivePath(pathId);
        if (!isContainerType(folder.type)) {
            throw new ApiError(404, 'Folder not found');
        }
        return mount.listFolder(pathId);
    }

    public async getChildByName(mountId: string, parentId: string, name: string): Promise<DrivePath | null> {
        return this.getMount(mountId).getChildByName(parentId, name);
    }

    public async breadCrumb(mountId: string, pathId: string): Promise<DrivePath[]> {
        return this.getMount(mountId).getBreadcrumb(pathId);
    }

    public async breadCrumbs(mountId: string, pathIds: readonly string[]): Promise<DrivePath[][]> {
        return this.getMount(mountId).getBreadcrumbs(pathIds);
    }

    public async downloadFile(mountId: string, pathId: string): Promise<StorageFile | null> {
        const mount = this.getMount(mountId);
        await mount.getActivePath(pathId);
        return mount.readFile(pathId);
    }

    public async readRange(mountId: string, pathId: string, start: number, end: number): Promise<StorageFile | null> {
        const mount = this.getMount(mountId);
        await mount.getActivePath(pathId);
        return mount.readRange(pathId, start, end);
    }

    // Everything of one type in every mount, plus what other owners shared with this one.
    public async getMimeTypeContents(mimeTypePrefix: string): Promise<DrivePath[]> {
        const own: DrivePath[] = [];
        for (const mount of this.mounts.values()) {
            own.push(...(await mount.getPathsByMimeType(mimeTypePrefix)));
        }
        return [...own, ...(await listSharedWithMe(this.sharedDb, this.owner, mimeTypePrefix))];
    }

    public async getMountMimeTypeContents(mountId: string, mimeTypePrefix: string): Promise<DrivePath[]> {
        return this.getMount(mountId).getPathsByMimeType(mimeTypePrefix);
    }

    // Owner-only, so SharedDrive has no wrapper.
    public search(opts: { q: string; limit: number }): FileHit[] {
        return mergeHits(
            this.getMounts().flatMap((mount) => mount.searchPaths(opts)),
            opts.limit,
        );
    }

    // ---- Changing the tree ----

    public async createFolder(mountId: string, parentId: string, folderName: string, user: User): Promise<DrivePath> {
        const mount = this.getMount(mountId);
        await this.personParent(mount, parentId, DRIVE_TYPE_FOLDER);
        const pathId = await mount.createFolder(parentId, folderName);
        const folder = await mount.getActivePath(pathId);
        const members = this.membersToTell(mountId, folder.id);
        this.emit(SSEventType.DRIVE_FOLDER_CREATED, folder, { members });
        await this.recordFileEvent(mountId, folder.id, user, { eventType: 'created' }, { burst: true, members });
        return folder;
    }

    // Creates an Eigen document, such as a doc or a chat: a container folder with its databases inside.
    public async create(
        mountId: string,
        parentId: string,
        name: string,
        type: EigenDocType,
        user: User,
    ): Promise<DrivePath> {
        const mount = this.getMount(mountId);
        await this.personParent(mount, parentId, type);

        // The name is checked before the extension goes on. Otherwise an empty name would pass as a
        // bare `.eigendoc` file.
        const safeName = withEigenExtension(validateName(name), type);
        const pathId = await mount.createFolder(parentId, safeName, type);
        // When the databases can't be set up, the row goes again, or it would take the name and fail every open. Nobody
        // has seen it, so mount.deletePath is enough, without Drive.deletePath's trash, sharing and SSE work.
        try {
            if (type === DRIVE_TYPE_CHAT) {
                await ChatRoom.create(this, mount, pathId);
                await seedCommentRow(this, mountId, pathId, parentId);
            } else {
                await CollabDocument.create(this, mount, pathId);
            }
        } catch (err) {
            await mount.deletePath(pathId).catch((rollbackErr) => {
                console.warn(`create rollback failed for ${pathId}:`, rollbackErr);
            });
            throw err;
        }
        const created = await mount.getActivePath(pathId);
        const members = this.membersToTell(mountId, created.id);
        this.emit(SSEventType.DRIVE_FILE_CREATED, created, { members });
        // Not a burst: a single new document gets its own notification.
        await this.recordFileEvent(mountId, created.id, user, { eventType: 'created' }, { members });
        return created;
    }

    // The folder a person's write adds a new child of type `adding` to, such as an upload or a copy.
    private async personParent(mount: Mount, parentId: string, adding: DrivePathType): Promise<DrivePath[]> {
        const chain = await this.folderChain(mount, parentId);
        refuseDocumentWrite(chain, adding);
        return chain;
    }

    // The chain down to a live folder that a write puts a path in. A file holds nothing, so it is not found either.
    private async folderChain(mount: Mount, folderId: string): Promise<DrivePath[]> {
        const crumbs = await mount.getBreadcrumb(folderId);
        const folder = crumbs.at(-1);
        if (!folder || folder.trashedAt || !isContainerType(folder.type)) {
            throw new ApiError(404, 'Parent folder not found');
        }
        return crumbs;
    }

    // The path a person's write changes, such as by a rename or new bytes.
    private async personPath(mount: Mount, pathId: string): Promise<ChangedPath> {
        const path = await mount.getActivePath(pathId);
        const chain = await mount.getBreadcrumb(pathId);
        refuseDocumentWrite(chain);
        return { path, chain };
    }

    public async uploadFiles(
        mountId: string,
        parentId: string,
        request: Request,
        maxSize: number,
        user: User,
    ): Promise<DrivePath[]> {
        const mount = this.getMount(mountId);
        const [document, folder] = (await this.personParent(mount, parentId, DRIVE_TYPE_FILE)).slice(-2);

        const streamed = await streamFilesToTemp(mount, request, maxSize);
        // Without the turn, a storage that answers at once would let every file run in one go, and nobody else gets
        // an answer meanwhile.
        const slots = new Semaphore(COMMITS_AT_ONCE);
        const settled = await Promise.allSettled(
            streamed.map((file) =>
                slots.run(() =>
                    commitFromTemp(this, mount, file.tempId, () =>
                        finalizeUpload(this, mount, {
                            parentId,
                            name: file.fileName,
                            mimeType: file.mimeType,
                            size: file.size,
                            hash: file.hash,
                            tempId: file.tempId,
                            user,
                        }),
                    ).finally(eventLoopTurn),
                ),
            ),
        );
        const landed = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
        // Watchers hear about the batch once. The notification is tagged on the folder, so the
        // last file stands for all of them.
        const last = landed.at(-1);
        if (last) {
            // A picture is named in its document before it lands, and the preview made meanwhile lacks it.
            if (isDocumentMediaFolder(document, folder)) {
                await this.touchUpdatedAt(mountId, document.id, new Date());
            }
            await this.fanOutUpload(mount, user, last);
        }

        const failed = settled.find((result) => result.status === 'rejected');
        if (failed) throw failed.reason;
        return landed;
    }

    public async createFileFromData(
        mountId: string,
        parentId: string,
        name: string,
        mimeType: string,
        data: FileBytes,
        user: User,
    ): Promise<DrivePath> {
        return this.createFile(mountId, parentId, name, mimeType, data, user, finalizeUpload);
    }

    // A WebDAV create, which keeps its name: a taken name is a 409, never a numbered name.
    public async createNamedFile(
        mountId: string,
        parentId: string,
        name: string,
        mimeType: string,
        data: FileBytes,
        user: User,
    ): Promise<DrivePath> {
        return this.createFile(mountId, parentId, name, mimeType, data, user, finalizeNamedUpload);
    }

    private async createFile(
        mountId: string,
        parentId: string,
        name: string,
        mimeType: string,
        data: FileBytes,
        user: User,
        finalize: typeof finalizeUpload,
    ): Promise<DrivePath> {
        const mount = this.getMount(mountId);
        await this.personParent(mount, parentId, DRIVE_TYPE_FILE);
        const tempId = crypto.randomUUID();
        const created = await commitFromTemp(this, mount, tempId, async () => {
            const { size, hash } = await writeTempWithHash(mount.getTempPath(tempId), data);
            return finalize(this, mount, { parentId, name, mimeType, size, hash, tempId, user });
        });
        await this.fanOutUpload(mount, user, created);
        return created;
    }

    private async fanOutUpload(mount: Mount, user: User, path: DrivePath): Promise<void> {
        await mount.history.fanOut({
            eventType: 'uploaded',
            actor: user,
            path,
            chainRootIds: [path.parentId],
            burst: true,
            details: { size: path.size },
            verifyAncestors: () => mount.getBreadcrumb(path.id),
        });
    }

    public async writeFileContent(
        mountId: string,
        pathId: string,
        data: FileBytes,
        { user, ifMatch, event = 'uploaded' }: ContentWriteOptions,
    ): Promise<ContentWriteResult> {
        const mount = this.getMount(mountId);
        const { path } = await this.personPath(mount, pathId);
        if (path.type !== DRIVE_TYPE_FILE) {
            throw new ApiError(404, 'File not found');
        }

        // The bytes go through a temp file, so a stream never sits in memory, and its size and hash come
        // from that one write. A content write never changes the name or the type of the file.
        const tempId = crypto.randomUUID();
        const committed = await commitFromTemp(this, mount, tempId, async () => {
            const { size, hash } = await writeTempWithHash(mount.getTempPath(tempId), data);
            return mount.writeFileFromTemp(pathId, tempId, size, hash, ifMatch);
        });

        // A save that a trash overtook still landed, so only a delete during or right after the write is a 404.
        const updated = await mount.getPath(pathId);
        if (!updated) throw new ApiError(404, 'Path not found');
        const members = this.membersToTell(mountId, pathId);
        this.emit(SSEventType.DRIVE_FILE_UPLOADED, updated, { members });
        await this.recordFileEvent(
            mountId,
            pathId,
            user,
            event === 'edited' ? { eventType: 'edited' } : { eventType: 'uploaded', details: { size: updated.size } },
            { members },
        );
        return { path: committed, etag: computeEtag(committed) };
    }

    public async updatePathDetails(mountId: string, pathId: string, details: DrivePathDetails): Promise<void> {
        const mount = this.getMount(mountId);
        await this.personPath(mount, pathId);
        await mount.updatePath(pathId, { details });
    }

    public async touchUpdatedAt(mountId: string, pathId: string, updatedAt: Date): Promise<void> {
        await this.getMount(mountId).updatePath(pathId, { updatedAt });
    }

    public async movePath(mountId: string, pathId: string, targetParentId: string, user: User): Promise<DrivePath> {
        const mount = this.getMount(mountId);
        const changed = await this.personPath(mount, pathId);
        if (targetParentId === changed.path.parentId) return changed.path;
        await this.personMoveTarget(mount, changed.path, targetParentId);
        return this.changePlace(mount, changed, { parentId: targetParentId }, user);
    }

    public async movePaths(
        mountId: string,
        ids: readonly string[],
        targetParentId: string,
        user: User,
    ): Promise<BulkResult> {
        return eachPath(this, mountId, ids, 'live', (id) => this.movePath(mountId, id, targetParentId, user));
    }

    public async renamePath(mountId: string, pathId: string, newName: string, user: User): Promise<void> {
        const mount = this.getMount(mountId);
        await this.changePlace(mount, await this.personPath(mount, pathId), { name: newName }, user);
    }

    // A WebDAV MOVE: a move, a rename or both in one write. What holds the name is replaced only once every check has
    // passed, and `checkedId` is the path the caller found there and checked, or null for a free name.
    public async movePathOver(
        mountId: string,
        pathId: string,
        destParentId: string,
        name: string,
        checkedId: string | null,
        user: User,
    ): Promise<DrivePath> {
        const mount = this.getMount(mountId);
        const changed = await this.personPath(mount, pathId);
        const { path } = changed;
        const target = await this.personMoveTarget(mount, path, destParentId);
        const safeName = validateName(name);
        // The row write checks both too, but only after the trash below.
        if (target.some((crumb) => crumb.id === pathId)) {
            throw new ApiError(409, 'Cannot move a folder into itself or its own descendant');
        }
        mount.assertLiveFolder(pathId, destParentId);
        const kept = await this.replaceOccupant(mount, destParentId, safeName, path, checkedId, user);
        if (kept) {
            // The bytes live on in the kept file, so the source goes for good, not to the trash.
            await this.removePath(mountId, pathId, (_, source) => deleteForGood(this, mount, source));
            return kept;
        }
        // A move to where the path already is keeps its URL, so its locks stay and nothing is written or told.
        if (destParentId === path.parentId && safeName === path.name) return path;
        const to = {
            ...(destParentId !== path.parentId && { parentId: destParentId }),
            ...(safeName !== path.name && { name: safeName }),
        };
        return this.changePlace(mount, changed, to, user);
    }

    // A move adds nothing new, so the path is checked as it would sit in its new folder: never inside a document.
    private async personMoveTarget(mount: Mount, path: DrivePath, targetParentId: string): Promise<DrivePath[]> {
        const chain = await this.folderChain(mount, targetParentId);
        refuseDocumentWrite([...chain, path]);
        return chain;
    }

    // The one row write behind a move, a rename or both, and what each tells open tabs, the history and watchers.
    private async changePlace(
        mount: Mount,
        { path, chain: oldChain }: ChangedPath,
        to: { parentId?: string; name?: string },
        user: User,
    ): Promise<DrivePath> {
        if (path.parentId === null) throw new ApiError(400, 'Cannot move or rename root folder');
        const oldParentId = path.parentId;
        const newParentId = to.parentId;
        // Whoever could see the path through its old folders, or watches one, hears that it left.
        const oldMembers = newParentId ? await this.membersToTellOf(mount, oldChain) : [];
        // A file's type follows its name: a new extension with a known type gives the file that type. Bun answers
        // octet-stream for a name it doesn't know, and then the type stays.
        const typeOf = (name: string) => cleanMediaType(Bun.file(name).type);
        const named = to.name !== undefined && path.type === DRIVE_TYPE_FILE ? typeOf(to.name) : UNKNOWN_TYPE;
        const retyped = named !== UNKNOWN_TYPE && named !== typeOf(path.name);
        const updated = await mount.updatePath(path.id, { ...to, ...(retyped && { mimeType: named }) });
        // A WebDAV client can't refresh or unlock a lock at the old URL, so each lock at or under the path would hold
        // the home until it expires.
        this.lockManager.releaseAllForPaths(this.lockedAtOrUnder(mount, path.id));
        if (retyped) {
            // The thumbnail and the search text depend on the type, so both are made again, as after an overwrite. The
            // thumbnail job downloads the bytes itself, so the rename never waits for them.
            const tempId = crypto.randomUUID();
            thumbnailInBackground(this, mount, updated, tempId, () => mount.downloadToTemp(path.id, tempId));
            mount.markContentDirty(path.id);
        }
        // Read after the write, as a move of a folder above it may have changed the chain meanwhile.
        const newChain = mount.getBreadcrumb(path.id);
        const members = newChain.then((crumbs) => this.membersToTellOf(mount, crumbs));
        if (newParentId) {
            this.emit(SSEventType.DRIVE_PATH_MOVED, updated, {
                oldParentId,
                members: members.then((reached) => [...oldMembers, ...reached]),
            });
            // The move walks two parent chains, so it records and fans out here instead of in recordFileEvent.
            const details = { oldParentId, newParentId };
            mount.history.record({ pathId: path.id, eventType: 'moved', actor: user, details });
            await mount.history.fanOut({
                eventType: 'moved',
                actor: user,
                path: updated,
                chainRootIds: [oldParentId, newParentId],
                details,
                verifyAncestors: [...oldChain, ...(await newChain)],
            });
            this.broadcastHistoryUpdated(mount.id, updated, members);
        }
        if (to.name !== undefined) {
            this.emit(SSEventType.DRIVE_PATH_RENAMED, updated, { members });
            const details = { oldName: path.name, newName: updated.name };
            await this.recordFileEvent(mount.id, path.id, user, { eventType: 'renamed', details }, { members });
        }
        return updated;
    }

    // Copies each path into a folder of any mount or drive the user may write, under a free name.
    public async copyPaths(
        mountId: string,
        ids: readonly string[],
        to: CopyTarget,
        user: User,
        checkOf?: (id: string) => Promise<CheckCopy | undefined>,
    ): Promise<DriveCopyResult> {
        const source = this.getMount(mountId);
        const copies: DrivePath[] = [];
        const budget: CopyBudget = { spent: 0 };
        const { failed } = await eachPath(this, mountId, ids, false, async (id) => {
            const check = await checkOf?.(id);
            const src = await source.getActivePath(id);
            copies.push(await to.drive.receiveCopy(to.mountId, to.parentId, source, src, user, check, budget));
        });
        return { failed, copies };
    }

    // A WebDAV COPY with Overwrite: T, into this mount under exactly this name. What holds the name is replaced only
    // once every check has passed, and `checkedId` is as for movePathOver.
    public async copyPathOver(
        mountId: string,
        srcPathId: string,
        destParentId: string,
        name: string,
        checkedId: string | null,
        user: User,
        check?: CheckCopy,
    ): Promise<DrivePath> {
        const mount = this.getMount(mountId);
        const safeName = validateName(name);
        const src = await mount.getActivePath(srcPathId);
        const tree = await this.checkedCopyTree(mount, src, mount, destParentId, check, { spent: 0 });
        const kept = await this.replaceOccupant(mount, destParentId, safeName, src, checkedId, user);
        return kept ?? this.writeCopy(mount, destParentId, safeName, tree, mount, user);
    }

    // Copies `src`, a path of a mount of this drive or of another one, into a folder of this drive under a free name.
    public async receiveCopy(
        mountId: string,
        destParentId: string,
        source: Mount,
        src: DrivePath,
        user: User,
        check: CheckCopy | undefined,
        budget: CopyBudget,
    ): Promise<DrivePath> {
        const mount = this.getMount(mountId);
        return this.withHomeHeld(async () => {
            const tree = await this.checkedCopyTree(source, src, mount, destParentId, check, budget);
            const copy = await withFreeName(folderIn(mount, destParentId), cleanName(src.name), (freeName) =>
                this.writeCopy(mount, destParentId, freeName, tree, source, user),
            );
            budget.spent += copySize(tree);
            return copy;
        });
    }

    // Lists what a copy of `src` writes into a folder of `target`, a mount of this drive. Everything that can refuse
    // the copy is checked here, before a byte is written, and the folder before the listing flushes any document.
    private async checkedCopyTree(
        source: Mount,
        src: DrivePath,
        target: Mount,
        parentId: string,
        check: CheckCopy | undefined,
        budget: CopyBudget,
    ): Promise<CopyTree> {
        // The copy writes the parts of each document it brings, so the document rule is checked on its folder alone.
        const chain = await this.personParent(target, parentId, src.type);
        // RFC 4918 asks for a 409 for a folder copied into itself.
        if (source === target && chain.some((crumb) => crumb.id === src.id)) {
            throw new ApiError(409, 'Cannot copy a folder into itself or its own descendant');
        }
        // The copy writes exactly what this lists, so it never copies its own output. Every copy has to fit what its
        // request has left of the target's free space, and a single file also the per-file upload cap, as an upload.
        const tree = await source.listCopy(src);
        await check?.(tree);
        if (!isContainerType(src.type)) enforceMaxUploadSize(src.size);
        budget.room ??= await getMountRoom(this.owner.id, target.id);
        if (budget.spent + copySize(tree) > budget.room) throw insufficientStorage();
        return tree;
    }

    // Replaces what holds the name with `path`, the one being moved or copied. A file under a file is kept and
    // returned, with the bytes of `path` written as an upload over it. Anything else goes to the trash.
    private async replaceOccupant(
        mount: Mount,
        parentId: string,
        name: string,
        path: DrivePath,
        checkedId: string | null,
        user: User,
    ): Promise<DrivePath | null> {
        const occupant = await mount.getChildByName(parentId, name);
        if (!occupant || occupant.id === path.id) return null;
        if (occupant.id !== checkedId) throw nameTakenError(occupant.name);
        if (path.type === DRIVE_TYPE_FILE && occupant.type === DRIVE_TYPE_FILE) {
            const bytes = await mount.readFile(path.id);
            if (!bytes) throw storageGone();
            return (await this.writeFileContent(mount.id, occupant.id, bytes, { user })).path;
        }
        if ((await mount.getBreadcrumb(path.id)).some((crumb) => crumb.id === occupant.id)) {
            throw new ApiError(409, 'Cannot replace a folder with a path inside it');
        }
        await this.deletePath(mount.id, occupant.id, user);
        return null;
    }

    private async writeCopy(
        mount: Mount,
        destParentId: string,
        name: string,
        tree: CopyTree,
        source: Mount,
        user: User,
    ): Promise<DrivePath> {
        const copy = await mount.copyPath(
            source,
            tree,
            destParentId,
            name,
            (pathId, createdIds) =>
                this.removePath(mount.id, pathId, (_, item) => deleteFailedCopy(this, mount, item, createdIds, user)),
            user,
        );
        await sweepCopy(this, mount, copy);
        const copied = copy.path;
        // The copy shows once, when it is whole. Only its top fans out too: everything under it is new, so nobody
        // watches it yet.
        const chain = mount.getBreadcrumb(copied.id);
        const members = chain.then((crumbs) => this.membersToTellOf(mount, crumbs));
        this.emit(
            isContainerType(copied.type) ? SSEventType.DRIVE_FOLDER_CREATED : SSEventType.DRIVE_FILE_CREATED,
            copied,
            { members },
        );
        await mount.history.fanOut({
            eventType: 'copied',
            actor: user,
            path: copied,
            chainRootIds: [destParentId],
            burst: true,
            verifyAncestors: await chain,
        });
        this.broadcastHistoryUpdated(mount.id, copied, members);
        return copied;
    }

    // ---- Trash ----

    // The trash runs in the path's ACL chain. An ACL change that started first lands first, and the
    // trash then takes it away with the rest. One that comes after finds the path in the trash.
    public async deletePath(mountId: string, pathId: string, user: User): Promise<void> {
        const mount = this.getMount(mountId);
        const path = await mount.getActivePath(pathId);
        const chain = await mount.getBreadcrumb(pathId);
        // A failed send leaves its files in the chat with no message, so there the document rule lets go of them.
        const chat = chatOfMediaFile(chain);
        const unnamed = chat !== null && !(await (await this.getChat(mountId, chat.id)).namesFile(path.name));
        if (!unnamed) refuseDocumentWrite(chain);
        return this.removePath(mountId, pathId, (_, item) =>
            unnamed ? deleteForGood(this, mount, item) : deletePath(this, mount, item, user),
        );
    }

    public async deletePaths(mountId: string, ids: readonly string[], user: User): Promise<BulkResult> {
        return eachPath(this, mountId, ids, 'live', (id) => this.deletePath(mountId, id, user));
    }

    private async removePath(
        mountId: string,
        pathId: string,
        remove: (mount: Mount, item: DrivePath) => Promise<void>,
    ): Promise<void> {
        const mount = this.getMount(mountId);
        return this.runInOrder(`acl:${mountId}:${pathId}`, async () => {
            const item = await mount.getActivePath(pathId);
            if (item.parentId === null) throw new ApiError(400, 'Cannot trash root folder');
            // Read before, for a delete for good, whose rows are gone after; and after, for a lock taken meanwhile.
            const locked = this.lockedAtOrUnder(mount, item.id);
            await remove(mount, item);
            this.lockManager.releaseAllForPaths([...locked, ...this.lockedAtOrUnder(mount, item.id)]);
        });
    }

    public async restorePath(mountId: string, pathId: string, user: User): Promise<void> {
        const mount = this.getMount(mountId);
        const item = await mount.getPath(pathId);
        if (!item?.trashedAt) throw new ApiError(404, 'Trashed item not found');
        await restorePath(this, mount, pathId, user);
    }

    public async restorePaths(mountId: string, ids: readonly string[], user: User): Promise<BulkResult> {
        return eachPath(this, mountId, ids, 'trashed', (id) => this.restorePath(mountId, id, user));
    }

    public async listTrash(mountId: string): Promise<DrivePath[]> {
        return this.getMount(mountId).listTrash();
    }

    public async permanentlyDelete(mountId: string, pathId: string, user: User): Promise<void> {
        const mount = this.getMount(mountId);
        await mount.removeObjects(await this.deleteTrashed(mount, pathId, user));
    }

    // Each item goes under its own lock with its own events, while the objects wait to go a request's worth at a time.
    // When removeObjects throws, the item waiting on it and every later one fail and stay in the trash.
    public async permanentlyDeletePaths(mountId: string, ids: readonly string[], user: User): Promise<BulkResult> {
        const mount = this.getMount(mountId);
        const held: RemovedFile[] = [];
        let flushed = Promise.resolve();
        return this.withHomeHeld(async () => {
            const result = await eachPath(this, mountId, ids, 'trashed', async (id) => {
                if (held.length >= REMOVE_OBJECTS_BATCH) flushed = mount.removeObjects(held.splice(0));
                await flushed;
                for (const file of await this.deleteTrashed(mount, id, user)) held.push(file);
            });
            // Every row is gone by now, and removeObjects logs each key it kept, so the selection answers as deleted.
            await mount.removeObjects(held).catch(() => {});
            return result;
        });
    }

    // A failed item stays in the trash and the rest still goes, so the call fails afterwards, with the first reason.
    public async emptyTrash(mountId: string, user: User): Promise<void> {
        const ids = (await this.listTrash(mountId)).map((item) => item.id);
        const [failure] = (await this.permanentlyDeletePaths(mountId, ids, user)).failed;
        if (failure) throw new ApiError(500, failure.message);
    }

    // The rows of a trashed item, with its events; the objects of its files are the caller's to remove.
    private async deleteTrashed(mount: Mount, pathId: string, user: User): Promise<RemovedFile[]> {
        const item = await mount.getPath(pathId);
        const removed = item?.trashedAt ? await permanentlyDelete(this, mount, item, user) : null;
        if (!removed) throw new ApiError(404, 'Trashed item not found');
        return removed;
    }

    // ---- WebDAV locks ----

    // A depth-infinity WebDAV lock on any folder above a path covers it, so every lock check reads these.
    public async ancestorIds(mountId: string, pathId: string): Promise<string[]> {
        const crumbs = await this.getMount(mountId).getBreadcrumb(pathId);
        return crumbs.slice(0, -1).map((crumb) => crumb.id);
    }

    // The locked paths below the path, not the path itself. A WebDAV LOCK on a folder, and a write that takes one
    // along, reaches their locks.
    public async lockedIdsUnder(mountId: string, pathId: string): Promise<string[]> {
        return this.lockedAtOrUnder(this.getMount(mountId), pathId).filter((id) => id !== pathId);
    }

    private lockedAtOrUnder(mount: Mount, pathId: string): string[] {
        return mount.idsAtOrUnder(pathId, [...this.lockManager.locksByPath().keys()]);
    }

    // ---- Access and sharing ----

    public async canRead(mountId: string, pathId: string, user: User, memberships?: Memberships): Promise<boolean> {
        const ancestors = await this.getMount(mountId).getBreadcrumb(pathId);
        if (ancestors.length === 0) return false;
        const caller = callerOf(user, memberships ?? (await getMemberships(user.id)));
        return canReadFromAncestors(ancestors, caller, this.publicLinks);
    }

    public async canWrite(mountId: string, pathId: string, user: User, memberships?: Memberships): Promise<boolean> {
        const ancestors = await this.getMount(mountId).getBreadcrumb(pathId);
        if (ancestors.length === 0) return false;
        return canWriteFromAncestors(ancestors, callerOf(user, memberships ?? (await getMemberships(user.id))));
    }

    // One read of the chain and the memberships answers everything a route asks about one reader of a path.
    public async readerAccess(mountId: string, pathId: string, user: User): Promise<ReaderAccess> {
        const [chain, memberships] = await Promise.all([
            this.getMount(mountId).getBreadcrumb(pathId),
            getMemberships(user.id),
        ]);
        return readerAccess(chain, callerOf(user, memberships), this.publicLinks);
    }

    // Merged onto the ACL as it is now, one change per path at a time, or the later write would drop the other's
    // entries. A path in the trash keeps its ACL as it is, because the restore shares it again.
    public async updateACLDelta(
        mountId: string,
        pathId: string,
        delta: DriveACLDelta,
        actor?: User | null,
        options?: ACLPropagationOptions,
    ): Promise<void> {
        const { visibility, visibilityExpiresAt, sharingRestricted } = delta;
        return this.runInOrder(`acl:${mountId}:${pathId}`, async () => {
            const mount = this.getMount(mountId);
            const item = await mount.getActivePath(pathId);
            if (item.parentId === null) {
                throw new ApiError(403, 'Cannot update ACL for root folder');
            }
            const ancestors = await mount.getBreadcrumb(pathId);
            // Only the whole document is shared. A grant already stored on a part can still be taken away.
            const grants = !!delta.add?.length || (visibility !== undefined && visibility !== 'private');
            if (grants && isInsideDocument(ancestors)) {
                throw new ApiError(400, 'Share the document itself, not a part of it');
            }
            // A path that has the link already keeps it, so sending it again while links are off changes nothing.
            if (visibility === 'link' && item.visibility !== 'link') {
                if (!this.publicLinks) {
                    throw new ApiError(403, 'Public links are turned off on this server');
                }
                if (!canHaveLink(item.type)) {
                    throw new ApiError(400, 'This item cannot have a public link');
                }
            }
            if (visibility === undefined && visibilityExpiresAt !== undefined) {
                throw new ApiError(400, 'An end date needs its general access');
            }
            if (visibilityExpiresAt && visibility === 'private') {
                throw new ApiError(400, 'Restricted access has no end date');
            }
            if (visibilityExpiresAt && visibilityExpiresAt <= new Date()) {
                throw new ApiError(400, 'The end date must be in the future');
            }

            // The owner, a person or a team, has full access without an entry. Every other share is stored, also one a
            // folder above grants already, since that folder's sharing can end.
            const shares = (await mergeACLDelta(item.acl, delta)).filter((entry) => entry.id !== item.ownerId);
            const newACL = shares.length > 0 ? shares : null;
            const oldACL = item.acl;
            const updatedItem = await mount.updatePath(pathId, {
                acl: newACL,
                ...(visibility !== undefined && { visibility, visibilityExpiresAt: visibilityExpiresAt ?? null }),
                ...(sharingRestricted !== undefined && { sharingRestricted }),
            });
            const members = this.membersToTell(mountId, pathId);
            this.emit(SSEventType.DRIVE_ACL_UPDATED, updatedItem, { members });
            if (actor) {
                const details = sharingChange(item, updatedItem);
                if (details) {
                    await this.recordFileEvent(
                        mountId,
                        pathId,
                        actor,
                        { eventType: 'acl-changed', details },
                        { members },
                    );
                }
            }
            // The homes of the people it is shared with hear last, as that reaches other homes.
            await propagateSharedPathChange(updatedItem, oldACL, newACL, actor ?? null, options);
        });
    }

    // Every user who can reach the path, through its own ACL or a folder above it. A team in an
    // ACL counts as all of its members.
    public async getEffectiveMembers(mountId: string, pathId: string): Promise<EffectiveMember[]> {
        const crumbs = await this.getMount(mountId).getBreadcrumb(pathId);
        if (crumbs.length === 0) throw new ApiError(404, 'Path not found');
        return membersFromCrumbs(this.owner, crumbs);
    }

    public async membersToTell(mountId: string, pathId: string): Promise<string[]> {
        const mount = this.getMount(mountId);
        return this.membersToTellOf(mount, await mount.getBreadcrumb(pathId));
    }

    // The members besides the owner who hear of a change to the last crumb. A folder's change reaches the sharees below
    // it too, as their Shared with me shows those paths; an unshared path in a user's home costs no account lookup.
    public async membersToTellOf(mount: Mount, crumbs: readonly DrivePath[]): Promise<string[]> {
        const path = crumbs.at(-1);
        const sharedBelow = path?.type === DRIVE_TYPE_FOLDER ? await mount.getPathsWithACL(path.id) : [];
        const reached = [...crumbs, ...sharedBelow.filter((below) => !below.trashedAt)];
        const shared =
            parseOwnerId(this.owner.id).type === 'team' ||
            (!isTrashedChain(crumbs) && reached.some((crumb) => crumb.acl?.length));
        return shared ? loadedReaders(this.owner.id, readersFromCrumbs(this.owner, reached)) : [];
    }

    public async checkAccessForEmails(
        mountId: string,
        pathId: string,
        emails: readonly string[],
    ): Promise<DriveAccessCheckResult> {
        return checkAccessForEmails(this.owner, this.getMount(mountId), pathId, emails, this.publicLinks);
    }

    public async emailCollaborators(
        mountId: string,
        pathId: string,
        subject: string | null,
        message: string,
        sendCopyToSelf: boolean,
        sender: User,
    ): Promise<{ failedRecipients: string[] }> {
        return emailCollaborators(this, mountId, pathId, subject, message, sendCopyToSelf, sender);
    }

    // The document at or above the path, or null when there is none, such as for a chat on its own.
    public async findContainerPath(mountId: string, pathId: string): Promise<DrivePath | null> {
        return findContainerFromAncestors(await this.getMount(mountId).getBreadcrumb(pathId));
    }

    public async inviteToChat(
        mountId: string,
        chatId: string,
        member: string,
        actor: User,
        checkedTarget?: DrivePath,
    ): Promise<InviteResult> {
        return inviteToChat(this, mountId, chatId, member, actor, checkedTarget);
    }

    // The paths of this owner whose own ACL lets the user read them, directly or through a team. Trashed paths are
    // included, because a restore pushes nothing: a pointer to one stays out of Shared with me until then.
    public async getAllSharedWith(user: User): Promise<DrivePath[]> {
        const caller = callerOf(user, await getMemberships(user.id));
        const shared = await Promise.all(this.getMounts().map((mount) => mount.getPathsWithACL()));
        return shared.flat().filter((path) => aclGrants(path.acl, caller, 'read'));
    }

    // What a person or a General access in force shares now. Only the owner may see this list, so SharedDrive has no
    // wrapper for it.
    public async getSharedPathsByMe(): Promise<DrivePath[]> {
        const shared = await Promise.all(this.getMounts().map((mount) => mount.getSharedPaths()));
        const { publicLinks } = this;
        return shared.flat().filter((path) => path.acl?.length || grantsPublicRead(path.visibility, publicLinks));
    }

    // What other owners shared with this one, each path read from its owner. The list is this owner's own state, so
    // SharedDrive has no wrapper for it.
    public async getSharedPathsWithMe(): Promise<DrivePath[]> {
        return listSharedWithMe(this.sharedDb, this.owner);
    }

    public async getSharedOwnerIds(): Promise<string[]> {
        return listSharedOwnerIds(this.sharedDb);
    }

    // Another owner changed the sharing of one of their paths, and this home adds or removes its row for it.
    public async receiveSharedPathChange(
        path: DrivePath,
        newACL: DriveACL[] | null,
        actor?: Reference,
        actorName?: string,
    ): Promise<void> {
        return receiveSharedPathChange(this.sharedDb, this.home, path, newACL, actor, actorName);
    }

    // ---- Recent ----

    public touchRecent(ownerId: string, mountId: string, pathId: string): void {
        touchRecent(this.sharedDb, ownerId, mountId, pathId);
    }

    // This home's own rows, newest first. Only its user reads them, so SharedDrive has no wrapper for it.
    public listRecent(): RecentRow[] {
        return listRecent(this.sharedDb);
    }

    // The paths of this owner that another home's rows name and the user may still read. It deletes no row, as a failed
    // read looks like a deleted file.
    public async getVisiblePaths(
        user: User,
        memberships: Memberships,
        rows: readonly DrivePathRef[],
        mimeTypePrefix: string,
    ): Promise<DrivePath[]> {
        const found: DrivePath[] = [];
        const caller = callerOf(user, memberships);
        for (const [mountId, mountRows] of Map.groupBy(rows, (row) => row.mountId)) {
            const mount = this.mounts.get(mountId);
            if (!mount) continue;
            const chains = await mount.getBreadcrumbs(mountRows.map((row) => row.pathId));
            for (const chain of chains) {
                const path = chain.at(-1);
                if (!path || path.parentId === null || !path.mimeType.startsWith(mimeTypePrefix)) continue;
                if (isTrashedChain(chain) || isInsideDocument(chain)) continue;
                if (!canReadFromAncestors(chain, caller, this.publicLinks)) continue;
                found.push(path);
            }
        }
        return found;
    }

    // ---- Chats and comments ----

    public async getChat(mountId: string, chatId: string): Promise<ChatRoom> {
        const path = await this.getMount(mountId).getActivePath(chatId);
        if (path.type !== DRIVE_TYPE_CHAT) {
            throw new ApiError(404, 'Chat not found');
        }
        return ChatRoom.open(this, this.home, path);
    }

    // Owner-only, so SharedDrive has no wrapper.
    public async ensureChatsFolder(mountId: string, user: User): Promise<string> {
        return ensureChatsFolder(this, mountId, user);
    }

    public async assignComment(
        mountId: string,
        pathId: string,
        chatName: string,
        assignee: string | null,
        user: User,
        title?: string,
    ): Promise<void> {
        return assignComment(this, this.owner.id, mountId, pathId, chatName, assignee, user, title);
    }

    public async setCommentStatus(
        mountId: string,
        pathId: string,
        chatName: string,
        status: 'resolved' | 'open',
        user: User,
        title?: string,
    ): Promise<void> {
        return setCommentStatus(this, this.owner.id, mountId, pathId, chatName, status, user, title);
    }

    // ---- Collab documents and versions ----

    public async getCollabDocument(mountId: string, pathId: string): Promise<CollabDocument> {
        return this.documents.get(this, this.getMount(mountId), pathId);
    }

    public hasCollabDocument(mountId: string, pathId: string): boolean {
        return this.documents.has(mountId, pathId);
    }

    public openCollabPathIds(mountId: string): string[] {
        return this.documents.openPathIds(mountId);
    }

    public async closeCollabDocument(
        mountId: string,
        pathId: string,
        opts?: { skipFinalSnapshot?: boolean },
    ): Promise<void> {
        return this.documents.close(this.getMount(mountId), pathId, opts);
    }

    public async saveVersion(mountId: string, containerId: string): Promise<Snapshot> {
        return saveVersion(this.getMount(mountId), containerId);
    }

    public async listVersions(mountId: string, containerId: string): Promise<Snapshot[]> {
        return listVersions(this.getMount(mountId), containerId);
    }

    // Delete history. The media and threads that only the versions named go at once, even while the document is open,
    // and so do the files nothing ever named, such as an abandoned upload.
    public async deleteVersions(mountId: string, containerId: string, user: User): Promise<void> {
        const mount = this.getMount(mountId);
        const container = await mount.getActivePath(containerId);
        if (!isDocumentType(container.type)) throw new ApiError(400, 'Only a document has versions');
        await deleteVersions(mount, containerId);
        await sweepDocument(this, mount, container, SWEEP_GRACE_MS);
        await this.recordFileEvent(mountId, containerId, user, { eventType: 'versions-deleted' });
    }

    public async restoreContainer(
        mountId: string,
        containerId: string,
        snapshotName: string,
        user: User,
    ): Promise<void> {
        const mount = this.getMount(mountId);
        const container = await mount.getActivePath(containerId);
        await restoreContainer(this, mount, container, snapshotName);
        await this.recordFileEvent(mountId, containerId, user, {
            eventType: 'version-restored',
            details: { versionName: snapshotName },
        });
    }

    // ---- File history and watches ----

    public async getFileHistory(mountId: string, pathId: string, opts?: { limit?: number }): Promise<FileEvent[]> {
        return this.getMount(mountId).history.list(pathId, opts);
    }

    // Writes the history row of a change to a live path and tells its watchers. A move or a trash must also reach the
    // folders the path left, and a copy gets its row from the mount.
    public async recordFileEvent(
        mountId: string,
        pathId: string,
        actor: User,
        event: FileEventRecord,
        opts?: {
            notified?: ReadonlySet<Reference>;
            dedupeWindowMs?: number;
            burst?: boolean;
            members?: Promise<readonly string[]>;
        },
    ): Promise<void> {
        const mount = this.getMount(mountId);
        const path = await mount.getPath(pathId);
        if (!path || path.trashedAt) return;
        mount.history.record({ pathId, actor, ...event }, { dedupeWindowMs: opts?.dedupeWindowMs });
        await mount.history.fanOut({
            eventType: event.eventType,
            actor,
            path,
            chainRootIds: [path.parentId],
            burst: opts?.burst,
            notified: opts?.notified,
            details: event.details,
            verifyAncestors: () => mount.getBreadcrumb(pathId),
        });
        this.broadcastHistoryUpdated(mountId, path, opts?.members);
    }

    public async recordClientFileEvent(
        mountId: string,
        pathId: string,
        user: User,
        event: ClientFileEventRecord,
    ): Promise<void> {
        await this.recordFileEvent(mountId, pathId, user, event, { dedupeWindowMs: 30_000 });
    }

    // Refreshes the open Activity panels of the owner and of everyone the path is shared with. Nobody
    // waits for it, so a failed broadcast never fails or slows the change itself.
    private broadcastHistoryUpdated(
        mountId: string,
        path: DrivePath,
        members: Promise<readonly string[]> = this.membersToTell(mountId, path.id),
    ): void {
        broadcastFileHistoryUpdated(this.owner.id, path, members).catch(() => {});
    }

    public async watchPath(mountId: string, pathId: string, user: User): Promise<void> {
        const mount = this.getMount(mountId);
        await mount.getActivePath(pathId);
        mount.history.addWatcher(pathId, user.id);
    }

    public async unwatchPath(mountId: string, pathId: string, user: User): Promise<void> {
        this.getMount(mountId).history.removeWatcher(pathId, user.id);
    }

    public async getWatchStatus(mountId: string, pathId: string, user: User): Promise<PathWatchStatus> {
        return this.getMount(mountId).history.getWatchStatus(pathId, user.id);
    }

    // A revoked share keeps its watch rows, so the paths the user can no longer read drop out here.
    public async getWatches(user: User): Promise<DrivePath[]> {
        const caller = callerOf(user, await getMemberships(user.id));
        const watched: DrivePath[] = [];
        for (const mount of this.mounts.values()) {
            // Each breadcrumb ends in the watched path. A path that no longer exists has an empty one.
            for (const ancestors of await mount.getBreadcrumbs(mount.history.listWatchedPathIds(user.id))) {
                if (canReadFromAncestors(ancestors, caller, this.publicLinks)) {
                    watched.push(...ancestors.slice(-1));
                }
            }
        }
        return watched;
    }

    // ---- Document databases ----

    // Writes a document's open databases to storage, so a byte copy of the container gets its latest state.
    public async flushContainerDb(mountId: string, containerId: string): Promise<void> {
        await this.getMount(mountId).flushContainerDb(containerId);
    }

    // Runs fn with the database open, such as a chat room's data.db for one request. It closes after
    // a few idle minutes.
    public async withDatabase<S extends SchemaType, T>(
        mountId: string,
        config: DatabaseConfig<S>,
        pathId: string,
        fn: (db: ManagedDatabase<S>) => Promise<T>,
    ): Promise<T> {
        return this.getMount(mountId).withDatabase(config, pathId, fn);
    }

    // An open collab document holds its data.db for as long as it is open.
    public async holdDatabase<S extends SchemaType>(
        mountId: string,
        config: DatabaseConfig<S>,
        pathId: string,
    ): Promise<DatabaseHold<S>> {
        return this.getMount(mountId).holdDatabase(config, pathId);
    }

    // Creates the database files of a new document, such as its data.db and comments.db. When one fails, the rows
    // created so far are removed again, or they would take their names and fail every open.
    public async provisionManagedDbs(
        mountId: string,
        parentId: string,
        dbs: ReadonlyArray<{ name: string; config: DatabaseConfig<SchemaType> }>,
    ): Promise<string[]> {
        const mount = this.getMount(mountId);
        const createdIds: string[] = [];
        try {
            for (const { name, config } of dbs) {
                const pathId = await mount.touchFile(parentId, name, 'application/x-sqlite3');
                createdIds.push(pathId);
                await mount.createDatabase(config, pathId);
            }
            return createdIds;
        } catch (err) {
            for (const pathId of createdIds) {
                await mount.deletePath(pathId).catch((rollbackErr) => {
                    console.warn(`provisionManagedDbs rollback failed for ${pathId}:`, rollbackErr);
                });
            }
            throw err;
        }
    }

    // ---- Open tabs ----

    // Tells the open tabs of everyone who can read the path that it changed. A change that takes the path away from
    // some, such as a trash, passes the members it read before, so they still hear that it left.
    public emit(
        type: SSEventDrive['type'],
        path: DrivePath,
        options: { oldParentId?: string | null; members?: readonly string[] | Promise<readonly string[]> } = {},
    ): void {
        broadcastToOwnerAndMembers(
            this.owner.id,
            options.members ?? this.membersToTell(path.mountId, path.id),
            buildDriveEvent(type, path, options.oldParentId),
        ).catch(() => {});
    }

    // ---- One change at a time ----

    // Runs fn after every earlier call with the same key has finished.
    private async runInOrder<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const run = (this.chains.get(key) ?? Promise.resolve()).then(fn);
        // The chain keeps a copy that never fails, so one refused change doesn't stop the next one.
        // The caller still gets the real error from run.
        const tail = run.then(
            () => {},
            () => {},
        );
        this.chains.set(key, tail);
        tail.then(() => {
            if (this.chains.get(key) === tail) this.chains.delete(key);
        });
        return run;
    }
}
