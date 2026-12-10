// A Mount is one storage root of a Drive, such as a user's default drive or one team drive. Its
// metadata.db holds the tree of files and folders, and a storage backend holds the bytes, such as name
// paths on local disk or objects in an S3 bucket. Drive calls it for every file read and change, and a
// backup opens one to read a mount the home does not serve. Some of its work lives in sibling modules,
// such as trash, copy, search, sizes, temp files, the locks and the document databases.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { isSearchableTextFile } from '@workspace/lib/constants';
import { CHATS_FOLDER_NAME } from '@workspace/lib/types/chat';
import type { DriveContainerType, DrivePath } from '@workspace/lib/types/drive';
import {
    DRIVE_MIME_FOLDER,
    DRIVE_TYPE_FOLDER,
    EIGEN_DOC_TYPE_INFO,
    EIGEN_DOC_TYPES,
    isContainerType,
} from '@workspace/lib/types/drive';
import type { MountConfig, MountInfo } from '@workspace/lib/types/mount';
import { parseOwnerId } from '@workspace/lib/types/owner';
import { CONTROL_CHARS } from '@workspace/lib/validation';
import { and, eq, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { PATHS } from '../config/paths';
import { getServerSettings } from '../config/server-settings';
import type { DatabaseConfig, Tx as DatabaseTx, ManagedDatabase, SchemaType } from '../core';
import { ApiError, computeEtag, inChunks, matchesIfMatch, StaleWriteError } from '../core';
import { FileHistory } from '../drive/history';
import { deleteThumbnail } from '../shared/thumbnails';
import type { StorageBackend, StorageFile } from '../storage';
import { DELETES_IN_FLIGHT, readStorageFile } from '../storage';
import type { User } from '../user';
import type { ContentExtractor } from './content-reindex-queue';
import { ContentReindexQueue } from './content-reindex-queue';
import type { Copied, CopyTree, DiscardCopy } from './copy';
import * as copy from './copy';
import { MOUNT_DB_CONFIG } from './db-config';
import type { DatabaseHold, DocumentDbSlot } from './document-db';
import * as documentDb from './document-db';
import {
    ancestorIds,
    buildUploadDestinationKey,
    claimDiskKey,
    createMountStorage,
    descendantIds,
    nameTakenError,
    renameThenWriteRow,
    rethrowPathWriteError,
} from './helpers';
import type { FolderLocks } from './locks';
import { folderLocks } from './locks';
import { buildStorageKey, MAX_FOLDER_DEPTH, TRASH_DIR, validateName } from './names';
import type * as schema from './schema';
import { oldSheets, paths } from './schema';
import * as searchIndex from './search-index';
import * as sizes from './sizes';
import * as tempFiles from './temp-files';
import * as trash from './trash';
import { UploadQueue } from './upload-queue';

type Tx = DatabaseTx<typeof schema>;

const HIGHEST_CHAR = String.fromCodePoint(0x10ffff);

// What a delete of a file's bytes needs of its row. `file` is the storage key, which on `local` is the name path.
type RemovedFile = Pick<typeof paths.$inferSelect, 'id' | 'file' | 'thumbnail'>;

// The objects a run of deletes for good holds back, such as an emptied trash's, to send them a chunk a request, and
// the error that stopped the run.
export type ObjectBatch = { files: RemovedFile[]; error?: unknown };

// A chunk of a batch is one DeleteObjects request on `s3`, which takes at most a thousand keys.
const OBJECT_CHUNK = 1000;

export class Mount {
    public readonly id: string;
    public readonly ownerId: string;
    public readonly config: MountConfig;
    public readonly storage: StorageBackend;
    public readonly db: BunSQLiteDatabase<typeof schema>;
    public readonly history: FileHistory;

    // The open document databases by path id. A slot also queues the opens and closes of its path.
    public readonly documentDbs = new Map<string, DocumentDbSlot>();
    // Set once by closeAllDatabases. From then on every document database open is refused.
    public closing = false;

    // Only an s3 mount has an upload queue. It takes staged copies, such as document databases, to the
    // bucket in the background.
    public readonly uploadQueue?: UploadQueue;
    // Only a mount given a content extractor has one, which keeps the document loaders out of this module's imports.
    public readonly reindexQueue?: ContentReindexQueue;

    // Aborted at teardown, so no close or Home shutdown waits on a download, an extraction read or the
    // rest of a long background job.
    public readonly downloads = new AbortController();

    private readonly baseDir: string;
    private readonly locks: FolderLocks;
    private readonly background = new Set<Promise<void>>();

    // `holdHome` holds the Home open while the upload queue has a PUT on the wire. A mount that no Home serves, such
    // as a backup's read of a disabled mount, has none.
    public constructor(
        ownerId: string,
        baseDir: string,
        config: MountConfig,
        db: BunSQLiteDatabase<typeof schema>,
        storage: StorageBackend,
        extractContent?: ContentExtractor,
        holdHome?: () => () => void,
    ) {
        this.ownerId = ownerId;
        this.id = config.id;
        this.config = config;
        this.baseDir = mountDir(baseDir, config.id);
        this.locks = folderLocks(this.baseDir);
        this.storage = storage;
        this.db = db;
        this.history = new FileHistory(db, ownerId, config.id);

        // The destination key puts all uploads to one provider on one concurrency limiter, so a slow
        // bucket can't hold up uploads to another one.
        const destinationKey = buildUploadDestinationKey(config);
        if (destinationKey) {
            this.uploadQueue = new UploadQueue({
                db,
                storage,
                stagingDir: this.stagingDir,
                destinationKey,
                label: config.id,
                hold: holdHome,
            });
        }
        if (extractContent) {
            this.reindexQueue = new ContentReindexQueue({ mount: this, extract: extractContent, label: config.id });
        }
    }

    // Builds the storage the config names and opens metadata.db, so the Mount is whole from its construction on.
    public static async open(
        ownerId: string,
        baseDir: string,
        config: MountConfig,
        getLocalDatabase: <S extends SchemaType>(
            config: DatabaseConfig<S>,
            relativePath: string,
        ) => Promise<ManagedDatabase<S>>,
        extractContent?: ContentExtractor,
        holdHome?: () => () => void,
    ): Promise<Mount> {
        const storage = createMountStorage(config, mountDir(baseDir, config.id));
        const metadata = await getLocalDatabase(
            MOUNT_DB_CONFIG,
            path.join(PATHS.DRIVE.ROOT, config.id, PATHS.DRIVE.METADATA_DB),
        );
        return new Mount(ownerId, baseDir, config, metadata.db, storage, extractContent, holdHome);
    }

    // Read from the config each time, so a rename in the settings shows without a rebuild.
    public get name(): string {
        return this.config.name;
    }

    public get dataDir(): string {
        return path.join(this.baseDir, PATHS.DRIVE.DATA_DIR);
    }

    public get thumbsDir(): string {
        return path.join(this.baseDir, PATHS.DRIVE.THUMBS_DIR);
    }

    public get tmpDir(): string {
        return path.join(this.baseDir, PATHS.DRIVE.TMP_DIR);
    }

    public get previewsDir(): string {
        return path.join(this.tmpDir, PATHS.DRIVE.PREVIEWS_DIR);
    }

    // The staged copies of pending uploads live here and not in tmpDir. The stale-file sweep of tmpDir
    // must never remove a copy whose upload has not landed yet.
    public get stagingDir(): string {
        return path.join(this.baseDir, PATHS.DRIVE.STAGING_DIR);
    }

    public get isRemote(): boolean {
        return this.config.storageType === 's3';
    }

    // On `local` a storage key is the item's name path, so a rename or move also moves the bytes.
    public get isPathBased(): boolean {
        return this.config.storageType === 'local';
    }

    public get totalSize(): number {
        return sizes.readTotalSize(this);
    }

    // ---- Lifecycle ----

    // Readies a mount the home serves. One that is only opened, such as a disabled mount a backup reads, changes
    // nothing: its upload queue only answers pendingStagedCopy, since only reconcile() uploads.
    public async init(): Promise<void> {
        const dirs = [this.thumbsDir, this.previewsDir];
        if (this.isRemote) dirs.push(this.stagingDir);
        if (this.isPathBased) dirs.push(path.join(this.dataDir, TRASH_DIR));
        for (const dir of dirs) fs.mkdirSync(dir, { recursive: true });

        await this.ensureRootFolder();
        await this.deleteOldSheets();

        // Pending uploads resume before the tmp sweep below. Their staged copies live in stagingDir,
        // which the sweep never touches.
        this.uploadQueue?.reconcile();

        // The dirty bit on each row is the reindex queue. Rows left dirty by a backfill or an unclean
        // shutdown drain now, the same way pending uploads resume.
        this.reindexQueue?.kick();

        // A temp file older than an hour is left over from an interrupted upload or a crash. A document's
        // crash-recovery copy stays.
        tempFiles.cleanupStaleFiles(this, this.tmpDir, 60 * 60 * 1000);
        tempFiles.cleanupStaleFiles(this, this.previewsDir, 7 * 24 * 60 * 60 * 1000);

        const retentionDays = getServerSettings().quotas.trashRetentionDays;
        if (retentionDays > 0) {
            this.runInBackground('purge of expired trash', () => trash.purgeTrash(this, retentionDays));
        }
    }

    // For work no caller waits for, such as a thumbnail. closeAllDatabases waits for it, so it never
    // outlives metadata.db.
    public runInBackground(what: string, job: () => Promise<void>): void {
        const running = job()
            .catch((e) => console.error(`[Mount] ${what} failed:`, e))
            .finally(() => this.background.delete(running));
        this.background.add(running);
    }

    // A job that starts during the wait is waited for too.
    public async backgroundDone(): Promise<void> {
        while (this.background.size > 0) await Promise.all(this.background);
    }

    public async closeAllDatabases(): Promise<void> {
        return documentDb.closeAllDatabases(this);
    }

    // Only the name and the quota change in place. The storage and the upload queue are bound when the Mount is
    // built, so new storage needs a new Mount.
    public applyConfig(config: MountConfig): void {
        this.config.name = config.name;
        this.config.maxSizeMB = config.maxSizeMB;
    }

    private async ensureRootFolder(): Promise<void> {
        if (this.findRoot()) return;

        const rootId = crypto.randomUUID();
        await this.db.insert(paths).values({
            id: rootId,
            file: '',
            name: 'Drive',
            type: DRIVE_TYPE_FOLDER,
            parentId: null,
            ownerId: this.ownerId,
            mimeType: DRIVE_MIME_FOLDER,
            acl: null,
            createdAt: new Date(),
            updatedAt: new Date(),
        });

        // Only a user's default drive starts with a chats folder. Other mounts get one when a first chat needs it.
        if (this.config.isDefault && parseOwnerId(this.ownerId).type === 'user') {
            await this.createFolder(rootId, CHATS_FOLDER_NAME);
        }
    }

    // The sheets the update to 0.5.0 listed, which this build cannot read. Their rows go before anything reads the
    // mount and their bytes in the background, so a bucket that does not answer holds up no open.
    private async deleteOldSheets(): Promise<void> {
        const listed = this.db
            .select({ id: paths.id, name: paths.name })
            .from(oldSheets)
            .innerJoin(paths, eq(paths.id, oldSheets.pathId))
            .all();
        if (listed.length === 0) return;

        // On `local` a sheet's bytes are one folder, whose key is read off the rows this deletes.
        const folders = this.isPathBased ? await Promise.all(listed.map((sheet) => this.getStorageKey(sheet.id))) : [];
        const { files, trashKeys } = this.deleteSubtrees(listed.map((sheet) => sheet.id));
        for (const sheet of listed) {
            console.log(`[Mount] ${this.ownerId}: deleted the sheet "${sheet.name}", which Eigen 0.5.0 cannot read`);
        }

        this.runInBackground('removal of the old sheets', async () => {
            if (this.isPathBased && this.storage.deleteDir) {
                // Taken before the mount serves, so a create of a deleted sheet's name waits for its folder to go.
                await this.withTreeExclusive(() => this.removeFolders(files, [...folders, ...trashKeys]));
                return;
            }
            await this.removeObjects(files);
        });
    }

    // ---- Reading the tree ----

    // A served mount's init makes the root, so one without it is broken.
    public async getRootFolder(): Promise<DrivePath> {
        const root = this.findRoot();
        if (!root) throw new Error(`Mount ${this.id} has no root folder`);
        return this.toDrivePath(root);
    }

    public async getPath(pathId: string): Promise<DrivePath | null> {
        const result = await this.db.select().from(paths).where(eq(paths.id, pathId)).get();

        return result ? this.toDrivePath(result) : null;
    }

    public async getActivePath(pathId: string): Promise<DrivePath> {
        const pathEntry = await this.getPath(pathId);
        if (!pathEntry) throw new ApiError(404, 'Path not found');
        if (pathEntry.trashedAt) throw new ApiError(404, 'File is in trash');
        return pathEntry;
    }

    public async listFolder(parentId: string): Promise<DrivePath[]> {
        const results = await this.db
            .select()
            .from(paths)
            .where(and(eq(paths.parentId, parentId), isNull(paths.trashedAt)))
            .all();

        return results.map((r) => this.toDrivePath(r));
    }

    public async listFolderAll(parentId: string): Promise<DrivePath[]> {
        const results = await this.db.select().from(paths).where(eq(paths.parentId, parentId)).all();
        return results.map((r) => this.toDrivePath(r));
    }

    public async getChildByName(parentId: string, name: string): Promise<DrivePath | null> {
        const row = this.findLiveChild(parentId, name);
        return row ? this.toDrivePath(row) : null;
    }

    // Synchronous, so a create can check a name and reserve it with no await in between.
    public hasLiveChild(parentId: string, name: string): boolean {
        return this.findLiveChild(parentId, name) !== null;
    }

    public liveChildNames(parentId: string): string[] {
        return this.db
            .select({ name: paths.name })
            .from(paths)
            .where(and(eq(paths.parentId, parentId), isNull(paths.trashedAt)))
            .all()
            .map((row) => row.name);
    }

    public async resolvePath(pathStr: string): Promise<DrivePath | null> {
        const segments = pathStr
            .split('/')
            .filter((s) => s.length > 0)
            .map((s) => s.normalize('NFC'));
        if (segments.some((seg) => seg === '..' || seg === '.' || CONTROL_CHARS.test(seg))) {
            throw new ApiError(400, 'Invalid path');
        }
        let current = await this.getRootFolder();
        for (const seg of segments) {
            const child = await this.getChildByName(current.id, seg);
            if (!child) return null;
            current = child;
        }
        return current;
    }

    // Which of `ids` are the folder or sit below it, trashed or not. The walk goes up from each id, so it costs the
    // few ids asked about, never the size of the subtree.
    public idsAtOrUnder(folderId: string, ids: readonly string[]): string[] {
        if (ids.length === 0) return [];
        return this.db
            .all<{ id: string }>(sql`
                WITH RECURSIVE up(start, id) AS (
                    SELECT id, id FROM paths WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
                    UNION
                    SELECT up.start, p.parentId FROM paths p JOIN up ON p.id = up.id
                        WHERE up.id <> ${folderId} AND p.parentId IS NOT NULL
                )
                SELECT DISTINCT start AS id FROM up WHERE id = ${folderId}
            `)
            .map((row) => row.id);
    }

    public async getBreadcrumb(pathId: string): Promise<DrivePath[]> {
        const [crumbs] = await this.getBreadcrumbs([pathId]);
        return crumbs;
    }

    // One chain per id, in the order given, each from the root down. An id with no row gets [].
    public async getBreadcrumbs(pathIds: readonly string[]): Promise<DrivePath[][]> {
        if (pathIds.length === 0) return [];
        const rows = await this.db
            .select()
            .from(paths)
            .where(sql`${paths.id} IN (${ancestorIds(...pathIds)})`)
            .all();

        const byId = new Map(rows.map((r) => [r.id, this.toDrivePath(r)]));
        return pathIds.map((pathId) => {
            const ordered: DrivePath[] = [];
            let current = byId.get(pathId);
            while (current) {
                ordered.unshift(current);
                current = current.parentId ? byId.get(current.parentId) : undefined;
            }
            return ordered;
        });
    }

    // Leaves out the root and a document container's insides. A prefix range reads one span of the mimeType index.
    public async getPathsByMimeType(mimeTypePrefix: string): Promise<DrivePath[]> {
        const results = await this.db
            .select()
            .from(paths)
            .where(
                and(
                    gte(paths.mimeType, mimeTypePrefix),
                    lt(paths.mimeType, mimeTypePrefix + HIGHEST_CHAR),
                    isNull(paths.trashedAt),
                    isNotNull(paths.parentId),
                    eq(paths.inDocument, false),
                ),
            )
            .all();
        return results.map((r) => this.toDrivePath(r));
    }

    // Trashed paths included. Given a folder, only the paths below it, and not the folder itself.
    public async getPathsWithACL(underFolderId?: string): Promise<DrivePath[]> {
        const rows = await this.db
            .select()
            .from(paths)
            .where(sql`${paths.acl} IS NOT NULL AND json_array_length(${paths.acl}) > 0`)
            .all();
        if (!underFolderId) return rows.map((r) => this.toDrivePath(r));
        const ids = rows.map((r) => r.id);
        const under = new Set(this.idsAtOrUnder(underFolderId, ids));
        return rows.filter((r) => r.id !== underFolderId && under.has(r.id)).map((r) => this.toDrivePath(r));
    }

    // A folder whose cached size was cleared gets it computed and stored again here, so a plain read
    // can write.
    public toDrivePath(row: typeof paths.$inferSelect): DrivePath {
        let size = row.size;
        if (row.type !== 'file' && size === null) {
            size = this.db.transaction((tx) => sizes.computeFolderSizeInTx(tx, row.id));
        }
        return {
            id: row.id,
            mountId: this.id,
            name: row.name,
            type: row.type,
            parentId: row.parentId,
            ownerId: row.ownerId,
            mimeType: row.mimeType,
            size: size ?? 0,
            hash: row.hash,
            thumbnail: row.thumbnail,
            acl: row.acl,
            visibility: row.visibility,
            sharingRestricted: row.sharingRestricted,
            details: row.details,
            trashedAt: row.trashedAt,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        };
    }

    private findRoot(): typeof paths.$inferSelect | undefined {
        return this.db.select().from(paths).where(isNull(paths.parentId)).get();
    }

    // Compared as the unique index compares, with SQLite's ASCII-only LOWER(). On `local` a name the disk folds
    // further, such as `Ä` onto `ä`, passes here, and the disk check of the write refuses it.
    private findLiveChild(parentId: string, name: string): typeof paths.$inferSelect | null {
        const row = this.db
            .select()
            .from(paths)
            .where(
                and(
                    eq(paths.parentId, parentId),
                    sql`LOWER(${paths.name}) = LOWER(${name.normalize('NFC')})`,
                    isNull(paths.trashedAt),
                ),
            )
            .get();
        return row ?? null;
    }

    // ---- Creating ----

    public async createFolder(parentId: string, name: string, type: DriveContainerType = 'folder'): Promise<string> {
        name = validateName(name);
        const folderId = crypto.randomUUID();
        // A document container takes its mime type from the eigendoc registry. Only a plain folder has
        // no entry there.
        const mimeType = type === DRIVE_TYPE_FOLDER ? DRIVE_MIME_FOLDER : EIGEN_DOC_TYPE_INFO[type].mime;
        const fileValue = this.isPathBased ? name : '';

        await this.withCreateLock(parentId, name, async () => {
            const key = await this.reserveKey(folderId, parentId, name, fileValue);
            if (this.isPathBased && this.storage.mkdir) await this.storage.mkdir(key);

            await this.insertPathRow({
                id: folderId,
                file: fileValue,
                name,
                type,
                parentId,
                ownerId: this.ownerId,
                mimeType,
                acl: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            });
        });

        return folderId;
    }

    public async createFileFromTemp(
        parentId: string,
        name: string,
        mimeType: string,
        size: number,
        hash: string,
        tempId: string,
    ): Promise<string> {
        return this.insertFile(parentId, validateName(name), mimeType, size, hash, (storageKey) =>
            tempFiles.uploadFromTemp(this, storageKey, tempId),
        );
    }

    // A copy of a file of this mount made by the storage itself, such as inside one bucket, or null where it cannot
    // make one. While an upload is owed the object may not hold the row's bytes, so such a key is not copied here.
    public async createFileCopy(parentId: string, name: string, src: DrivePath): Promise<string | null> {
        const copy = this.storage.copy?.bind(this.storage);
        if (!copy) return null;
        const sourceKey = await this.getStorageKey(src.id);
        if (this.uploadQueue?.owesUpload(sourceKey)) return null;
        // Nothing reads the bytes, so nothing hashes them.
        return this.insertFile(parentId, validateName(name), src.mimeType, src.size, null, (storageKey) =>
            copy(sourceKey, storageKey),
        );
    }

    // An empty file row with no bytes yet, such as the one createDatabase then fills.
    public async touchFile(parentId: string, name: string, mimeType: string): Promise<string> {
        return this.insertFile(parentId, validateName(name), mimeType, 0, null, async () => {});
    }

    // The name is validated already. writeBytes puts the bytes at the new storage key.
    private async insertFile(
        parentId: string,
        name: string,
        mimeType: string,
        size: number,
        hash: string | null,
        writeBytes: (storageKey: string) => Promise<void>,
    ): Promise<string> {
        const fileId = crypto.randomUUID();
        const fileValue = this.isPathBased ? name : buildStorageKey(fileId, name);

        const searchable = isSearchableTextFile(mimeType, name);
        await this.withCreateLock(parentId, name, async () => {
            const storageKey = await this.reserveKey(fileId, parentId, name, fileValue);
            // The bytes land before the row. After a crash, bytes no row owns do less harm than a row
            // whose bytes are missing.
            await writeBytes(storageKey);

            try {
                await this.insertPathRow({
                    id: fileId,
                    file: fileValue,
                    name,
                    type: 'file',
                    parentId,
                    ownerId: this.ownerId,
                    mimeType,
                    size,
                    hash,
                    acl: null,
                    contentDirty: searchable ? 1 : 0,
                    createdAt: new Date(),
                    updatedAt: new Date(),
                });
            } catch (e) {
                // Off `local` the key is this create's own, so no other row can need the object.
                if (!this.isPathBased) {
                    await this.removeObjects([{ id: fileId, file: storageKey, thumbnail: null }]).catch((err) =>
                        console.error(`[Mount] Could not remove the object of failed create ${fileId}:`, err),
                    );
                }
                throw e;
            }
        });

        if (searchable) this.reindexQueue?.kick();

        return fileId;
    }

    // Runs under the create lock, because on `local` a rename that took the lock first owns the key this create would
    // replace. Answers the storage key the create writes.
    private async reserveKey(id: string, parentId: string, name: string, fileValue: string): Promise<string> {
        this.assertLiveFolder(id, parentId);
        this.assertUniqueName(parentId, name);
        const key = await this.resolveWriteKey(parentId, fileValue);
        if (this.isPathBased && this.storage.rename) {
            await claimDiskKey(this, this.storage.rename.bind(this.storage), id, parentId, key);
        }
        return key;
    }

    private assertUniqueName(parentId: string, name: string, excludeId?: string): void {
        const existing = this.findLiveChild(parentId, name);
        if (existing && existing.id !== excludeId) throw nameTakenError(name);
    }

    // Checked before any byte is written, so a create into a folder trashed while it waited is a 404.
    public assertLiveFolder(id: string, parentId: string): void {
        const error = this.db.transaction((tx) => this.targetFolderErrorInTx(tx, id, parentId));
        if (error) throw error;
    }

    // Off `local` no lock keeps a trash or delete of the folder away from a create, so the insert checks it again.
    // A twin that also passed assertUniqueName meets the unique index, which becomes a 409.
    private async insertPathRow(values: typeof paths.$inferInsert & { parentId: string }): Promise<void> {
        const inDocument = sql`(
            SELECT ${inArray(paths.type, EIGEN_DOC_TYPES)} OR ${paths.inDocument}
            FROM ${paths} WHERE ${paths.id} = ${values.parentId}
        )`;
        try {
            this.db.transaction((tx) => {
                const error = this.targetFolderErrorInTx(tx, values.id, values.parentId);
                if (error) throw error;
                sizes.shiftSizesAround(tx, values.id, () =>
                    tx
                        .insert(paths)
                        .values({ ...values, inDocument })
                        .run(),
                );
            });
        } catch (e) {
            rethrowPathWriteError(e, values.name);
        }
    }

    // On `local` a new key is the parent's key plus the name. Other backends use the file value as it is.
    public async resolveWriteKey(parentId: string, fileValue: string): Promise<string> {
        if (!this.isPathBased) return fileValue;
        const parentKey = await this.getStorageKey(parentId);
        return parentKey ? `${parentKey}/${fileValue}` : fileValue;
    }

    // ---- Renaming, moving and deleting ----

    public async updatePath(
        pathId: string,
        updates: Partial<
            Pick<
                DrivePath,
                | 'name'
                | 'parentId'
                | 'mimeType'
                | 'thumbnail'
                | 'details'
                | 'acl'
                | 'visibility'
                | 'sharingRestricted'
                | 'updatedAt'
            >
        >,
    ): Promise<DrivePath> {
        // Validated first, so the row and the `local` storage key both get the name's NFC form.
        if (updates.name !== undefined) updates.name = validateName(updates.name);
        // A caller's updatedAt wins: collab stamps the time of the edit, not of the write.
        const set: Partial<typeof paths.$inferInsert> = { updatedAt: new Date(), ...updates };

        if (updates.name === undefined && updates.parentId === undefined) {
            // An ACL goes only onto a live row, so a trash that landed after the caller's check never reaches a new
            // sharee.
            const live = updates.acl !== undefined ? isNull(paths.trashedAt) : undefined;
            const written = this.db
                .update(paths)
                .set(set)
                .where(and(eq(paths.id, pathId), live))
                .returning({ id: paths.id })
                .get();
            if (live && !written) throw new ApiError(404, 'File is in trash');
        } else if (this.isPathBased && this.storage.rename) {
            const rename = this.storage.rename.bind(this.storage);
            await this.withPathLock(pathId, () =>
                this.withTreeExclusive(async () => {
                    // Read under the locks, so a move of this item that took them first counts.
                    const current = await this.getActivePath(pathId);
                    if (current.parentId === null) throw new ApiError(400, 'Cannot move or rename root folder');
                    const oldKey = await this.getStorageKey(pathId);
                    const name = updates.name ?? path.posix.basename(oldKey);
                    const parentId = updates.parentId ?? current.parentId;
                    const newKey = await this.resolveWriteKey(parentId, name);
                    const writeRow = async () => this.writePlace(pathId, { ...set, file: name }, name);
                    if (oldKey === newKey) return writeRow();
                    // Checked before the bytes move. A disk rename would replace a sibling that raced in at the
                    // target, and a rename into its own subtree throws a bare EINVAL.
                    this.assertUniqueName(parentId, name, pathId);
                    this.db.transaction((tx) => this.assertMovableInTx(tx, pathId, updates.parentId));
                    await claimDiskKey(this, rename, pathId, parentId, newKey, oldKey);
                    await renameThenWriteRow(rename, oldKey, newKey, writeRow);
                }),
            );
        } else {
            const current = await this.getPath(pathId);
            if (!current) throw new ApiError(404, 'Path not found');
            if (current.parentId === null) throw new ApiError(400, 'Cannot move or rename root folder');
            const name = updates.name ?? current.name;
            const parentId = updates.parentId ?? current.parentId;
            this.assertUniqueName(parentId, name, pathId);
            this.writePlace(pathId, set, name);
        }

        // getPath, not getActivePath, because collab still updates a trashed document's row while it closes.
        const updated = await this.getPath(pathId);
        if (!updated) throw new ApiError(404, 'Path not found');
        return updated;
    }

    // A stopped batch refuses before any row goes, so its run orphans no more objects than the chunk it was sending.
    public async deletePath(pathId: string, batch?: ObjectBatch): Promise<void> {
        if (batch?.error !== undefined) throw batch.error;
        if (batch && this.downloads.signal.aborted) throw new ApiError(503, 'Mount is closing');
        const pathEntry = await this.getPath(pathId);
        if (!pathEntry) return;
        if (pathEntry.parentId === null) throw new ApiError(400, 'Cannot delete root folder');

        // A dirty database left open under the subtree would stage its dead key again on a later tick.
        await documentDb.closeCachedDbsUnder(this, pathId);

        // Rows go before bytes, so a crash leaves only bytes no row owns. A missing key, or no row deleted, means
        // another delete of the row got there first. On `local` a create can take the key once the row is gone, so its
        // bytes go under the tree lock and never wait in a batch.
        const held = this.isPathBased ? undefined : batch;
        if (pathEntry.type === 'file') {
            // Exclusive, because on `local` a create of this name writes this same key once the row is gone.
            await this.withTreeExclusive(async () => {
                const storageKey = await this.findStorageKey(pathId);
                if (storageKey === null) return;
                const deleted = this.db.transaction((tx) =>
                    sizes.shiftSizesAround(tx, pathId, () =>
                        tx.delete(paths).where(eq(paths.id, pathId)).returning({ thumbnail: paths.thumbnail }).get(),
                    ),
                );
                if (!deleted) return;
                await this.removeOrHold([{ id: pathId, file: storageKey, thumbnail: deleted.thumbnail }], held);
            });
        } else if (this.isPathBased && this.storage.deleteDir) {
            await this.withTreeExclusive(async () => {
                const storageKey = await this.findStorageKey(pathId);
                if (storageKey === null) return;
                const { files, trashKeys } = this.deleteSubtrees([pathId]);
                await this.removeFolders(files, storageKey ? [storageKey, ...trashKeys] : trashKeys);
            });
        } else {
            // An id key does not depend on its folder, so every object goes after all the rows, as
            // for a single file.
            await this.removeOrHold(this.deleteSubtrees([pathId]).files, held);
        }
    }

    // Rows still go before bytes in a batch, and the bytes after each full chunk and at the end, so a crash orphans at
    // most one chunk beside the item in hand.
    public async withObjectBatch<T>(run: (batch: ObjectBatch) => Promise<T>): Promise<T> {
        const batch: ObjectBatch = { files: [] };
        let result: T;
        try {
            result = await run(batch);
        } catch (error) {
            // The rows of the held objects are gone either way. A failed send logs its keys, and the run's error wins.
            await this.removeChunks(batch, 1).catch(() => {});
            throw error;
        }
        await this.removeChunks(batch, 1);
        return result;
    }

    public async removeFullChunks(batch: ObjectBatch): Promise<void> {
        return this.removeChunks(batch, OBJECT_CHUNK);
    }

    // One synchronous transaction, so no trash or opposite move lands between the checks and the UPDATE. `name` is the
    // one the unique index may refuse.
    private writePlace(pathId: string, set: Partial<typeof paths.$inferInsert>, name: string): void {
        try {
            this.db.transaction((tx) => {
                this.assertMovableInTx(tx, pathId, set.parentId);
                sizes.shiftSizesAround(tx, pathId, () => tx.update(paths).set(set).where(eq(paths.id, pathId)).run());
            });
        } catch (e) {
            rethrowPathWriteError(e, name);
        }
    }

    // On `local` a trashed row's move would carry its bytes out of .trash/.
    private assertMovableInTx(tx: Tx, pathId: string, targetParentId: string | null | undefined): void {
        const row = tx.select({ trashedAt: paths.trashedAt }).from(paths).where(eq(paths.id, pathId)).get();
        if (row?.trashedAt) throw new ApiError(404, 'File is in trash');
        if (targetParentId === undefined) return;
        const error = this.targetFolderErrorInTx(tx, pathId, targetParentId);
        if (error) throw error;
    }

    // A trashed folder up to the root is a 404, as its delete would take the row. Only a move deeper can push the rows
    // under pathId past the depth limit, so only such a move reads how deep they go.
    public targetFolderErrorInTx(tx: Tx, pathId: string, targetParentId: string | null): ApiError | null {
        if (!targetParentId) return null;
        const rows = tx
            .select({ id: paths.id, parentId: paths.parentId, trashedAt: paths.trashedAt })
            .from(paths)
            .where(sql`${paths.id} IN (${ancestorIds(targetParentId, pathId)})`)
            .all();
        const byId = new Map(rows.map((row) => [row.id, row]));
        const chainLength = (id: string | null): number => {
            const row = id ? byId.get(id) : undefined;
            return row ? 1 + chainLength(row.parentId) : 0;
        };
        let depth = 0;
        if (chainLength(targetParentId) >= chainLength(pathId)) {
            [{ depth }] = tx.all<{ depth: number }>(sql`
                WITH RECURSIVE below(id, level) AS (
                    SELECT ${pathId}, 0
                    UNION ALL
                    SELECT p.id, b.level + 1 FROM paths p JOIN below b ON p.parentId = b.id
                        WHERE b.level < ${MAX_FOLDER_DEPTH}
                )
                SELECT MAX(level) AS depth FROM below
            `);
        }
        let current: string | null = targetParentId;
        while (current) {
            if (current === pathId) {
                return new ApiError(400, 'Cannot move a folder into itself or its own descendant');
            }
            if (++depth > MAX_FOLDER_DEPTH) {
                return new ApiError(400, `Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep`);
            }
            const row = byId.get(current);
            if (!row || row.trashedAt) return new ApiError(404, 'Folder not found');
            current = row.parentId;
        }
        return null;
    }

    // The foreign key cascades each delete, and a RETURNING lists only the deleted row, so the files below are read
    // first. The parts trashed from inside go too, and on `local` their keys sit in the trash.
    private deleteSubtrees(folderIds: readonly string[]): { files: RemovedFile[]; trashKeys: string[] } {
        return this.db.transaction((tx) => {
            const trashRoots = folderIds.flatMap((folderId) => trash.trashRootsInsideInTx(tx, folderId));
            const files = [...folderIds, ...trashRoots.map((root) => root.id)].flatMap((topId) => {
                const below = tx
                    .select({ id: paths.id, file: paths.file, thumbnail: paths.thumbnail })
                    .from(paths)
                    .where(
                        and(
                            eq(paths.type, 'file'),
                            sql`(${paths.id} = ${topId} OR ${paths.id} IN (${descendantIds(topId)}))`,
                        ),
                    )
                    .all();
                sizes.shiftSizesAround(tx, topId, () => tx.delete(paths).where(eq(paths.id, topId)).run());
                return below;
            });
            return { files, trashKeys: trashRoots.map((root) => root.file) };
        });
    }

    // On `local` the bytes of a deleted subtree are its folders, its trash keys and each file's thumbnail. The caller
    // holds the tree lock, because a create of a deleted name writes under the same folder.
    private async removeFolders(files: readonly RemovedFile[], keys: readonly string[]): Promise<void> {
        await this.removeThumbnails(files);
        for (const key of keys) {
            if (!(await this.storage.deleteDir?.(key))) {
                console.warn(`[Mount] ${this.ownerId}: deleted a folder, but its bytes at ${key} stay behind`);
            }
        }
    }

    // The queued uploads are canceled first, so a PUT in flight can't bring back an object this deletes. A mount close
    // stops the delete between two requests.
    private async removeObjects(files: readonly RemovedFile[]): Promise<void> {
        if (files.length === 0) return;
        await this.removeThumbnails(files);
        const keys = files.map((file) => file.file);
        await this.uploadQueue?.cancel(keys);
        const kept = await this.storage.deleteMany(keys, this.downloads.signal);
        const idOf = new Map(files.map((file) => [file.file, file.id]));
        for (const key of kept) console.warn(`[Mount] deleted ${idOf.get(key)}, but its object ${key} stays behind`);
    }

    private async removeOrHold(files: readonly RemovedFile[], batch: ObjectBatch | undefined): Promise<void> {
        if (!batch) return this.removeObjects(files);
        for (const file of files) batch.files.push(file);
    }

    // A failed request or a mount close stops the batch and throws once. The keys it held stay behind, logged as a
    // refused key is.
    private async removeChunks(batch: ObjectBatch, min: number): Promise<void> {
        while (batch.error === undefined && batch.files.length >= min) {
            const files = batch.files.splice(0, OBJECT_CHUNK);
            try {
                if (this.downloads.signal.aborted) throw new ApiError(503, 'Mount is closing');
                await this.removeObjects(files);
            } catch (error) {
                batch.error = error;
                for (const file of [...files, ...batch.files.splice(0)]) {
                    console.warn(`[Mount] deleted ${file.id}, but its object ${file.file} stays behind`);
                }
                throw error;
            }
        }
    }

    private async removeThumbnails(files: readonly RemovedFile[]): Promise<void> {
        const named = files.filter((file) => file.thumbnail !== null);
        for await (const chunk of inChunks(named, DELETES_IN_FLIGHT)) {
            await Promise.all(chunk.map((file) => deleteThumbnail(this.thumbsDir, file.id)));
        }
    }

    // ---- Trash ----

    public async trashPath(pathId: string): Promise<DrivePath> {
        return trash.trashPath(this, pathId);
    }

    public async listTrash(): Promise<DrivePath[]> {
        return trash.listTrash(this);
    }

    public async getTrashedFrom(pathId: string): Promise<string | null> {
        return trash.getTrashedFrom(this, pathId);
    }

    public async listTrashRootsInside(folderId: string): Promise<DrivePath[]> {
        return trash.listTrashRootsInside(this, folderId);
    }

    public async restorePath(pathId: string): Promise<DrivePath> {
        return trash.restorePath(this, pathId);
    }

    public async permanentlyDeleteFromTrash(pathId: string, batch?: ObjectBatch): Promise<boolean> {
        return trash.permanentlyDeleteFromTrash(this, pathId, batch);
    }

    // ---- Copy ----

    // A container is read again, as one trashed since `src` was read would list empty. A file is read as it is copied.
    public async listCopy(src: DrivePath): Promise<CopyTree> {
        return copy.listCopy(this, isContainerType(src.type) ? await this.getActivePath(src.id) : src);
    }

    // Writes a tree listed in `source`, this mount or another one, into a folder of this mount.
    public async copyPath(
        source: Mount,
        tree: CopyTree,
        destParentId: string,
        name: string,
        discard: DiscardCopy,
        actor: User,
    ): Promise<Copied> {
        return copy.copyPath(this, source, tree, destParentId, name, discard, actor);
    }

    // ---- Storage keys ----

    // A file's key is its `file` column off `local`, and the name path of its row and its folders on `local`.
    public async getStorageKey(pathId: string): Promise<string> {
        const storageKey = await this.findStorageKey(pathId);
        if (storageKey === null) throw new ApiError(404, 'Path not found');
        return storageKey;
    }

    // Null once the row is gone. It is for a caller that races a permanent delete, which takes no path lock.
    public async findStorageKey(pathId: string): Promise<string | null> {
        if (!this.isPathBased) {
            const row = await this.db.select({ file: paths.file }).from(paths).where(eq(paths.id, pathId)).get();
            return row ? row.file : null;
        }
        const rows = await this.db
            .select({ id: paths.id, file: paths.file, parentId: paths.parentId })
            .from(paths)
            .where(sql`${paths.id} IN (${ancestorIds(pathId)})`)
            .all();

        if (rows.length === 0) return null;

        const byId = new Map(rows.map((r) => [r.id, r]));
        const segments: string[] = [];
        let current = byId.get(pathId);
        while (current?.parentId) {
            if (current.file) segments.unshift(current.file);
            current = byId.get(current.parentId);
        }
        return segments.join('/');
    }

    // ---- Reading bytes ----

    public async readFile(pathId: string): Promise<StorageFile | null> {
        return this.readKey(await this.getStorageKey(pathId));
    }

    // A pending upload's staged copy is newer than the stored object, which may not exist yet, so it is read first.
    public async readKey(storageKey: string): Promise<StorageFile | null> {
        const staged = this.pendingStagedCopy(storageKey);
        if (staged) return Bun.file(staged);
        return (await this.storage.exists(storageKey)) ? this.storage.read(storageKey) : null;
    }

    public async readRange(pathId: string, start: number, end: number): Promise<StorageFile | null> {
        const file = await this.readFile(pathId);
        return file ? file.slice(start, end) : null;
    }

    // A file's bytes, or only the first `limit` of them, freshest first. The teardown abort also ends the read.
    public async readBytes(pathId: string, limit?: number): Promise<ArrayBuffer | null> {
        const file = limit === undefined ? await this.readFile(pathId) : await this.readRange(pathId, 0, limit);
        return file ? readStorageFile(file, { signal: this.downloads.signal }) : null;
    }

    // Synchronous, so a caller can copy the staged file before an await lets a new enqueue unlink it.
    public pendingStagedCopy(storageKey: string): string | null {
        const staged = this.uploadQueue?.getPendingStagingPath(storageKey) ?? null;
        return staged && fs.existsSync(staged) ? staged : null;
    }

    // ---- Overwriting ----

    // Overwrites from a temp file whose size and hash are known already, so nothing hashes the bytes twice. Answers
    // the row it committed under the lock, never a later write's etag or updatedAt.
    public async writeFileFromTemp(
        pathId: string,
        tempId: string,
        size: number,
        hash: string,
        ifMatch?: string,
    ): Promise<DrivePath> {
        return this.withPathLock(pathId, () =>
            this.withTreeShared(async () => {
                // Checked under both locks before any byte lands, so of two saves from one base only the first writes.
                // Off `local` a trash of a folder above takes no lock this holds, so the save can land in the trash.
                const etag = computeEtag(await this.getActivePath(pathId));
                if (ifMatch !== undefined && !matchesIfMatch(ifMatch, etag)) throw new StaleWriteError(etag);
                const storageKey = await this.getStorageKey(pathId);
                await tempFiles.uploadFromTemp(this, storageKey, tempId);

                const row = await this.db
                    .select({ name: paths.name, mimeType: paths.mimeType })
                    .from(paths)
                    .where(eq(paths.id, pathId))
                    .get();
                const searchable = !!row && isSearchableTextFile(row.mimeType, row.name);
                // The stored row is answered because its column keeps whole seconds, which a GET's etag reads.
                const committed = sizes.setFileSize(this, pathId, { size, hash, contentDirty: searchable ? 1 : 0 });
                // Off `local` no lock keeps a delete out of the write, and the bytes it leaves at this row's own
                // key go here.
                if (!committed) {
                    await this.removeObjects([{ id: pathId, file: storageKey, thumbnail: null }]);
                    throw new ApiError(404, 'File not found');
                }
                if (searchable) this.reindexQueue?.kick();
                return this.toDrivePath(committed);
            }),
        );
    }

    // ---- Temp files ----

    public getTempPath(pathId: string): string {
        return tempFiles.getTempPath(this, pathId);
    }

    public async downloadToTemp(pathId: string, tempId: string): Promise<string> {
        return tempFiles.downloadToTemp(this, pathId, tempId);
    }

    public async cleanupTemp(tempId: string): Promise<void> {
        return tempFiles.cleanupTemp(this, tempId);
    }

    // ---- Locks ----

    public async withPathLock<T>(pathId: string, fn: () => Promise<T>): Promise<T> {
        return this.locks.withPath(pathId, fn);
    }

    public async tryWithPathLock<T>(pathId: string, fn: () => Promise<T>): Promise<T | null> {
        return this.locks.tryWithPath(pathId, fn);
    }

    // Only a name path moves under a write, so off `local` the tree lock is no lock. A holder never takes it again: a
    // shared lock inside a shared one deadlocks once an exclusive waits.
    public async withTreeShared<T>(fn: () => Promise<T>): Promise<T> {
        return this.isPathBased ? this.locks.tree.shared(fn) : fn();
    }

    public async withTreeExclusive<T>(fn: () => Promise<T>): Promise<T> {
        return this.isPathBased ? this.locks.tree.exclusive(fn) : fn();
    }

    private async withCreateLock<T>(parentId: string, name: string, fn: () => Promise<T>): Promise<T> {
        return this.isPathBased ? this.locks.withCreate(parentId, name, () => this.withTreeShared(fn)) : fn();
    }

    // ---- Document databases ----

    public async createDatabase<S extends SchemaType>(
        config: DatabaseConfig<S>,
        pathId: string,
    ): Promise<ManagedDatabase<S>> {
        return documentDb.createDatabase(this, config, pathId);
    }

    public async withDatabase<S extends SchemaType, T>(
        config: DatabaseConfig<S>,
        pathId: string,
        fn: (db: ManagedDatabase<S>) => Promise<T>,
    ): Promise<T> {
        return documentDb.withDatabase(this, config, pathId, fn);
    }

    public async holdDatabase<S extends SchemaType>(
        config: DatabaseConfig<S>,
        pathId: string,
    ): Promise<DatabaseHold<S>> {
        return documentDb.holdDatabase(this, config, pathId);
    }

    public async closeDatabase(pathId: string, opts?: { skipFinalSnapshot?: boolean }): Promise<void> {
        return documentDb.closeDatabase(this, pathId, opts);
    }

    public async flushContainerDb(containerId: string): Promise<void> {
        return documentDb.flushContainerDb(this, containerId);
    }

    // ---- Content index and search ----

    public markContentDirty(pathId: string): void {
        searchIndex.markContentDirty(this, pathId);
        this.reindexQueue?.kick();
    }

    public searchPaths(opts: { q: string; limit: number }): DrivePath[] {
        return searchIndex.searchPaths(this, opts);
    }

    // ---- Sizes ----

    public getFileTotals(): Pick<MountInfo, 'totalSize' | 'fileCount'> {
        return { totalSize: this.totalSize, fileCount: sizes.countFiles(this) };
    }
}

function mountDir(baseDir: string, mountId: string): string {
    return path.join(baseDir, PATHS.DRIVE.ROOT, mountId);
}
