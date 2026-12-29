// The locks of one mount folder: a lock per path, which queues the writes to one row, and a tree lock, which on
// `local` keeps a rename or move from changing name paths under a write. Every Mount of one folder, such as a
// backup's or a rebuilt one, waits on the same locks, so they are kept by folder for the life of the process. Mount
// takes them through its own methods, such as withPathLock.

import { RWLock } from '../../utils/rw-lock';
import { foldName } from './names';

const byFolder = new Map<string, FolderLocks>();

export function folderLocks(folder: string): FolderLocks {
    let locks = byFolder.get(folder);
    if (!locks) {
        locks = new FolderLocks();
        byFolder.set(folder, locks);
    }
    return locks;
}

export class FolderLocks {
    public readonly tree = new RWLock();
    // One map holds three kinds of lock key: a path id, a path id behind `acl:` for its sharing, and a folder id with a
    // folded name for a create. Ids are UUIDs, so the kinds never collide. A key's promise is the end of its last call,
    // so each call waits for the one right before it.
    private readonly paths = new Map<string, Promise<void>>();

    public async withPath<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const before = this.paths.get(key);
        const { promise, resolve } = Promise.withResolvers<void>();
        this.paths.set(key, promise);
        try {
            if (before) await before;
            return await fn();
        } finally {
            if (this.paths.get(key) === promise) this.paths.delete(key);
            resolve();
        }
    }

    // Null at once when a call holds the lock or waits for it. On a free lock withPath takes it before its
    // first await, so nothing can slip in between.
    public async tryWithPath<T>(key: string, fn: () => Promise<T>): Promise<T | null> {
        if (this.paths.has(key)) return null;
        return this.withPath(key, fn);
    }

    // On `local` two creates of one name in one folder would write one name path, so the name is locked, folded as the
    // disk folds.
    public async withCreate<T>(parentId: string, name: string, fn: () => Promise<T>): Promise<T> {
        return this.withPath(`${parentId}/${foldName(name)}`, fn);
    }
}
