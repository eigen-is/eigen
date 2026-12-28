// File access under one base folder, such as a home's folder or the server's data folder. Every path resolves within
// the base, so a caller can't reach outside it. Besides plain reads and writes it offers the durable forms, which
// fsync the bytes and the folder, and atomic writes, which a reader sees whole or not at all.

import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import type { BunFile } from 'bun';
import { resolveWithinBase } from './path-utils';

// The bytes a storage write takes. A file under a base folder may also be written from a string.
export type WriteData = Buffer | Uint8Array | ArrayBuffer | BunFile;
type FileData = WriteData | string;

// Once per process: the mount is the same for every home, so a line per message would be the whole log.
let warnedDirSyncUnsupported = false;

// What marks a staged file as `writeAtomic`'s, for the writer and the sweep alike.
const ATOMIC_TEMP_INFIX = '.tmp-';
// A staged file older than this is a crash's leftover, never a write still in flight.
export const STALE_TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// "The file is gone" is the only fs error a caller may treat as an outcome. Any other error is a real failure.
export function isEnoent(e: unknown): boolean {
    return e instanceof Error && 'code' in e && e.code === 'ENOENT';
}

// Whether a failed stat proves that no file is there: nothing can be below a file, or carry a name too long for the disk.
function provesNoFile(e: unknown): boolean {
    return isEnoent(e) || (e instanceof Error && 'code' in e && (e.code === 'ENOTDIR' || e.code === 'ENAMETOOLONG'));
}

// Unlike `existsSync`, false for a file it can't check, such as on EACCES: it may well be there.
export function isGone(fullPath: string): boolean {
    try {
        fs.statSync(fullPath);
        return false;
    } catch (error) {
        return provesNoFile(error);
    }
}

// Only a missing file gives null: an unlink or a rename that worked gives undefined.
export async function unlessGone<T>(operation: Promise<T>): Promise<T | null> {
    try {
        return await operation;
    } catch (error) {
        if (isEnoent(error)) return null;
        throw error;
    }
}

export class LocalFilesystem {
    private readonly baseDir: string;

    public constructor(baseDir: string) {
        this.baseDir = path.resolve(baseDir);
        fs.mkdirSync(this.baseDir, { recursive: true });
    }

    public async write(filePath: string, data: FileData): Promise<number> {
        const fullPath = this.getFilePath(filePath);
        await fsPromises.mkdir(path.dirname(fullPath), { recursive: true });
        return await Bun.write(fullPath, data);
    }

    // A rename or an unlink is durable only once its folder is fsynced, and a mount that refuses that fsync must not fail
    // the rename, so the refusal is only logged. macOS without F_FULLFSYNC flushes only to the drive's cache.
    public async syncDir(dirPath: string): Promise<void> {
        try {
            await this.sync(dirPath, 'r');
        } catch (error) {
            if (!warnedDirSyncUnsupported) {
                warnedDirSyncUnsupported = true;
                console.warn('Directory fsync failed; renames on this file system are not crash-safe:', error);
            }
        }
    }

    // The bytes must be on the platter before any name points at them. A backdated mtime is set before the fsync, so
    // the fsync keeps it too.
    public async writeDurable(filePath: string, data: FileData, modifiedAt?: Date): Promise<number> {
        try {
            const size = await this.write(filePath, data);
            if (modifiedAt) await fsPromises.utimes(this.getFilePath(filePath), modifiedAt, modifiedAt);
            await this.sync(filePath, 'r+');
            return size;
        } catch (error) {
            // No name points at a partial staged file yet, so it goes here.
            await fsPromises.unlink(this.getFilePath(filePath)).catch(() => {});
            throw error;
        }
    }

    // Only the destination folder is fsynced. A staging name that nothing indexes is swept anyway, so a second fsync
    // would only slow every delivery.
    public async renameDurable(oldPath: string, newPath: string): Promise<void> {
        await this.rename(oldPath, newPath);
        await this.syncDir(path.dirname(newPath));
    }

    // A file that is already gone is the outcome the caller wanted. The fsync stops a power loss from bringing the name
    // back.
    public async unlinkDurable(filePath: string): Promise<void> {
        await unlessGone(fsPromises.unlink(this.getFilePath(filePath)));
        await this.syncDir(path.dirname(filePath));
    }

    // A reader only ever sees the whole old file or the whole new one. The temp name starts with a `.`, so a sweep finds
    // it.
    public async writeAtomic(filePath: string, data: Buffer | Uint8Array | string): Promise<void> {
        const name = `.${path.basename(filePath)}${ATOMIC_TEMP_INFIX}${crypto.randomUUID()}`;
        await this.replaceThrough(path.join(path.dirname(filePath), name), filePath, data);
    }

    // The bytes go to the side file and are fsynced, and one rename puts them at the path. A process death before the
    // unlink leaves the side file for a sweep.
    public async replaceThrough(sidePath: string, filePath: string, data: FileData): Promise<number> {
        const size = await this.writeDurable(sidePath, data);
        try {
            await this.renameDurable(sidePath, filePath);
        } catch (error) {
            await fsPromises.unlink(this.getFilePath(sidePath)).catch(() => {});
            throw error;
        }
        return size;
    }

    public async sweepAtomicTemps(dir: string, maxAgeMs: number): Promise<void> {
        await this.sweepStale(dir, maxAgeMs, (name) => name.startsWith('.') && name.includes(ATOMIC_TEMP_INFIX));
    }

