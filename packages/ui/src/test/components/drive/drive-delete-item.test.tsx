// Moving one of your own items to trash asks in a red confirm that names it, and so does one in someone else's drive,
// saying only its owner can restore it. One shared with you directly loses that share instead, and the confirm says how
// you can still open it. When Move to trash gets only part of a selection through, the dialog stays open, the
// after-delete step runs for the ones that went, and the failures go to the dialog's owner, which narrows it to them.
// When the server refuses all of it, the dialog closes.
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { DrivePath } from '@workspace/lib/types/drive';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const ME = 'Me0123456789abcdefABCDEFghijklmn';
const session = { user: { id: ME, email: 'me@example.com' } };
const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;

// The path ids the delete route was asked for, in order. The server refuses `bad`.
const deleted: string[] = [];
// Every address the server answered, in order.
const answered: string[] = [];
// What the viewer may do in the folder around an item, and the team they are in.
let folderAccess: { canRead: boolean; canWrite: boolean } | undefined;
const TEAM = { id: 'Team0123456789abcdefABCDEFghijkl', name: 'Design' };
beforeEach(() => {
    deleted.length = 0;
    answered.length = 0;
    folderAccess = undefined;
    g.fetch = async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        answered.push(url);
        if (url.endsWith('/path/projects/permissions'))
            return folderAccess ? Response.json(folderAccess) : new Response('Down', { status: 500 });
        if (url.endsWith('/path/projects'))
            return Response.json(drivePath({ id: 'projects', name: 'Projects', mimeType: 'folder', type: 'folder' }));
        if (url.endsWith('/my-teams')) return Response.json([TEAM]);
        if (!url.endsWith('/path/delete')) return Response.json([]);
        const ids: string[] = JSON.parse(String(init?.body)).ids;
        deleted.push(...ids);
        return Response.json({ failed: ids.filter((id) => id === 'bad').map((id) => ({ id, message: 'No access' })) });
    };
});

const { act, createElement } = await import('react');
const { DriveDeleteItem } = await import('../../../components/drive/drive-delete-item');

let unmount = async () => {};
afterEach(() => unmount());

const paths = ['good', 'bad', 'other'].map((id) =>
    drivePath({ id, name: `${id}.txt`, mimeType: 'text/plain', ownerId: ME, parentId: 'root' }),
);

async function confirm() {
    const button = [...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find(
        (b) => b.textContent === 'Move to trash',
    );
    if (!button) throw new Error('no Move to trash button');
    await act(async () => {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
}

test('a partial failure hands the failed item to the owner and keeps the dialog open', async () => {
    const after: unknown[] = [];
    const failed: unknown[] = [];
    ({ unmount } = await renderInDocument(
        createElement(DriveDeleteItem, {
            paths,
            open: true,
            onOpenChange: () => {},
            onAfterAction: (_type, data) => after.push(data.id),
            onPartialFailure: (items) => failed.push(...items.map((item) => item.id)),
        }),
    ));
    await confirm();
    expect([deleted, after, failed]).toEqual([['good', 'bad', 'other'], ['good', 'other'], ['bad']]);
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).not.toBeNull();
});

test('an item the server refuses closes the dialog, since another try gets the same no', async () => {
    const opens: boolean[] = [];
    ({ unmount } = await renderInDocument(
        createElement(DriveDeleteItem, { paths: paths.slice(1, 2), open: true, onOpenChange: (o) => opens.push(o) }),
    ));
    await confirm();
    expect([deleted, opens]).toEqual([['bad'], [false]]);
});

test('one item of your own asks to move it to trash by name', async () => {
    ({ unmount } = await renderInDocument(
        createElement(DriveDeleteItem, { paths: paths.slice(0, 1), open: true, onOpenChange: () => {} }),
    ));
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('h2')?.textContent).toBe('Move to trash');
    expect(dialog?.querySelector('p')?.innerHTML).toBe(
        'Move <strong>good.txt</strong> to the trash? You can restore it later from the trash.',
    );
    const confirm = [...(dialog?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Move to trash');
    expect(confirm?.getAttribute('data-variant')).toBe('destructive');
});

// The dialog's title and its sentence, for the one item it was opened with.
async function askAbout(path: DrivePath) {
    ({ unmount } = await renderInDocument(
        createElement(DriveDeleteItem, { paths: [path], open: true, onOpenChange: () => {} }),
    ));
    const dialog = document.querySelector('[role="dialog"]');
    return [dialog?.querySelector('h2')?.textContent, dialog?.querySelector('p')?.innerHTML];
}

const ASK = 'Remove your direct access to <strong>plan.txt</strong>?';
const UNLISTED = 'It will no longer show in Shared with me';
const MAYBE = 'You can still open it if you have access another way, such as through its folder, a team or a link.';
const NONE = { canRead: false, canWrite: false };
const READ = { canRead: true, canWrite: false };
const WRITE = { canRead: true, canWrite: true };

test.each<{ name: string; folder?: typeof READ; team?: boolean; link?: boolean; says: string }>([
    {
        name: 'a folder they edit',
        folder: WRITE,
        says: `${UNLISTED}. You can still edit it in the folder <strong>Projects</strong>.`,
    },
    {
        name: 'a folder they view',
        folder: READ,
        link: true,
        says: `${UNLISTED}. You can still view it in the folder <strong>Projects</strong>.`,
    },
    {
        name: 'nothing else',
        folder: NONE,
        says: `${UNLISTED}, and you can’t open it anymore. The owner can share it with you again.`,
    },
    { name: 'a link', folder: NONE, link: true, says: MAYBE },
    { name: 'a team, which keeps it in Shared with me', folder: WRITE, team: true, says: MAYBE },
    { name: 'a folder the server says nothing about', says: MAYBE },
])('removing a direct share says what is left: $name', async ({ folder, team, link, says }) => {
    folderAccess = folder;
    const direct = { id: testRef(ME), read: true, write: false };
    const shared = drivePath({
        id: 'shared',
        name: 'plan.txt',
        mimeType: 'text/plain',
        ownerId: 'user-2',
        parentId: 'projects',
        visibility: link ? 'public-read' : 'private',
        acl: team ? [direct, { ...direct, id: testRef(`team_${TEAM.id}`) }] : [direct],
    });
    await askAbout(shared);
    // The dialog asks for the folder's name only once it knows they can read the folder.
    const reads = ['/my-teams', '/permissions', ...(folder?.canRead ? ['/path/projects'] : [])];
    await waitUntil(() => reads.every((read) => answered.some((url) => url.endsWith(read))), 'the answers');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('h2')?.textContent).toBe('Remove shared item');
    expect(dialog?.querySelector('p')?.innerHTML).toBe(`${ASK} ${says}`);
});

test('one item in someone else’s drive says it goes to their trash', async () => {
    const theirs = drivePath({ id: 'theirs', name: 'plan.txt', mimeType: 'text/plain', ownerId: 'user-2' });
    expect(await askAbout(theirs)).toEqual([
        'Move to trash',
        'Move <strong>plan.txt</strong> to the trash? This item is in someone else’s drive. It goes to their trash, and only they can restore it.',
    ]);
});
