// The folder browser inside the pickers, drawn for real under its real hosts: a folder picker such as Move to, the
// Location field alone, and the file picker. Each opens where its host says, or at the drive's root, a folder or a
// mount click moves it and the host's confirm gets that place, a host that moves moves the browser, and New folder
// creates in the folder shown. A folder or a drive that fails to load says why, and never that it is empty. A phone's
// drive select offers the mount column's drives. Only the Drive reads are faked, by a small tree held here.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import type { DriveLocationValue } from '@workspace/lib/types/drive-view';
import { closingDialog, holdClosingDialogs } from '../../closing-dialog';
import { drivePath } from '../../drive-path';
import { field, type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { pressEnter } from '../../press-enter';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const ME = 'me';
const TEAM_ID = 'design0123456789abcdefghijklmnop';
const TEAM = `team_${TEAM_ID}`;
const TEAM_MOUNT = 'design-drive';
const folder = (id: string, name: string, parentId: string | null, ownerId = ME, mountId = 'default') =>
    drivePath({ id, name, parentId, ownerId, mountId, mimeType: DRIVE_MIME_FOLDER, type: 'folder' });
const notes = drivePath({ id: 'notes', name: 'Notes.txt', parentId: 'root', ownerId: ME, mimeType: 'text/plain' });
const TREE = [
    folder('root', 'Drive', null),
    folder('docs', 'Docs', 'root'),
    folder('plans', 'Plans', 'docs'),
    folder('q3', 'Q3', 'plans'),
    notes,
    folder('design-root', 'Design drive', null, TEAM, TEAM_MOUNT),
    folder('briefs', 'Briefs', 'design-root', TEAM, TEAM_MOUNT),
];
let tree: DrivePath[] = [];
// The mounts whose root has not loaded yet.
const loadingRoots = new Set<string>();
// The folders, and the mounts by their root, that can't be read.
const broken = new Set<string>();
const created: unknown[] = [];
const rootReads: string[] = [];
beforeEach(() => {
    tree = [...TREE];
    loadingRoots.clear();
    broken.clear();
    created.length = 0;
    rootReads.length = 0;
});

const inDrive = (ownerId: string, mountId: string) =>
    tree.filter((p) => p.ownerId === ownerId && p.mountId === mountId);
function chain(ownerId: string, mountId: string, id: string): DrivePath[] {
    const path = inDrive(ownerId, mountId).find((p) => p.id === id);
    if (!path) return [];
    return path.parentId ? [...chain(ownerId, mountId, path.parentId), path] : [path];
}

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realHome = { ...(await import('@workspace/lib/home')) };
const session = { user: { id: ME } };
const teams = [{ id: TEAM_ID, name: 'Design', mounts: [{ id: TEAM_MOUNT, name: 'Design drive' }], members: [] }];
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useDriveViewPreferences: () => ({ sortKey: 'name', sortDir: 'asc' }),
    useSharedPaths: () => ({ data: [] }),
    useRootFolder: (ownerId: string, mountId: string) => {
        // As the real hook, which reads nothing without an owner.
        if (ownerId) rootReads.push(`${ownerId}/${mountId}`);
        const root = inDrive(ownerId, mountId).find((p) => p.parentId === null);
        if (broken.has(mountId)) return { data: undefined, error: new Error('Storage is gone') };
        return { data: loadingRoots.has(mountId) ? undefined : root, error: null };
    },
    useFolderContent: (ownerId: string, mountId: string, id: string) => ({
        data: id && !broken.has(id) ? inDrive(ownerId, mountId).filter((p) => p.parentId === id) : undefined,
        error: broken.has(id) ? new Error('Storage is gone') : null,
    }),
    useBreadcrumb: (ownerId: string, mountId: string, id: string | undefined) => ({
        data: id ? chain(ownerId, mountId, id) : undefined,
    }),
    useCreateFolder: () => ({
        mutateAsync: async (variables: { ownerId: string; mountId: string; parentId: string; folderName: string }) => {
            created.push(variables);
            const made = folder('made', variables.folderName, variables.parentId, variables.ownerId, variables.mountId);
            tree.push(made);
            return made;
        },
    }),
}));
mock.module('@workspace/lib/home', () => ({ ...realHome, useMyTeams: () => ({ data: teams }) }));
// happy-dom lays nothing out, and the table's virtualizer draws no row in a scroller 0 px tall.
const elementPrototype = HTMLElement.prototype;
const clientHeight = Object.getOwnPropertyDescriptor(elementPrototype, 'clientHeight');
Object.defineProperty(elementPrototype, 'clientHeight', { configurable: true, get: () => 600 });
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/home', () => realHome);
    if (clientHeight) Object.defineProperty(elementPrototype, 'clientHeight', clientHeight);
});