    // A young file may be a write about to rename. Its age is the change time, which no writer can set, where
    // writeDurable can backdate the mtime. Through unlink, because `delete` would also remove an emptied parent.
    public async sweepStale(
        dir: string,
        maxAgeMs: number,
        swept: (name: string) => boolean = () => true,
    ): Promise<void> {
        const now = Date.now();
        for (const name of await this.list(dir)) {
            if (!swept(name)) continue;
            const filePath = path.join(dir, name);
            try {
                if (now - (await this.stat(filePath)).ctimeMs > maxAgeMs) await this.unlink(filePath);
            } catch (error) {
                if (!isEnoent(error)) throw error;
            }
        }
    }

    public async delete(filePath: string): Promise<boolean> {
        try {
            const fullPath = this.getFilePath(filePath);
            await fsPromises.unlink(fullPath);
            await this.cleanupEmptyDirs(path.dirname(fullPath));
            return true;
        } catch (error) {
            if (!isEnoent(error)) console.error(`Failed to delete file ${filePath}:`, error);
            return false;
        }
    }

    public async exists(filePath: string): Promise<boolean> {
        return (await this.size(filePath)) !== null;
    }

    // For a library that opens a file by name instead of through this class, such as bun:sqlite. The path is still
    // resolved within the base.
    public absolutePath(filePath: string): string {
        return this.getFilePath(filePath);
    }

    // Null for a missing file or a folder. A file it can't check, such as on EACCES, throws, as it may well be there.
    public async size(filePath: string): Promise<number | null> {
        try {
            const stat = await this.stat(filePath);
            return stat.isFile() ? stat.size : null;
        } catch (error) {
            if (provesNoFile(error)) return null;
            throw error;
        }
    }

    public async list(dirPath: string): Promise<string[]> {
        const fullPath = this.getFilePath(dirPath);
        try {
            const entries = await fsPromises.readdir(fullPath, { withFileTypes: true });
            return entries.filter((e) => e.isFile()).map((e) => e.name);
        } catch {
            return [];
        }
    }

    public async mkdir(dirPath: string): Promise<void> {
        await fsPromises.mkdir(this.getFilePath(dirPath), { recursive: true });
    }

    // Unlike a write, a rename makes no folder, so a target folder that is gone stays gone and the rename fails.
    public async rename(oldPath: string, newPath: string): Promise<void> {
        await fsPromises.rename(this.getFilePath(oldPath), this.getFilePath(newPath));
    }

    public async dirExists(dirPath: string): Promise<boolean> {
        const fullPath = this.getFilePath(dirPath);
        try {
            const stat = await fsPromises.stat(fullPath);
            return stat.isDirectory();
        } catch {
            return false;
        }
    }

    public async dirSize(dirPath: string): Promise<number> {
        const fullPath = this.getFilePath(dirPath);
        let totalSize = 0;
        try {
            const entries = await fsPromises.readdir(fullPath, { withFileTypes: true });
            for (const entry of entries) {
                const entryPath = path.join(fullPath, entry.name);
                if (entry.isFile()) {
                    const stat = await fsPromises.stat(entryPath);
                    totalSize += stat.size;
                } else if (entry.isDirectory()) {
                    totalSize += await this.dirSize(path.join(dirPath, entry.name));
                }
            }
        } catch {}
        return totalSize;
    }

    public async readdir(dirPath: string): Promise<string[]>;
    public async readdir(dirPath: string, options: { withFileTypes: true }): Promise<fs.Dirent[]>;
    public async readdir(dirPath: string, options?: { withFileTypes?: boolean }): Promise<string[] | fs.Dirent[]> {
        const fullPath = this.getFilePath(dirPath);
        if (options?.withFileTypes) {
            return await fsPromises.readdir(fullPath, { withFileTypes: true });
        }
        return await fsPromises.readdir(fullPath);
    }

    public async stat(filePath: string): Promise<fs.Stats> {
        const fullPath = this.getFilePath(filePath);
        return await fsPromises.stat(fullPath);
    }

    public async unlink(filePath: string): Promise<void> {
        const fullPath = this.getFilePath(filePath);
        await fsPromises.unlink(fullPath);
    }

    public file(filePath: string): BunFile {
        return Bun.file(this.getFilePath(filePath));
    }

    public watch(relativePath: string, callback: fs.WatchListener<string>): fs.FSWatcher {
        return fs.watch(this.getFilePath(relativePath), callback);
    }

    private getFilePath(filePath: string): string {
        return resolveWithinBase(this.baseDir, filePath);
    }

    // An fsync through a handle of its own flushes what any handle wrote. Windows flushes a file only through a handle
    // that may write it, and Linux opens a folder only to read it.
    private async sync(filePath: string, flags: 'r' | 'r+'): Promise<void> {
        const handle = await fsPromises.open(this.getFilePath(filePath), flags);
        try {
            await handle.sync();
        } finally {
            await handle.close();
        }
    }

    private async cleanupEmptyDirs(dirPath: string): Promise<void> {
        if (dirPath === this.baseDir || !dirPath.startsWith(this.baseDir + path.sep)) {
            return;
        }
        try {
            const entries = await fsPromises.readdir(dirPath);
            if (entries.length === 0) {
                await fsPromises.rmdir(dirPath);
                await this.cleanupEmptyDirs(path.dirname(dirPath));
            }
        } catch {}
    }
}
