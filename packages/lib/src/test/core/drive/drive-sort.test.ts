import { describe, expect, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import type { DriveSortDir, DriveSortKey } from '@workspace/lib/types/drive-view';
import { DRIVE_SORT_KEYS } from '@workspace/lib/types/drive-view';
import { sortDrivePaths } from '../../../core/drive/drive-sort';

function item(p: Partial<DrivePath> & { name: string }): DrivePath {
    return {
        id: p.name,
        mountId: 'm',
        name: p.name,
        type: p.type ?? 'file',
        parentId: null,
        ownerId: 'o',
        mimeType: p.type === 'folder' ? 'folder' : 'text/plain',
        size: p.size ?? 0,
        hash: null,
        thumbnail: null,
        acl: null,
        visibility: 'private',
        visibilityExpiresAt: null,
        endedVisibility: null,
        sharingRestricted: false,
        details: null,
        trashedAt: null,
        createdAt: new Date(0),
        updatedAt: p.updatedAt ?? new Date(0),
    } as DrivePath;
}

// The comparator sortDrivePaths replaced, comparing names afresh on every call, kept as the order it must match.
function oldComparator(
    sortKey: DriveSortKey,
    sortDir: DriveSortDir,
    getModified: (p: DrivePath) => Date = (p) => p.updatedAt,
): (a: DrivePath, b: DrivePath) => number {
    const byName = (a: DrivePath, b: DrivePath) =>
        stripEigenExtension(a.name).localeCompare(stripEigenExtension(b.name), undefined, {
            numeric: true,
            sensitivity: 'base',
        }) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    const sign = sortDir === 'desc' ? -1 : 1;
    return (a, b) => {
        if (sortKey === 'name') {
            if (a.type === 'folder' && b.type !== 'folder') return -1;
            if (a.type !== 'folder' && b.type === 'folder') return 1;
        }
        let field = 0;
        if (sortKey === 'name') field = byName(a, b);
        else if (sortKey === 'modified') field = getModified(a).getTime() - getModified(b).getTime();
        else field = a.size - b.size;
        if (field !== 0) return field * sign;
        return byName(a, b);
    };
}

describe('sortDrivePaths', () => {
    test('every sort key and direction orders a varied listing as the old comparator did', () => {
        const names = [
            'Plan.eigendoc',
            'Plan.eigensheets',
            'plan',
            'B Chat.eigenchat',
            'B Chat Two.eigenchat',
            'Émile',
            'emile 2',
            'Zebra',
            'zebra.txt',
            'file 10',
            'file 9',
            'file 1',
            '2024 budget.eigensheets',
            'Ölbaum',
            'résumé.pdf',
            'Resume',
            '#tags',
            'Ωmega',
        ];
        const paths = names.map((name, i) => ({
            ...item({
                name,
                type: i % 4 === 0 ? 'folder' : 'file',
                size: (i % 3) * 100,
                updatedAt: new Date((i % 5) * 1000),
            }),
            trashedAt: new Date(((i * 7) % 4) * 1000),
        }));
        const byTrashed = (p: DrivePath) => p.trashedAt ?? p.updatedAt;
        for (const key of DRIVE_SORT_KEYS) {
            for (const dir of ['asc', 'desc'] as const) {
                for (const input of [paths, paths.toReversed()]) {
                    const expected = [...input].sort(oldComparator(key, dir)).map((p) => p.name);
                    expect(sortDrivePaths(input, key, dir).map((p) => p.name)).toEqual(expected);
                    const expectedTrash = [...input].sort(oldComparator(key, dir, byTrashed)).map((p) => p.name);
                    expect(sortDrivePaths(input, key, dir, byTrashed).map((p) => p.name)).toEqual(expectedTrash);
                }
            }
        }
    });

    test('leaves the listing it is handed as it was', () => {
        const input = [item({ name: 'b' }), item({ name: 'a' })];
        sortDrivePaths(input, 'name', 'asc');
        expect(input.map((p) => p.name)).toEqual(['b', 'a']);
    });

    test('name sort groups folders before files regardless of dir', () => {
        const folder = item({ name: 'zzz', type: 'folder' });
        const file = item({ name: 'aaa', type: 'file' });
        for (const dir of ['asc', 'desc'] as const) {
            const sorted = sortDrivePaths([file, folder], 'name', dir);
            expect(sorted[0].name).toBe('zzz');
        }
    });

    test('name asc is case-insensitive A→Z; desc reverses', () => {
        const a = [item({ name: 'banana' }), item({ name: 'Apple' }), item({ name: 'cherry' })];
        expect(sortDrivePaths(a, 'name', 'asc').map((x) => x.name)).toEqual(['Apple', 'banana', 'cherry']);
        expect(sortDrivePaths(a, 'name', 'desc').map((x) => x.name)).toEqual(['cherry', 'banana', 'Apple']);
    });

    test('name sorts the numbers in names by value, so "File 2" comes before "File 10"', () => {
        const names = ['File 10', 'File 2', 'File 1'].map((name) => item({ name }));
        expect(sortDrivePaths(names, 'name', 'asc').map((x) => x.name)).toEqual(['File 1', 'File 2', 'File 10']);
    });

    test('name sorts the names users see, without the Eigen extension', () => {
        const longer = item({ name: 'B Chat Two.eigenchat' });
        const shorter = item({ name: 'B Chat.eigenchat' });
        expect(sortDrivePaths([longer, shorter], 'name', 'asc').map((x) => x.name)).toEqual([
            'B Chat.eigenchat',
            'B Chat Two.eigenchat',
        ]);
    });

    test('two names that differ only in the Eigen extension keep one order, whichever comes in first', () => {
        const doc = item({ name: 'Plan.eigendoc' });
        const sheet = item({ name: 'Plan.eigensheets' });
        for (const input of [
            [doc, sheet],
            [sheet, doc],
        ]) {
            expect(sortDrivePaths(input, 'name', 'asc').map((x) => x.name)).toEqual([
                'Plan.eigendoc',
                'Plan.eigensheets',
            ]);
        }
    });

    test('modified intermixes folders and files by date (Finder-style)', () => {
        const oldFolder = item({ name: 'oldFolder', type: 'folder', updatedAt: new Date(1000) });
        const newFile = item({ name: 'newFile', type: 'file', updatedAt: new Date(9000) });
        expect(sortDrivePaths([oldFolder, newFile], 'modified', 'desc').map((x) => x.name)).toEqual([
            'newFile',
            'oldFolder',
        ]);
        expect(sortDrivePaths([oldFolder, newFile], 'modified', 'asc').map((x) => x.name)).toEqual([
            'oldFolder',
            'newFile',
        ]);
    });

    test('size intermixes folders and files by byte value', () => {
        const bigFolder = item({ name: 'bigFolder', type: 'folder', size: 9000 });
        const smallFile = item({ name: 'smallFile', type: 'file', size: 10 });
        expect(sortDrivePaths([bigFolder, smallFile], 'size', 'desc').map((x) => x.name)).toEqual([
            'bigFolder',
            'smallFile',
        ]);
        expect(sortDrivePaths([bigFolder, smallFile], 'size', 'asc').map((x) => x.name)).toEqual([
            'smallFile',
            'bigFolder',
        ]);
    });

    test('modified sorts by updatedAt', () => {
        const older = item({ name: 'older', updatedAt: new Date(1000) });
        const newer = item({ name: 'newer', updatedAt: new Date(9000) });
        expect(sortDrivePaths([older, newer], 'modified', 'desc')[0].name).toBe('newer');
        expect(sortDrivePaths([newer, older], 'modified', 'asc')[0].name).toBe('older');
    });

    test('modified honors a custom date accessor (trash sorts by trashedAt)', () => {
        const a = { ...item({ name: 'a', updatedAt: new Date(9000) }), trashedAt: new Date(1000) };
        const b = { ...item({ name: 'b', updatedAt: new Date(1000) }), trashedAt: new Date(9000) };
        expect(sortDrivePaths([a, b], 'modified', 'desc', (p) => p.trashedAt)[0].name).toBe('b');
    });

    test("an item without the accessor's date sorts by its updatedAt", () => {
        const trashed = { ...item({ name: 'trashed', updatedAt: new Date(1000) }), trashedAt: new Date(5000) };
        const undated = item({ name: 'undated', updatedAt: new Date(9000) });
        expect(sortDrivePaths([trashed, undated], 'modified', 'desc', (p) => p.trashedAt)[0].name).toBe('undated');
    });

    test('size sorts numerically', () => {
        const small = item({ name: 'small', size: 10 });
        const big = item({ name: 'big', size: 9000 });
        expect(sortDrivePaths([small, big], 'size', 'desc')[0].name).toBe('big');
    });

    test('ties break by name ascending for a stable order', () => {
        const a = item({ name: 'a', size: 5 });
        const b = item({ name: 'b', size: 5 });
        expect(sortDrivePaths([b, a], 'size', 'desc').map((x) => x.name)).toEqual(['a', 'b']);
    });
});
