import { expect, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { DrivePath } from '../../../../types/drive';
import type { Reference } from '../../../../types/owner';
import { parseReference } from '../../../../types/owner';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

// Nothing is looked up: a read that went out would hang.
spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(() => new Promise<Response>(() => {}), { preconnect: fetch.preconnect }),
);

const { driveKeys } = await import('../../../../core/drive/hooks/keys');
const { useDriveAccess } = await import('../../../../core/drive/hooks/use-drive-access');

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}

const OWNER = ref('Owner0123456789abcdefABCDEFghijk');
const ANNA = ref('Anna0123456789abcdefABCDEFghijkl');
// Anna's id in lower case names nobody, and so is not her.
const NOT_ANNA = ref(ANNA.toLowerCase());
const JAN = ref('jan@other.org');

const item = (p: Partial<DrivePath>): DrivePath => ({
    id: 'doc',
    name: 'Plan.eigendoc',
    mountId: 'default',
    type: 'doc',
    parentId: 'folder',
    ownerId: OWNER,
    mimeType: 'application/eigendoc',
    size: 0,
    hash: null,
    thumbnail: null,
    acl: null,
    visibility: 'private',
    visibilityExpiresAt: null,
    sharingRestricted: false,
    details: null,
    trashedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...p,
});

test('the owner is listed by their id at once, and every entry by the reference it stores', async () => {
    const folder = item({
        id: 'folder',
        name: 'Projects',
        type: 'folder',
        acl: [
            { id: ANNA, read: true, write: false },
            { id: NOT_ANNA, read: true, write: false },
        ],
    });
    const doc = item({
        acl: [
            { id: OWNER, read: true, write: true },
            { id: ANNA, read: true, write: true },
            { id: JAN, read: true, write: false },
        ],
    });
    const { latest, unmount } = await renderHook(
        () => useDriveAccess(doc, undefined, [folder]),
        new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    expect(latest.allEntries.map((entry) => [entry.id, entry.owner ?? false])).toEqual([
        [OWNER, true],
        [ANNA, false],
        [JAN, false],
        [NOT_ANNA, false],
    ]);
    await unmount();
});

type Access = { read: boolean; write: boolean };
type Case = { name: string; own?: Access; near: Access; far?: Access; rows: string[]; once: string };

const VIEWER = { read: true, write: false };
const EDITOR = { read: true, write: true };
const REMOVED = { read: false, write: false };

// `rows` is what the item and then the folders give, as the Share dialog tells it, and `once` the one row every other
// list shows.
test.each<Case>([
    { name: 'a folder that gives more', own: VIEWER, near: EDITOR, rows: ['viewer', 'editor /near'], once: 'editor' },
    {
        name: 'a folder that gives the same',
        own: EDITOR,
        near: EDITOR,
        rows: ['editor', 'editor /near'],
        once: 'editor',
    },
    { name: 'a folder that gives less', own: EDITOR, near: VIEWER, rows: ['editor', 'viewer /near'], once: 'editor' },
    { name: 'a farther folder that gives more', near: VIEWER, far: EDITOR, rows: ['editor /far'], once: 'editor' },
    { name: 'a nearer folder that gives more', near: EDITOR, far: VIEWER, rows: ['editor /near'], once: 'editor' },
    { name: 'two folders that give the same', near: VIEWER, far: VIEWER, rows: ['viewer /near'], once: 'viewer' },
    { name: 'a removal the folder undoes', own: REMOVED, near: VIEWER, rows: ['none', 'viewer /near'], once: 'viewer' },
])('$name', async ({ own, near, far, rows, once }) => {
    const acl = (access?: Access) => (access ? [{ id: ANNA, ...access }] : null);
    const above = [
        item({ id: 'far', name: 'far', type: 'folder', acl: acl(far) }),
        item({ id: 'near', name: 'near', type: 'folder', acl: acl(near) }),
    ];
    const { latest, unmount } = await renderHook(
        () => useDriveAccess(item({ acl: acl(own) }), undefined, above),
        new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    const role = (access: Access): string => (access.write ? 'editor' : access.read ? 'viewer' : 'none');
    expect([
        ...latest.directList.filter((row) => !row.owner).map(role),
        ...latest.inheritedList.map((row) => `${role(row)} /${row.sourceFolderName}`),
    ]).toEqual(rows);
    expect(latest.allEntries.filter((row) => !row.owner).map(role)).toEqual([once]);
    await unmount();
});

test("the item's own entry is no folder's grant, though the fetched chain ends in the item", async () => {
    const doc = item({ acl: [{ id: ANNA, ...VIEWER }] });
    const folder = item({ id: 'folder', name: 'Projects', type: 'folder', acl: [{ id: JAN, ...VIEWER }] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(driveKeys.breadcrumb(OWNER, doc.mountId, doc.id), [folder, doc]);
    const { latest, unmount } = await renderHook(() => useDriveAccess(doc), client);
    expect(latest.inheritedList.map((row) => [row.id, row.sourceFolderName])).toEqual([[JAN, 'Projects']]);
    await unmount();
});
