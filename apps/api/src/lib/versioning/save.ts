// Saves a version of a document that must not be skipped, such as one the user asks for in the history panel, or one
// before an import or a workbook's compaction replaces what the document holds. Drive.saveVersion calls it, and it
// answers the version as the history panel lists it.

import type { Snapshot } from '@workspace/lib/types/versioning';
import { ApiError } from '../core';
import type { Mount } from '../mount/mount';
import { DEFAULT_RETENTION } from './retention';
import { snapshotContainerDataDb } from './snapshot';
import { parseSnapshotTimestamp } from './timestamp';

export async function saveVersion(mount: Mount, containerId: string): Promise<Snapshot> {
    const created = await snapshotContainerDataDb(mount, containerId, DEFAULT_RETENTION);
    const createdAt = parseSnapshotTimestamp(created.name);
    if (!createdAt) throw new ApiError(500, `snapshot name ${created.name} unparseable`);
    return { id: created.id, name: created.name, createdAt, size: created.size };
}
