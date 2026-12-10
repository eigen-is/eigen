// The order a Drive listing draws its rows in, such as a folder, Trash or the file picker: by name with
// folders first, by date or by size, ties broken by name. Names compare as users see them, without the
// Eigen extension, so "B Chat" comes before "B Chat Two", and the full name breaks a tie between a doc
// and a sheet that share one. Each row's keys are read once before the sort, as a folder can hold thousands.

import { nameCollator } from '@workspace/lib/collator';
import type { DrivePath } from '@workspace/lib/types/drive';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import type { DriveSortDir, DriveSortKey } from '@workspace/lib/types/drive-view';

type SortRow = { path: DrivePath; shownName: string; folder: boolean; field: number };

export function sortDrivePaths(
    paths: readonly DrivePath[],
    sortKey: DriveSortKey,
    sortDir: DriveSortDir,
    // The date the listing shows, such as the time an item was trashed, where an item has one.
    dateOf?: (p: DrivePath) => Date | null,
): DrivePath[] {
    const sign = sortDir === 'desc' ? -1 : 1;
    const rows: SortRow[] = paths.map((path) => ({
        path,
        shownName: stripEigenExtension(path.name),
        folder: path.type === 'folder',
        field:
            sortKey === 'modified' ? (dateOf?.(path) ?? path.updatedAt).getTime() : sortKey === 'size' ? path.size : 0,
    }));
    rows.sort((a, b) => {
        // Only a name sort groups folders first, so a date or size column reads strictly in order.
        if (sortKey === 'name') {
            if (a.folder !== b.folder) return a.folder ? -1 : 1;
            return byName(a, b) * sign;
        }
        return (a.field - b.field) * sign || byName(a, b);
    });
    return rows.map((row) => row.path);
}

function byName(a: SortRow, b: SortRow): number {
    return nameCollator.compare(a.shownName, b.shownName) || nameCollator.compare(a.path.name, b.path.name);
}
