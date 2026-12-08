// A Mount is one storage root of a Drive, such as a user's default drive or one team drive. Its
// metadata.db holds the tree of files and folders, and a storage backend holds the bytes, such as name
// paths on local disk or objects in an S3 bucket. Drive calls it for every file read and change, and a
// backup opens one to read a mount the home does not serve. Some of its work lives in sibling modules,
// such as trash, copy, search, sizes, temp files and the document databases.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { isSearchableTextFile } from '@workspace/lib/constants';
import { CHATS_FOLDER_NAME } from '@workspace/lib/types/chat';
import type { DriveContainerType, DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_FOLDER, DRIVE_TYPE_FOLDER, EIGEN_DOC_TYPE_INFO, isContainerType } from '@workspace/lib/types/drive';
import type { MountConfig, MountInfo } from '@workspace/lib/types/mount';
import { parseOwnerId } from '@workspace/lib/types/owner';
import { CONTROL_CHARS } from '@workspace/lib/validation';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { RWLock } from '../../utils/rw-lock';
import { PATHS } from '../config/paths';
import { getServerSettings } from '../config/server-settings';
import type { DatabaseConfig, Tx as DatabaseTx, ManagedDatabase, SchemaType } from '../core';
import { ApiError, computeEtag, matchesIfMatch, StaleWriteError } from '../core';
import { FileHistory } from '../drive/history';
import { deleteThumbnail } from '../shared/thumbnails';
import type { StorageBackend, StorageFile } from '../storage';
import { readStorageFile } from '../storage';
import type { User } from '../user';
import type { RetentionPolicy } from '../versioning/retention';
import * as snapshot from '../versioning/snapshot';
import { CONTAINER_COMMENTS_DB, CONTAINER_DATA_DB } from './container-dbs';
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
    createMountStorage,
    descendantIds,
    docContainerDescendantIds,
    nameTakenError,
    renameThenWriteRow,
    rethrowPathWriteError,
} from './helpers';
import { buildStorageKey, foldName, MAX_FOLDER_DEPTH, trashStorageKey, validateName } from './names';
import type * as schema from './schema';
import { oldSheets, paths } from './schema';
import * as searchIndex from './search-index';
import * as sizes from './sizes';
import * as tempFiles from './temp-files';
import * as trash from './trash';
import { UploadQueue } from './upload-queue';

type LocalDatabaseGetter = <S extends SchemaType>(
    config: DatabaseConfig<S>,
    relativePath: string,
) => Promise<ManagedDatabase<S>>;

type Tx = DatabaseTx<typeof schema>;

type FolderLocks = { paths: Map<string, Promise<void>>; tree: RWLock };

// Keyed by the mount's folder, so every Mount of one folder, such as a backup's or a rebuilt one, waits on the
// same locks. An entry is small and stays for the process.
const folderLocks = new Map<string, FolderLocks>();

export class Mount {
    public readonly id: string;
    public readonly config: MountConfig;
    public storage: StorageBackend;
    public db!: BunSQLiteDatabase<typeof schema>;
    public history!: FileHistory;

    // The open document databases by path id. A slot also queues the opens and closes of its path.
    public readonly documentDbs = new Map<string, DocumentDbSlot>();
    // Set once by closeAllDatabases. From then on every document database open is refused.
    public closing = false;

    // Only an s3 mount has an upload queue. It takes staged copies, such as document databases, to the
    // bucket in the background.
    public uploadQueue?: UploadQueue;
    // Built by init only when a content extractor is passed in, which keeps the document loaders out of this
    // module's imports.
    public reindexQueue?: ContentReindexQueue;

    // Aborted at teardown, so no close or Home shutdown waits on a download, an extraction read or the
    // rest of a long background job.
    public readonly downloads = new AbortController();

    private readonly ownerId: string;
    private readonly baseDir: string;
    private readonly getLocalDatabase: LocalDatabaseGetter;
    private readonly extractContent?: ContentExtractor;
    // Holds the Home open while the upload queue has a PUT on the wire. A mount that no Home serves,
    // such as a backup's read of a disabled mount, has none.
    private readonly holdHome?: () => () => void;
    // One map holds two kinds of lock key: a path id, and a folder id with a folded name for a create. Ids are
    // UUIDs, so the kinds never collide.
    private readonly pathLocks: Map<string, Promise<void>>;
    private readonly treeLock: RWLock;
    private readonly background = new Set<Promise<void>>();

