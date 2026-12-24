import { expect, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { DrivePath } from '../../../../types/drive';
import type { DriveVisibility, OpenAccess } from '../../../../types/drive-access';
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
const { publicKeys } = await import('../../../../core/public/hooks/keys');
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

test("what the folders above give is read from the parent's breadcrumb", async () => {
    const doc = item({ acl: [{ id: ANNA, ...VIEWER }] });
    const folder = item({ id: 'folder', name: 'Projects', type: 'folder', acl: [{ id: JAN, ...VIEWER }] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(driveKeys.breadcrumb(OWNER, doc.mountId, folder.id), [folder]);
    const { latest, unmount } = await renderHook(() => useDriveAccess(doc), client);
    expect(latest.inheritedList.map((row) => [row.id, row.sourceFolderName])).toEqual([[JAN, 'Projects']]);
    await unmount();
});

const MAY = new Date('2027-05-01T00:00:00Z');
const JUNE = new Date('2027-06-01T00:00:00Z');

type General = { visibility: DriveVisibility; visibilityExpiresAt?: Date };
type GeneralCase = {
    name: string;
    item?: Partial<DrivePath>;
    far?: General;
    near?: General;
    publicLinks?: boolean;
    folders: string[];
    open: string[];
};

const LINK: General = { visibility: 'link' };
const READ: General = { visibility: 'public-read' };
const WRITE: General = { visibility: 'public-write' };

// `folders` is what the folders above give, and `open` what is in force on the item, its own access included.
test.each<GeneralCase>([
    { name: 'nothing open anywhere is restricted', folders: [], open: [] },
    { name: 'the widest of several folders', far: LINK, near: READ, folders: ['link /far'], open: ['link /far'] },
    {
        name: 'a link and a signed-in link to edit are both shown, the link first',
        far: WRITE,
        near: LINK,
        folders: ['link /near', 'public-write /far'],
        open: ['link /near', 'public-write /far'],
    },
    { name: 'the nearest of two equal folders', far: LINK, near: LINK, folders: ['link /near'], open: ['link /near'] },
    {
        name: "the item's own access before an equal one of a folder",
        item: LINK,
        near: LINK,
        folders: ['link /near'],
        open: ['link'],
    },
    {
        name: "the item's own access before one of a folder that ends the same day",
        item: { visibility: 'link', visibilityExpiresAt: MAY },
        near: { visibility: 'link', visibilityExpiresAt: MAY },
        folders: ['link /near until 2027-05-01'],
        open: ['link until 2027-05-01'],
    },
    {
        name: "a folder's wider access instead of the item's own",
        item: READ,
        near: WRITE,
        folders: ['public-write /near'],
        open: ['public-write /near'],
    },
    {
        name: 'an ended access gives nothing',
        item: { visibility: 'private', visibilityExpiresAt: MAY },
        near: { visibility: 'private', visibilityExpiresAt: MAY },
        folders: [],
        open: [],
    },
    {
        name: 'a dated access does not cover one that lasts longer',
        item: { visibility: 'link', visibilityExpiresAt: MAY },
        far: READ,
        near: { visibility: 'public-write', visibilityExpiresAt: JUNE },
        folders: ['public-write /near until 2027-06-01', 'public-read /far'],
        open: ['link until 2027-05-01', 'public-write /near until 2027-06-01', 'public-read /far'],
    },
    {
        name: 'of two equal dated accesses the one that lasts longest',
        far: { visibility: 'link', visibilityExpiresAt: JUNE },
        near: { visibility: 'link', visibilityExpiresAt: MAY },
        folders: ['link /far until 2027-06-01'],
        open: ['link /far until 2027-06-01'],
    },
    {
        name: "while public links are off a folder's link gives nothing and hides nothing",
        far: READ,
        near: LINK,
        publicLinks: false,
        folders: ['public-read /far'],
        open: ['public-read /far'],
    },
    {
        name: "while public links are off the item's own link gives nothing and hides nothing",
        item: LINK,
        near: READ,
        publicLinks: false,
        folders: ['public-read /near'],
        open: ['public-read /near'],
    },
    {
        name: 'a chat in a folder with a link opens to signed-in people',
        item: { type: 'chat' },
        near: LINK,
        folders: ['public-read /near'],
        open: ['public-read /near'],
    },
])('General access: $name', async ({ item: own, far, near, publicLinks = true, folders, open }) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(publicKeys.config, { publicLinks });
    const above = [
        item({ id: 'far', name: 'far', type: 'folder', ...far }),
        item({ id: 'near', name: 'near', type: 'folder', ...near }),
    ];
    const { latest, unmount } = await renderHook(() => useDriveAccess(item({ ...own }), undefined, above), client);
    const words = (access: OpenAccess) =>
        access.visibility +
        (access.sourceFolderName ? ` /${access.sourceFolderName}` : '') +
        (access.visibilityExpiresAt ? ` until ${access.visibilityExpiresAt.toISOString().slice(0, 10)}` : '');
    expect(latest.folderAccess?.map(words)).toEqual(folders);
    expect(latest.openAccess?.map(words)).toEqual(open);
    await unmount();
});

test.each<{ name: string; chain?: DrivePath[]; parentId?: null; own: DriveVisibility; open?: DriveVisibility[] }>([
    { name: 'a private item is not known to be restricted while its chain loads', own: 'private' },
    { name: 'a private item shared without its folder is restricted', chain: [], own: 'private', open: [] },
    {
        name: 'a private item without a parent is restricted, with nothing to load',
        parentId: null,
        own: 'private',
        open: [],
    },
    { name: "an item's own access is known at once", own: 'link', open: ['link'] },
])('$name', async ({ chain, parentId = 'folder', own, open }) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // What the server answers for a folder the user may not read.
    if (chain) client.setQueryData(driveKeys.breadcrumb(OWNER, 'default', 'folder'), chain);
    const { latest, unmount } = await renderHook(() => useDriveAccess(item({ visibility: own, parentId })), client);
    expect(latest.openAccess?.map((access): string => access.visibility)).toEqual(open);
    await unmount();
});