const { act, createElement, useState } = await import('react');
const { DriveFilePicker } = await import('../../../components/drive/drive-file-picker');
const { DriveLocationField } = await import('../../../components/drive/drive-location-field');
const { DriveLocationPicker } = await import('../../../components/drive/drive-location-picker');

let unmount = async () => {};
afterEach(() => unmount());

const rows = () => [...document.querySelectorAll('[role="row"].eigen-list-item')];
const rowNames = () => rows().map((row) => row.querySelector('.truncate')?.textContent);
// The crumbs of the first crumb row drawn: the Location bar's in a folder picker, the browser's own in the file picker.
const crumbs = () =>
    [...(document.querySelector('[data-slot="breadcrumb-list"]')?.querySelectorAll('a, [aria-current]') ?? [])].map(
        (crumb) => crumb.textContent,
    );
// The phone's drive select is a button named for its drive too, so it is left out.
const buttonNamed = (label: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>('button:not([data-slot="select-trigger"])')].filter(
        (b) => b.textContent === label || b.getAttribute('aria-label') === label,
    );
    const button = found.at(-1);
    if (!button) throw new Error(`no ${label} button`);
    return button;
};
const click = (target: Element | undefined) =>
    act(async () => {
        if (!target) throw new Error('nothing to click');
        target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
const clickRow = (name: string) => click(rows()[rowNames().indexOf(name)]);
const clickCrumb = (name: string) =>
    click([...document.querySelectorAll('[data-slot="breadcrumb-link"]')].find((c) => c.textContent === name));
const activeMount = () => document.querySelector('button.text-primary')?.textContent;

// A folder picker as Move to, Copy to and Save to Drive open it. `moveTo` is its host opening it somewhere else.
type Defaults = { defaultOwnerId?: string; defaultMountId?: string; defaultFolderId?: string };
const onConfirm = mock((_location: DriveLocationValue & { name?: string }) => {});
let moveTo: (defaults: Defaults) => void = () => {};
function FolderPickerHost({ defaults, open = true }: { defaults: Defaults; open?: boolean }) {
    const [current, setCurrent] = useState(defaults);
    moveTo = setCurrent;
    return createElement(DriveLocationPicker, {
        open,
        onOpenChange: () => {},
        mode: 'folder',
        title: 'Move to',
        confirmLabel: 'Select',
        onConfirm,
        ...current,
    });
}
async function openFolderPicker(defaults: Defaults = {}) {
    onConfirm.mockClear();
    ({ unmount } = await renderInDocument(createElement(FolderPickerHost, { defaults })));
}
// What the picker's confirm button hands its host now.
async function confirmed() {
    onConfirm.mockClear();
    await click(buttonNamed('Select'));
    return onConfirm.mock.calls.map(([location]) => location);
}

test('a folder picker opens in the folder its host names', async () => {
    await openFolderPicker({ defaultFolderId: 'docs' });
    expect(rowNames()).toEqual(['Plans']);
    expect(crumbs()).toEqual(['Drive', 'Docs']);
    expect(activeMount()).toBe('Drive');
    expect(await confirmed()).toEqual([{ ownerId: ME, mountId: 'default', folderId: 'docs' }]);
});

test('a folder picker with no folder named opens at the root, and confirms the root', async () => {
    await openFolderPicker();
    expect(rowNames()).toEqual(['Docs', 'Notes.txt']);
    expect(crumbs()).toEqual(['Drive']);
    expect(await confirmed()).toEqual([{ ownerId: ME, mountId: 'default', folderId: 'root' }]);
});

test('a folder picker opens in another drive when its host names one', async () => {
    await openFolderPicker({ defaultOwnerId: TEAM, defaultMountId: TEAM_MOUNT });
    expect(rowNames()).toEqual(['Briefs']);
    expect(activeMount()).toBe('Design drive');
    expect(await confirmed()).toEqual([{ ownerId: TEAM, mountId: TEAM_MOUNT, folderId: 'design-root' }]);
});

test('a click on a folder opens it, and the picker confirms it', async () => {
    await openFolderPicker();
    await clickRow('Docs');
    expect(rowNames()).toEqual(['Plans']);
    expect(crumbs()).toEqual(['Drive', 'Docs']);
    expect(await confirmed()).toEqual([{ ownerId: ME, mountId: 'default', folderId: 'docs' }]);
    // A file is no destination: its row does nothing.
    await clickCrumb('Drive');
    await clickRow('Notes.txt');
    expect(rowNames()).toEqual(['Docs', 'Notes.txt']);
    expect(await confirmed()).toEqual([{ ownerId: ME, mountId: 'default', folderId: 'root' }]);
});

test('a click on a mount opens that drive at its root, and the picker confirms the root', async () => {
    await openFolderPicker({ defaultFolderId: 'docs' });
    await click(buttonNamed('Design drive'));
    expect(rowNames()).toEqual(['Briefs']);
    expect(crumbs()).toEqual(['Design drive']);
    expect(activeMount()).toBe('Design drive');
    expect(await confirmed()).toEqual([{ ownerId: TEAM, mountId: TEAM_MOUNT, folderId: 'design-root' }]);
    await clickRow('Briefs');
    expect(await confirmed()).toEqual([{ ownerId: TEAM, mountId: TEAM_MOUNT, folderId: 'briefs' }]);
});

test.each([
    { what: 'folder', id: 'docs', defaults: { defaultFolderId: 'docs' } },
    { what: "drive's root", id: 'default', defaults: {} },
])('a $what that fails to load says why, and another drive still opens', async ({ id, defaults }) => {
    broken.add(id);
    await openFolderPicker(defaults);
    expect(document.body.textContent).toContain('Could not load this folder. Storage is gone');
    await click(buttonNamed('Design drive'));
    expect(rowNames()).toEqual(['Briefs']);
});

test('a click on the mount the browser is in goes back to its root', async () => {
    await openFolderPicker({ defaultFolderId: 'plans' });
    await click(buttonNamed('Drive'));
    expect(rowNames()).toEqual(['Docs', 'Notes.txt']);
    expect(await confirmed()).toEqual([{ ownerId: ME, mountId: 'default', folderId: 'root' }]);
});

test('a host that names another folder or drive moves the browser there', async () => {
    await openFolderPicker({ defaultFolderId: 'docs' });
    await act(async () => moveTo({ defaultFolderId: 'plans' }));
    expect(rowNames()).toEqual(['Q3']);
    expect(crumbs()).toEqual(['Drive', 'Docs', 'Plans']);
    await act(async () => moveTo({ defaultOwnerId: TEAM, defaultMountId: TEAM_MOUNT }));
    expect(rowNames()).toEqual(['Briefs']);
    expect(activeMount()).toBe('Design drive');
    expect(await confirmed()).toEqual([{ ownerId: TEAM, mountId: TEAM_MOUNT, folderId: 'design-root' }]);
});

test('a host that names another drive and a folder in it at once opens that folder', async () => {
    await openFolderPicker({ defaultOwnerId: TEAM, defaultMountId: TEAM_MOUNT });
    await act(async () => moveTo({ defaultOwnerId: ME, defaultMountId: 'default', defaultFolderId: 'docs' }));
    expect(rowNames()).toEqual(['Plans']);
    expect(activeMount()).toBe('Drive');
    expect(await confirmed()).toEqual([{ ownerId: ME, mountId: 'default', folderId: 'docs' }]);
});

test('while a drive’s root loads the picker confirms nothing, then it confirms the root', async () => {
    loadingRoots.add(TEAM_MOUNT);
    await openFolderPicker({ defaultFolderId: 'docs' });
    await click(buttonNamed('Design drive'));
    expect(activeMount()).toBe('Design drive');
    expect(rowNames()).toEqual([]);
    expect(buttonNamed('Select').disabled).toBe(true);
    expect(await confirmed()).toEqual([]);
    loadingRoots.clear();
    await act(async () => moveTo({ defaultFolderId: 'docs' }));
    expect(rowNames()).toEqual(['Briefs']);
    expect(buttonNamed('Select').disabled).toBe(false);
    expect(await confirmed()).toEqual([{ ownerId: TEAM, mountId: TEAM_MOUNT, folderId: 'design-root' }]);
});

// Every editor mounts closed pickers, some for a drive the viewer cannot read.
test('a closed folder picker reads no root', async () => {
    ({ unmount } = await renderInDocument(
        createElement(FolderPickerHost, {
            defaults: { defaultOwnerId: TEAM, defaultMountId: TEAM_MOUNT },
            open: false,
        }),
    ));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(rootReads).toEqual([]);
});

test('New folder creates in the folder shown, and the browser moves into the new folder', async () => {
    await openFolderPicker({ defaultFolderId: 'docs' });
    await click(buttonNamed('New folder'));
    await type('Folder name', 'Drafts');
    await act(async () => buttonNamed('Create').click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(created).toEqual([{ ownerId: ME, mountId: 'default', parentId: 'docs', folderName: 'Drafts' }]);
    expect(() => field('Folder name')).toThrow();
    expect(crumbs()).toEqual(['Drive', 'Docs', 'Drafts']);
    expect(rowNames()).toEqual([]);
    expect(await confirmed()).toEqual([{ ownerId: ME, mountId: 'default', folderId: 'made' }]);
});

// The Location field alone, under a host that holds its value, as the new chat dialog does.
const onChange = mock((_value: DriveLocationValue) => {});
async function openField(value: DriveLocationValue) {
    onChange.mockClear();
    ({ unmount } = await renderInDocument(
        createElement(DriveLocationField, { value, onChange, expanded: true, onExpandedChange: () => {} }),
    ));
}

test('a folder click reports the owner, the mount and the folder, once', async () => {
    await openField({ ownerId: ME, mountId: 'default', folderId: 'docs' });
    expect(onChange.mock.calls).toEqual([]);
    await clickRow('Plans');
    expect(onChange.mock.calls).toEqual([[{ ownerId: ME, mountId: 'default', folderId: 'plans' }]]);
});

test('the browser shows the folder its host holds, so it stays put under a host that does not move', async () => {
    await openField({ ownerId: ME, mountId: 'default', folderId: 'docs' });
    await clickRow('Plans');
    expect(rowNames()).toEqual(['Plans']);
    await click(buttonNamed('Drive'));
    expect(onChange.mock.calls.at(-1)).toEqual([{ ownerId: ME, mountId: 'default', folderId: '' }]);
    expect(rowNames()).toEqual(['Plans']);
    expect(crumbs()).toEqual(['Drive', 'Docs']);
});

// A phone hides the mount column and picks the drive from a select above the folders instead.
const driveSelect = () => {
    const trigger = document.querySelector('[data-slot="select-trigger"]');
    if (!trigger) throw new Error('no drive select');
    return trigger;
};
const driveOptions = () => [
    ...(document.querySelector('[data-slot="select-content"]')?.querySelectorAll('[role="option"]') ?? []),
];
async function openDriveSelect() {
    const trigger = driveSelect();
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        trigger.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
}

test('the drive select lists the drives the mount column does, and a pick opens that drive at its root', async () => {
    await openField({ ownerId: ME, mountId: 'default', folderId: 'docs' });
    expect(driveSelect().textContent).toBe('Drive');
    await openDriveSelect();
    expect(driveOptions().map((option) => option.textContent)).toEqual(['Drive', 'Design drive']);
    const team = driveOptions().find((option) => option.textContent === 'Design drive');
    await act(async () => {
        team?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        team?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onChange.mock.calls).toEqual([[{ ownerId: TEAM, mountId: TEAM_MOUNT, folderId: '' }]]);
});

// The file picker, as File > Open and the imports open it.
const onSelect = mock((_paths: DrivePath[]) => {});
let reopen = () => {};
// Upload from device closes the picker from its host, as a picker whose upload goes straight to the device does.
function FilePickerHost() {
    const [open, setOpen] = useState(true);
    reopen = () => setOpen(true);
    return createElement(DriveFilePicker, {
        open,
        onOpenChange: setOpen,
        onSelect,
        onUploadFromDevice: () => setOpen(false),
    });
}
async function openFilePicker() {
    onSelect.mockClear();
    ({ unmount } = await renderInDocument(createElement(FilePickerHost)));
}

test('the file picker opens at the root of the viewer’s drive, with no New folder', async () => {
    await openFilePicker();
    expect(rowNames()).toEqual(['Docs', 'Notes.txt']);
    expect(crumbs()).toEqual(['Drive']);
    expect(activeMount()).toBe('Drive');
    expect([...document.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('New folder');
});

test('the file picker walks folders, crumbs and mounts, and Select hands back the picked file', async () => {
    await openFilePicker();
    await clickRow('Docs');
    expect(rowNames()).toEqual(['Plans']);
    expect(crumbs()).toEqual(['Drive', 'Docs']);
    await clickCrumb('Drive');
    expect(rowNames()).toEqual(['Docs', 'Notes.txt']);
    await click(buttonNamed('Design drive'));
    expect(rowNames()).toEqual(['Briefs']);
    expect(crumbs()).toEqual(['Design drive']);
    await click(buttonNamed('Drive'));
    await clickRow('Notes.txt');
    await click(buttonNamed('Select'));
    expect(onSelect.mock.calls).toEqual([[[notes]]]);
});

// The row and the form around it both took Cmd+Enter, and the closing form, still drawn as it faded out, confirmed
// again: a second import or insert.
const pressOnList = (key: string, init: KeyboardEventInit = {}) =>
    act(async () => {
        const list = document.querySelector('[role="grid"]');
        if (!(list instanceof HTMLElement)) throw new Error('no list');
        list.focus();
        list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
        // The form submits a task after the key.
        await new Promise((resolve) => setTimeout(resolve, 0));
    });

test('Cmd+Enter on the picked file hands it back once, also pressed again as the picker closes', async () => {
    const release = holdClosingDialogs();
    try {
        await openFilePicker();
        await clickRow('Notes.txt');
        await pressOnList('Enter', { metaKey: true });
        expect(closingDialog()).not.toBeNull();
        await pressOnList('Enter', { metaKey: true });
        expect(onSelect.mock.calls).toEqual([[[notes]]]);
    } finally {
        release();
    }
});

test('Cmd+Enter on a folder with nothing picked confirms nothing and opens no folder', async () => {
    await openFilePicker();
    await pressOnList('ArrowDown');
    await pressOnList('Enter', { metaKey: true });
    expect(onSelect.mock.calls).toEqual([]);
    expect(rowNames()).toEqual(['Docs', 'Notes.txt']);
});

test('with a file picked, an arrow key onto a folder keeps the pick, and Enter there opens the folder', async () => {
    await openFilePicker();
    await clickRow('Notes.txt');
    await pressOnList('ArrowUp');
    expect(rowNames()).toEqual(['Docs', 'Notes.txt']);
    await pressOnList('ArrowDown');
    expect(onSelect.mock.calls).toEqual([]);
    await pressOnList('ArrowUp');
    await click(buttonNamed('Select'));
    expect(onSelect.mock.calls).toEqual([[[notes]]]);
    await act(async () => reopen());
    await clickRow('Notes.txt');
    await pressOnList('ArrowUp');
    await pressOnList('Enter');
    expect(rowNames()).toEqual(['Plans']);
});

test('the file picker opens at the root again after it was closed in another folder', async () => {
    await openFilePicker();
    await click(buttonNamed('Design drive'));
    await clickRow('Briefs');
    expect(crumbs()).toEqual(['Design drive', 'Briefs']);
    await click(buttonNamed('Cancel'));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => reopen());
    expect(rowNames()).toEqual(['Docs', 'Notes.txt']);
    expect(activeMount()).toBe('Drive');
});

test('the file picker opens at the root again after Upload from device closed it in another folder', async () => {
    await openFilePicker();
    await click(buttonNamed('Design drive'));
    await clickRow('Briefs');
    await click(buttonNamed('Upload from device'));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => reopen());
    expect(rowNames()).toEqual(['Docs', 'Notes.txt']);
    expect(activeMount()).toBe('Drive');
});

// The folder list takes the focus as it opens, so a name typed before Change location lost it, and Enter then created
// nothing until the name was clicked again.
test('a picker with a name keeps the focus in the name as its folders open, so Enter still creates', async () => {
    onConfirm.mockClear();
    ({ unmount } = await renderInDocument(
        createElement(DriveLocationPicker, {
            open: true,
            onOpenChange: () => {},
            mode: 'create',
            title: 'New folder',
            nameLabel: 'Folder name',
            confirmLabel: 'Create',
            onConfirm,
        }),
    ));
    const name = document.querySelector<HTMLInputElement>('[role="dialog"] input');
    if (!name) throw new Error('New folder asked for no name');
    await type(name, 'Plans');
    // A click focuses the button it presses, as Chrome's does.
    const change = buttonNamed('Change location');
    change.focus();
    await click(change);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(rowNames()).toEqual(['Docs', 'Notes.txt']);
    expect(document.activeElement).toBe(name);
    await act(async () => pressEnter(name));
    expect(onConfirm.mock.calls).toEqual([[{ ownerId: ME, mountId: 'default', folderId: 'root', name: 'Plans' }]]);
});