    public constructor(
        ownerId: string,
        baseDir: string,
        config: MountConfig,
        getLocalDatabase: LocalDatabaseGetter,
        extractContent?: ContentExtractor,
        holdHome?: () => () => void,
    ) {
        this.ownerId = ownerId;
        this.id = config.id;
        this.config = config;
        this.baseDir = path.join(baseDir, PATHS.DRIVE.ROOT, config.id);
        ({ paths: this.pathLocks, tree: this.treeLock } = locksFor(this.baseDir));
        this.getLocalDatabase = getLocalDatabase;
        this.extractContent = extractContent;
        this.holdHome = holdHome;

        this.storage = createMountStorage(config, this.baseDir);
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

    // ---- Lifecycle ----

    // `passive` reads a mount the home does not serve, such as a disabled one a backup archives, and changes
    // nothing on it. Its upload queue only answers pendingStagedCopy, since only reconcile() uploads.
    public async init(opts?: { passive?: boolean }): Promise<void> {
        const passive = opts?.passive === true;
        if (!passive) {
            const dirs = [this.thumbsDir, this.previewsDir];
            if (this.isRemote) dirs.push(this.stagingDir);
            if (this.isPathBased) dirs.push(path.join(this.dataDir, '.trash'));
            for (const dir of dirs) fs.mkdirSync(dir, { recursive: true });
        }

        const dbPath = path.join(PATHS.DRIVE.ROOT, this.config.id, PATHS.DRIVE.METADATA_DB);
        const managedDb = await this.getLocalDatabase(MOUNT_DB_CONFIG, dbPath);
        this.db = managedDb.db;
        this.history = new FileHistory(this.db, this.ownerId, this.id);

        // The destination key puts all uploads to one provider on one concurrency limiter, so a slow
        // bucket can't hold up uploads to another one.
        const destinationKey = buildUploadDestinationKey(this.config);
        if (destinationKey) {
            this.uploadQueue = new UploadQueue({
                db: this.db,
                storage: this.storage,
                stagingDir: this.stagingDir,
                destinationKey,
                label: this.id,
                hold: this.holdHome,
            });
        }

        if (passive) return;

        await this.ensureRootFolder();
        await this.deleteOldSheets();

        // Pending uploads resume before the tmp sweep below. Their staged copies live in stagingDir,
        // which the sweep never touches.
        this.uploadQueue?.reconcile();

        // The dirty bit on each row is the reindex queue. Rows left dirty by a backfill or an unclean
        // shutdown drain now, the same way pending uploads resume.
        if (this.extractContent) {
            this.reindexQueue = new ContentReindexQueue({ mount: this, extract: this.extractContent, label: this.id });
            this.reindexQueue.kick();
        }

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
        const root = await this.db.select().from(paths).where(isNull(paths.parentId)).get();
        if (root) return;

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
        const files = this.db.transaction((tx) => listed.flatMap((sheet) => this.deleteSubtreeInTx(tx, sheet.id)));
        for (const sheet of listed) {
            console.log(`[Mount] ${this.ownerId}: deleted the sheet "${sheet.name}", which Eigen 0.5.0 cannot read`);
        }

        this.runInBackground('removal of the old sheets', async () => {
            if (this.isPathBased && this.storage.deleteDir) {
                // Taken before the mount serves, so a create of a deleted sheet's name waits for its folder to go.
                await this.withTreeExclusive(() => this.removeFolders(files, folders));
                return;
            }
            for (const { id, file } of files) {
                // A mount close aborts its downloads and then waits for this loop, so the loop stops here.
                if (this.downloads.signal.aborted) return;
                await this.removeObject(id, file);
            }
        });
    }

    // ---- Reading the tree ----

    public async getRootFolder(): Promise<DrivePath | null> {
        const result = await this.db.select().from(paths).where(isNull(paths.parentId)).get();

        return result ? this.toDrivePath(result) : null;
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
        const row = this.findLiveChild(parentId, name.normalize('NFC'));
        return row ? this.toDrivePath(row) : null;
    }

    // Synchronous, so a create can check a name and reserve it with no await in between.
    public hasLiveChild(parentId: string, name: string): boolean {
        return this.findLiveChild(parentId, name.normalize('NFC')) !== null;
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
        let current: DrivePath | null = await this.getRootFolder();
        for (const seg of segments) {
            if (!current) return null;
            const child = await this.getChildByName(current.id, seg);
            if (!child || child.trashedAt) return null;
            current = child;
        }
        return current;
    }

    // Checked before a move or a WebDAV overwrite trashes anything. A move checks again in its row write.
    public async isSelfOrDescendant(ancestorId: string, candidateId: string): Promise<boolean> {
        if (ancestorId === candidateId) return true;
        let current = await this.getPath(candidateId);
        while (current?.parentId) {
            if (current.parentId === ancestorId) return true;
            current = await this.getPath(current.parentId);
        }
        return false;
    }

    public collectDescendantIds(parentId: string): string[] {
        return this.db.all<{ id: string }>(descendantIds(parentId)).map((row) => row.id);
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

    // The insides of a document container, such as its data.db and media, are never listed.
    public async getPathsByMimeType(mimeTypePrefix: string): Promise<DrivePath[]> {
        const results = await this.db
            .select()
            .from(paths)
            .where(
                and(
                    sql`${paths.mimeType} LIKE ${`${mimeTypePrefix}%`}`,
                    isNull(paths.trashedAt),
                    sql`${paths.parentId} NOT IN (${docContainerDescendantIds})`,
                ),
            )
            .all();
        return results.map((r) => this.toDrivePath(r));
    }

    // Trashed paths included. Given a folder, only the paths below it, and not the folder itself.
    public async getPathsWithACL(underFolderId?: string): Promise<DrivePath[]> {
        const results = await this.db
            .select()
            .from(paths)
            .where(
                and(
                    sql`${paths.acl} IS NOT NULL AND json_array_length(${paths.acl}) > 0`,
                    underFolderId ? sql`${paths.id} IN (${descendantIds(underFolderId)})` : undefined,
                ),
            )
            .all();
        return results.map((r) => this.toDrivePath(r));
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

    // Compared as the unique index compares, with SQLite's ASCII-only LOWER(). On `local` a name the disk folds further,
    // such as `Ä` onto `ä`, passes here, and the disk check of the write refuses it.
    private findLiveChild(parentId: string, name: string): typeof paths.$inferSelect | null {
        const row = this.db
            .select()
            .from(paths)
            .where(
                and(eq(paths.parentId, parentId), sql`LOWER(${paths.name}) = LOWER(${name})`, isNull(paths.trashedAt)),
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
            this.assertLiveFolder(folderId, parentId);
            // Checked under the lock, because on `local` a rename that took the lock first owns the
            // key this create would replace.
            this.assertUniqueName(parentId, name);
            if (this.isPathBased && this.storage.mkdir) {
                const key = await this.resolveWriteKey(parentId, fileValue);
                await this.claimCreateKey(parentId, key, folderId, name);
                await this.storage.mkdir(key);
            }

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
            this.uploadFromTemp(storageKey, tempId),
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
            this.assertLiveFolder(fileId, parentId);
            // Checked under the lock, because on `local` a rename that took the lock first owns the
            // key this create would replace.
            this.assertUniqueName(parentId, name);
            const storageKey = await this.resolveWriteKey(parentId, fileValue);
            await this.claimCreateKey(parentId, storageKey, fileId, name);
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
                    await this.removeObject(fileId, storageKey).catch((err) =>
                        console.error(`[Mount] Could not remove the object of failed create ${fileId}:`, err),
                    );
                }
                throw e;
            }
        });

        if (searchable) this.reindexQueue?.kick();

        return fileId;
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
    private async insertPathRow(values: typeof paths.$inferInsert): Promise<void> {
        try {
            this.db.transaction((tx) => {
                const error = this.targetFolderErrorInTx(tx, values.id, values.parentId ?? null);
                if (error) throw error;
                sizes.shiftSizesAround(tx, values.id, () => tx.insert(paths).values(values).run());
            });
        } catch (e) {
            rethrowPathWriteError(e, values.name);
        }
    }

    // On `local` a new key is the parent's key plus the name. Other backends use the file value as it is.
    private async resolveWriteKey(parentId: string, fileValue: string): Promise<string> {
        if (!this.isPathBased) return fileValue;
        const parentKey = await this.getStorageKey(parentId);
        return parentKey ? `${parentKey}/${fileValue}` : fileValue;
    }

    // The disk may fold a name the table check missed, such as ſ onto s. Bytes a crash left at the key go aside
    // first, or the write would replace them and a mkdir adopt them.
    private async claimCreateKey(parentId: string, key: string, id: string, name: string): Promise<void> {
        if (!this.isPathBased || !this.storage.rename) return;
        const occupant = await trash.renameTarget(this, parentId, key);
        if (occupant === 'live') {
            throw nameTakenError(name);
        }
        if (occupant === 'leftover') {
            await trash.moveAside(this.storage.rename.bind(this.storage), key, trashStorageKey(id, name));
        }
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
        if (updates.name !== undefined) {
            updates.name = validateName(updates.name);
        }
        const values: Partial<typeof paths.$inferInsert> = { ...updates };

        // The name the unique index may refuse the UPDATE on. It stays empty only when neither the name nor the
        // parent changes, and then the index can't fire.
        let targetName = updates.name ?? '';

        // Both branches below write the row this way. On `local` it runs once the bytes have moved, so
        // a refused disk rename writes nothing.
        const writeRow = async (): Promise<void> => {
            // A caller's updatedAt wins: collab stamps the time of the edit, not of the write.
            const set = { updatedAt: new Date(), ...values };
            const targetParentId = updates.parentId;
            try {
                if (updates.name === undefined && targetParentId === undefined) {
                    // An ACL goes only onto a live row, so a trash that landed after the caller's check never
                    // reaches a new sharee.
                    const live = updates.acl !== undefined ? isNull(paths.trashedAt) : undefined;
                    const written = await this.db
                        .update(paths)
                        .set(set)
                        .where(and(eq(paths.id, pathId), live))
                        .returning({ id: paths.id })
                        .get();
                    if (live && !written) throw new ApiError(404, 'File is in trash');
                } else {
                    // One synchronous transaction, so no trash or opposite move lands between the checks
                    // and the UPDATE.
                    this.db.transaction((tx) => {
                        this.assertMovableInTx(tx, pathId, targetParentId);
                        sizes.shiftSizesAround(tx, pathId, () =>
                            tx.update(paths).set(set).where(eq(paths.id, pathId)).run(),
                        );
                    });
                }
            } catch (e) {
                rethrowPathWriteError(e, targetName);
            }
        };

        let wroteUnderLock = false;
        if (updates.name !== undefined || updates.parentId !== undefined) {
            const current = await this.getPath(pathId);
            if (current) {
                const targetParent = updates.parentId ?? current.parentId;
                targetName = updates.name ?? current.name;
                const renameFn = this.storage.rename;
                if (this.isPathBased && renameFn) {
                    wroteUnderLock = true;
                    await this.withPathLock(pathId, () =>
                        this.withTreeExclusive(async () => {
                            const oldPath = await this.getStorageKey(pathId);
                            // Only the root has the empty key. A rename or move of the root writes nothing.
                            if (!oldPath) return;
                            if (updates.name !== undefined) {
                                values.file = targetName;
                            }
                            const parentKey = updates.parentId
                                ? await this.getStorageKey(updates.parentId)
                                : path.posix.dirname(oldPath);
                            const newPath = path.posix.join(parentKey, values.file ?? path.posix.basename(oldPath));
                            if (oldPath === newPath) {
                                await writeRow();
                                return;
                            }
                            // Checked before the bytes move. A disk rename would replace a sibling that raced
                            // in at the target, and a rename into its own subtree throws a bare EINVAL.
                            const parentId = updates.parentId ?? (await this.getPath(pathId))?.parentId;
                            const newName = path.posix.basename(newPath);
                            if (parentId) this.assertUniqueName(parentId, newName, pathId);
                            this.db.transaction((tx) => this.assertMovableInTx(tx, pathId, updates.parentId));
                            const rename = renameFn.bind(this.storage);
                            if (parentId) {
                                const occupant = await trash.renameTarget(this, parentId, newPath, oldPath);
                                if (occupant === 'live') {
                                    throw new ApiError(409, `"${newName}" is taken on disk by another item`);
                                }
                                if (occupant === 'leftover') {
                                    await trash.moveAside(rename, newPath, trashStorageKey(pathId, newName));
                                }
                            }
                            await renameThenWriteRow(rename, oldPath, newPath, writeRow);
                        }),
                    );
                } else if (targetParent) {
                    // On `local` the name is checked under the tree lock instead, so a rename queued ahead counts.
                    this.assertUniqueName(targetParent, targetName, pathId);
                }
            }
        }

        if (!wroteUnderLock) await writeRow();

        // getPath, not getActivePath, because collab still updates a trashed document's row while it closes.
        const updated = await this.getPath(pathId);
        if (!updated) throw new ApiError(404, 'Path not found');
        return updated;
    }

    public async deletePath(pathId: string): Promise<void> {
        const pathEntry = await this.getPath(pathId);
        if (!pathEntry) return;
        if (pathEntry.parentId === null) throw new ApiError(400, 'Cannot delete root folder');

        // A dirty database left open under the subtree would stage its dead key again on a later tick.
        await documentDb.closeCachedDbsUnder(this, pathId);

        // Rows go before bytes, so a crash leaves only bytes no row owns. A missing key, or no row deleted, means
        // another delete of the row got there first.
        if (pathEntry.type === 'file') {
            // Exclusive, because on `local` a create of this name writes this same key once the row is gone.
            await this.withTreeExclusive(async () => {
                const storageKey = await this.findStorageKey(pathId);
                if (storageKey === null) return;
                const deleted = this.db.transaction((tx) =>
                    sizes.shiftSizesAround(tx, pathId, () =>
                        tx.delete(paths).where(eq(paths.id, pathId)).returning({ id: paths.id }).get(),
                    ),
                );
                if (deleted) await this.removeObject(pathId, storageKey);
            });
        } else if (this.isPathBased && this.storage.deleteDir) {
            await this.withTreeExclusive(async () => {
                const storageKey = await this.findStorageKey(pathId);
                if (storageKey === null) return;
                const files = this.db.transaction((tx) => this.deleteSubtreeInTx(tx, pathId));
                await this.removeFolders(files, storageKey ? [storageKey] : []);
            });
        } else {
            // An id key does not depend on its folder, so every object goes after all the rows, as
            // for a single file.
            const files = this.db.transaction((tx) => this.deleteSubtreeInTx(tx, pathId));
            for (const { id, file } of files) await this.removeObject(id, file);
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

    // Why pathId can't go into targetParentId, or null. A trashed folder up to the root is a 404, because its permanent
    // delete would take the row with it. Depth counts from the deepest row under pathId.
    public targetFolderErrorInTx(tx: Tx, pathId: string, targetParentId: string | null): ApiError | null {
        let [{ depth }] = tx.all<{ depth: number }>(sql`
            WITH RECURSIVE below(id, level) AS (
                SELECT ${pathId}, 0
                UNION ALL
                SELECT p.id, b.level + 1 FROM paths p JOIN below b ON p.parentId = b.id
                    WHERE b.level < ${MAX_FOLDER_DEPTH}
            )
            SELECT MAX(level) AS depth FROM below
        `);
        let current = targetParentId;
        while (current) {
            if (current === pathId) {
                return new ApiError(400, 'Cannot move a folder into itself or its own descendant');
            }
            if (++depth > MAX_FOLDER_DEPTH) {
                return new ApiError(400, `Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep`);
            }
            const row = tx
                .select({ parentId: paths.parentId, trashedAt: paths.trashedAt })
                .from(paths)
                .where(eq(paths.id, current))
                .get();
            if (!row || row.trashedAt) return new ApiError(404, 'Folder not found');
            current = row.parentId;
        }
        return null;
    }

    // Deletes the folder and everything under it. It returns the deleted files, because only a file
    // owns a thumbnail and an object, and those go after the rows.
    private deleteSubtreeInTx(tx: Tx, folderId: string): { id: string; file: string }[] {
        const files: { id: string; file: string }[] = [];
        const deleteBelow = (parentId: string): void => {
            const children = tx
                .select({ id: paths.id, type: paths.type, file: paths.file })
                .from(paths)
                .where(eq(paths.parentId, parentId))
                .all();
            for (const child of children) {
                if (child.type === 'file') files.push({ id: child.id, file: child.file });
                else deleteBelow(child.id);
                tx.delete(paths).where(eq(paths.id, child.id)).run();
            }
        };
        sizes.shiftSizesAround(tx, folderId, () => {
            deleteBelow(folderId);
            tx.delete(paths).where(eq(paths.id, folderId)).run();
        });
        return files;
    }

    // On `local` the bytes of a deleted subtree are its folder and each file's thumbnail. The caller holds the tree
    // lock, because a create of a deleted name writes under the same folder.
    private async removeFolders(files: readonly { id: string }[], keys: readonly string[]): Promise<void> {
        for (const { id } of files) await deleteThumbnail(this.thumbsDir, id);
        for (const key of keys) {
            if (!(await this.storage.deleteDir?.(key))) {
                console.warn(`[Mount] ${this.ownerId}: deleted a folder, but its bytes at ${key} stay behind`);
            }
        }
    }

    // Every delete of one object ends here, such as a file's delete or a failed create. The queued upload
    // and its staged copy are canceled first, so a PUT in flight can't bring back the object this deletes.
    private async removeObject(pathId: string, storageKey: string): Promise<void> {
        await deleteThumbnail(this.thumbsDir, pathId);
        if (this.uploadQueue) await this.uploadQueue.cancel(storageKey);
        if (!(await this.storage.delete(storageKey))) {
            console.warn(`[Mount] deleted ${pathId}, but its object ${storageKey} stays behind`);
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

    public async permanentlyDeleteFromTrash(pathId: string): Promise<boolean> {
        return trash.permanentlyDeleteFromTrash(this, pathId);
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

    // With no row an id key is still the id, but a name path is a 404: the root's empty key would let a create
    // into a deleted folder write at the mount root.
    public async getStorageKey(pathId: string): Promise<string> {
        const storageKey = await this.findStorageKey(pathId);
        if (storageKey !== null) return storageKey;
        if (!this.isPathBased) return pathId;
        throw new ApiError(404, 'Path not found');
    }

    // Null once the row is gone. It is for a caller that races a permanent delete, which takes no path lock.
    public async findStorageKey(pathId: string): Promise<string | null> {
        if (!this.isPathBased) {
            const row = await this.db.select({ file: paths.file }).from(paths).where(eq(paths.id, pathId)).get();
            return row ? row.file || pathId : null;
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
                // Checked under both locks before any byte lands, so a trashed file keeps the bytes it was trashed
                // with, and of two saves from one base only the first writes.
                const etag = computeEtag(await this.getActivePath(pathId));
                if (ifMatch !== undefined && !matchesIfMatch(ifMatch, etag)) throw new StaleWriteError(etag);
                const storageKey = await this.getStorageKey(pathId);
                if (this.uploadQueue?.owesUpload(storageKey)) {
                    // The temp stays for the thumbnail, so the queue gets a copy.
                    const staging = this.uploadQueue.newStagingPath();
                    await fs.promises.copyFile(this.getTempPath(tempId), staging);
                    this.uploadQueue.enqueueStaged(storageKey, staging, false);
                } else {
                    await this.uploadFromTemp(storageKey, tempId);
                }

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
                    await this.removeObject(pathId, storageKey);
                    throw new ApiError(404, 'File not found');
                }
                if (searchable) this.reindexQueue?.kick();
                if (committed.trashedAt) throw new ApiError(404, 'File is in trash');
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

    public async replaceTempFrom(tempId: string, source: StorageFile): Promise<number> {
        return tempFiles.replaceTempFrom(this, tempId, source);
    }

    public async uploadFromTemp(storageKey: string, tempId: string): Promise<void> {
        return tempFiles.uploadFromTemp(this, storageKey, tempId);
    }

    public async cleanupTemp(tempId: string): Promise<void> {
        return tempFiles.cleanupTemp(this, tempId);
    }

    // ---- Locks ----

    public async withPathLock<T>(pathId: string, fn: () => Promise<T>): Promise<T> {
        while (this.pathLocks.has(pathId)) {
            await this.pathLocks.get(pathId);
        }
        const { promise, resolve } = Promise.withResolvers<void>();
        this.pathLocks.set(pathId, promise);
        try {
            return await fn();
        } finally {
            this.pathLocks.delete(pathId);
            resolve();
        }
    }

    // Null at once when the lock is held. On a free lock withPathLock takes it before its first await, so nothing
    // can slip in between.
    public async tryWithPathLock<T>(pathId: string, fn: () => Promise<T>): Promise<T | null> {
        if (this.pathLocks.has(pathId)) return null;
        return this.withPathLock(pathId, fn);
    }

    // A holder never takes the tree lock again: a shared lock inside a shared one deadlocks once an exclusive waits.
    public async withTreeShared<T>(fn: () => Promise<T>): Promise<T> {
        return this.isPathBased ? this.treeLock.shared(fn) : fn();
    }

    public async withTreeExclusive<T>(fn: () => Promise<T>): Promise<T> {
        return this.isPathBased ? this.treeLock.exclusive(fn) : fn();
    }

    // On `local` two creates of one name would write one name path, so the name is locked, folded as the disk folds.
    private async withCreateLock<T>(parentId: string, name: string, fn: () => Promise<T>): Promise<T> {
        if (!this.isPathBased) return fn();
        return this.withPathLock(`${parentId}/${foldName(name)}`, () => this.withTreeShared(fn));
    }

    // ---- Document databases and versions ----

    // Writes the empty schema to storage before it returns, so a later open finds it, even after a restart.
    public async createDatabase<S extends SchemaType>(
        config: DatabaseConfig<S>,
        pathId: string,
    ): Promise<ManagedDatabase<S>> {
        return documentDb.createDatabase(this, config, pathId);
    }

    // Runs fn with the database open, which then closes after a few idle minutes. A close that comes
    // meanwhile waits for fn. A missing storage object is a 410, never a fresh empty database.
    public async withDatabase<S extends SchemaType, T>(
        config: DatabaseConfig<S>,
        pathId: string,
        fn: (db: ManagedDatabase<S>) => Promise<T>,
    ): Promise<T> {
        return documentDb.withDatabase(this, config, pathId, fn);
    }

    // Opens the database and holds it until the caller lets go, such as an open collab document for
    // its whole life. It then closes after a few idle minutes, as after withDatabase.
    public async holdDatabase<S extends SchemaType>(
        config: DatabaseConfig<S>,
        pathId: string,
    ): Promise<DatabaseHold<S>> {
        return documentDb.holdDatabase(this, config, pathId);
    }

    public async closeDatabase(pathId: string, opts?: { skipFinalSnapshot?: boolean }): Promise<void> {
        return documentDb.closeDatabase(this, pathId, opts);
    }

    // So a byte copy of the container's storage holds the pending writes of its open databases.
    public async flushContainerDb(containerId: string): Promise<void> {
        for (const name of [CONTAINER_DATA_DB, CONTAINER_COMMENTS_DB]) {
            const database = await this.getChildByName(containerId, name);
            if (!database) continue;
            await documentDb.withDocumentDb(this, database.id, async (slot) => {
                await slot.db?.flush();
            });
        }
    }

    public async snapshotContainerDataDb(containerId: string, policy: RetentionPolicy): Promise<DrivePath> {
        return snapshot.snapshotContainerDataDb(this, containerId, policy);
    }

    // Like snapshotContainerDataDb, but it skips instead of waiting when the container is locked, so a
    // background snapshot never queues behind a save.
    public async trySnapshotContainerDataDb(
        containerId: string,
        policy: RetentionPolicy,
    ): Promise<'taken' | 'skipped'> {
        return snapshot.trySnapshotContainerDataDb(this, containerId, policy);
    }

    public async replaceContainerDataDb(containerId: string, sourcePath: string): Promise<void> {
        return snapshot.replaceContainerDataDb(this, containerId, sourcePath);
    }

    // ---- Content index and search ----

    public upsertPathContent(pathId: string, body: string): void {
        searchIndex.upsertPathContent(this, pathId, body);
    }

    public clearPathContent(pathId: string): void {
        searchIndex.clearPathContent(this, pathId);
    }

    public getContentDirtyPaths(reindexCapSeconds: number, limit: number): DrivePath[] {
        return searchIndex.getContentDirtyPaths(this, reindexCapSeconds, limit);
    }

    public earliestPendingReindexAt(reindexCapSeconds: number): number | null {
        return searchIndex.earliestPendingReindexAt(this, reindexCapSeconds);
    }

    public markContentDirty(pathId: string): void {
        searchIndex.markContentDirty(this, pathId);
        this.reindexQueue?.kick();
    }

    public clearContentDirty(pathId: string): void {
        searchIndex.clearContentDirty(this, pathId);
    }

    public markContentIndexed(pathId: string): void {
        searchIndex.markContentIndexed(this, pathId);
    }

    public searchPaths(opts: { q: string; limit: number }): DrivePath[] {
        return searchIndex.searchPaths(this, opts);
    }

    // ---- Sizes ----

    public async getFileTotals(): Promise<Pick<MountInfo, 'totalSize' | 'fileCount'>> {
        return sizes.getFileTotals(this);
    }
}

function locksFor(folder: string): FolderLocks {
    const locks = folderLocks.get(folder) ?? { paths: new Map(), tree: new RWLock() };
    folderLocks.set(folder, locks);
    return locks;
}
