// The key-by-key delete a storage backend uses when its store has no delete of many keys at once, such as the
// local disk, or for a key a batch can't carry. It keeps a bounded number of deletes in flight, and a mount uses
// the same bound for the thumbnails it removes beside a folder's files.

import { runInChunks } from '../core';
import type { StorageBackend } from './types';

// Enough to keep the disk or the bucket busy without queueing a whole folder's deletes at once.
export const DELETES_IN_FLIGHT = 64;

// Answers the keys that stay behind, as StorageBackend.deleteMany does.
export function deleteEach(backend: StorageBackend, keys: readonly string[]): Promise<string[]> {
    return runInChunks(keys, DELETES_IN_FLIGHT, async (chunk) => {
        const deleted = await Promise.all(chunk.map((key) => backend.delete(key)));
        return chunk.filter((_, i) => !deleted[i]);
    });
}
