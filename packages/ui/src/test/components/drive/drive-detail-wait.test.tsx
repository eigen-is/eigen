// Drive's details draw a row before its item's own answer is there, and ask the server for nothing else until it is, so
// an arrow key held down a list costs one request for each row it passes. The name, size, dates, type icon and who has
// access are there at once, and so are a thumbnail the grid has already loaded and what the open folder's breadcrumb says.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import type { QueryClient } from '@tanstack/react-query';
import { testRef } from '@workspace/lib/test/reference';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_DOC, DRIVE_MIME_FOLDER, DRIVE_TYPE_DOC } from '@workspace/lib/types/drive';
import type { DriveViewMode } from '@workspace/lib/types/drive-view';
import type { ReactElement } from 'react';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const OWNER = 'alice'.padEnd(32, '0');
const session = { user: { id: 'bob'.padEnd(32, '0'), email: 'bob@test.eigen.is' }, isLoading: false };
let mode: DriveViewMode = 'list';
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
mock.module('@workspace/lib/drive', () => ({ ...realDrive, useDriveViewPreferences: () => ({ mode }) }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/drive', () => realDrive);
});

const row = (id: string, name: string, mimeType: string, thumbnail: string | null = null) =>
    drivePath({ id, name, mimeType, thumbnail, ownerId: OWNER, parentId: 'folder', size: 2048 });
const photo = row('photo', 'beach.jpg', 'image/jpeg', 'photo.webp');
const animation = row('animation', 'wave.gif', 'image/gif', 'animation.webp');
const doc = drivePath({ ...row('doc', 'Plan.eigendoc', DRIVE_MIME_DOC), type: DRIVE_TYPE_DOC });
const paper = row('paper', 'paper.pdf', 'application/pdf');
const card = row('card', 'team.vcf', 'text/vcard');
const message = row('message', 'mail.eml', 'message/rfc822');
const feed = row('feed', 'feed.ics', 'text/calendar');
const ROWS = [photo, animation, doc, paper, card, message, feed];

// The breadcrumb of the folder the rows sit in.
let above: DrivePath[] = [];

// What the open row's details asked for, each once: the requests about the item, without the owner's and mount's prefix,
// and the pictures drawn. A person is looked up once for a whole list, so those don't count.
const requested: string[] = [];
function asked(): string[] {
    const pictures = [...document.querySelectorAll('img')].map((img) => new URL(img.src).pathname);
    const urls = [...requested, ...pictures].map((path) => path.replace(`/drive/${OWNER}/default/`, ''));
    return [...new Set(urls)].filter((path) => /^(path|file|thumb)\//.test(path)).sort();
}

// Each item's own answer waits here until the test gives it.
const answers = new Map(ROWS.map((path) => [path.id, Promise.withResolvers<Response>()]));
const answer = (path: typeof photo) => answers.get(path.id)?.resolve(Response.json(path));

beforeEach(() => {
    mode = 'list';
    above = [];
    requested.length = 0;
    for (const id of answers.keys()) answers.set(id, Promise.withResolvers());
    globalThis.fetch = Object.assign(
        async (input: string | URL | Request) => {
            const { pathname } = new URL(input instanceof Request ? input.url : input);
            requested.push(pathname);
            const held = answers.get(pathname.match(/\/path\/([^/]+)$/)?.[1] ?? '');
            if (held) return held.promise;
            if (pathname.endsWith('/breadcrumb')) return Response.json(above);
            // What a card, a message or a calendar file holds never comes: these tests look at what is asked for.
            if (/\/(vcard|eml|ics)-preview$/.test(pathname)) return Promise.withResolvers<Response>().promise;
            return Response.json(pathname.endsWith('/watch') ? { direct: false } : []);
        },
        { preconnect: () => {} },
    );
});

const { useQueryClient } = await import('@tanstack/react-query');
const { act, useState } = await import('react');
const { DRIVE_CAPABILITIES } = await import('../../../components/drive/drive-capabilities');
const { DriveDetail } = await import('../../../components/drive/drive-detail');
const { PreviewProvider } = await import('../../../components/preview-provider');

const actions = {
    capabilities: DRIVE_CAPABILITIES.readOnly,
    actionsFor: () => [],
    run: () => {},
    onCreateEigenDoc: {},
    dialogs: null,
};
const detail = (path: typeof photo): ReactElement => (
    <PreviewProvider>
        <DriveDetail key={path.id} path={path} siblings={ROWS} actions={actions} />
    </PreviewProvider>
);

test('an arrow key held down a list asks for each row it passes and nothing else, and draws what the row says', async () => {
    let open = (_path: typeof photo) => {};
    function Walk() {
        const [path, setPath] = useState<typeof photo>();
        open = setPath;
        return path && detail(path);
    }
    await renderInDocument(<Walk />);
    for (const path of ROWS) {
        requested.length = 0;
        await act(async () => open(path));
        expect(asked()).toEqual([`path/${path.id}`]);
        const text = document.body.textContent;
        expect(text).toContain(path.name.replace('.eigendoc', ''));
        expect(text).toContain('2.00 KB');
        expect(text).toContain('People with access1 owner');
    }
});

test('in an open shared folder, who has access and the location stay in place from row to row', async () => {
    const acl = [{ id: testRef('carol'.padEnd(32, '0')), read: true, write: false }];
    const place = { ownerId: OWNER, parentId: 'hidden' };
    above = [drivePath({ id: 'folder', name: 'Shared', type: 'folder', mimeType: DRIVE_MIME_FOLDER, ...place, acl })];
    let open = (_path: typeof photo) => {};
    function Folder() {
        const [path, setPath] = useState<typeof photo>();
        open = setPath;
        realDrive.useBreadcrumb(OWNER, 'default', 'folder');
        return path && detail(path);
    }
    await renderInDocument(<Folder />);
    for (const path of ROWS) {
        requested.length = 0;
        await act(async () => open(path));
        expect(asked()).toEqual([`path/${path.id}`]);
        expect(document.body.textContent).toContain('People with access1 owner, 1 viewer');
        expect(document.querySelector('dd a')?.textContent).toContain('Shared');
    }
});

test.each([
    ['a photo', photo, ['thumb/photo.webp']],
    ['an animation', animation, ['file/animation/preview', 'thumb/animation.webp']],
    ['a document', doc, ['file/doc/text-preview']],
    ['a file without a preview', paper, []],
    ['a contact card', card, ['file/card/vcard-preview']],
    ['a message', message, ['file/message/eml-preview']],
    ['a calendar file', feed, ['file/feed/ics-preview']],
])("the details of %s ask for the rest once the item's answer is there", async (_, path, preview) => {
    await renderInDocument(detail(path));
    expect(asked()).toEqual([`path/${path.id}`]);
    await act(async () => answer(path));
    const rest = ['', '/history', '/watch'].map((part) => `path/${path.id}${part}`);
    await waitUntil(
        () => ['path/folder/breadcrumb', ...rest, ...preview].every((url) => asked().includes(url)),
        'the rest of the details',
    );
    expect(asked().filter((url) => /^(file|thumb)/.test(url))).toEqual(preview);
});

test('a failed read of the item later on leaves its details as they are', async () => {
    let client: QueryClient | undefined;
    function Client() {
        client = useQueryClient();
        client.setDefaultOptions({ queries: { retry: false } });
        const { status } = realDrive.usePathInfo(OWNER, 'default', 'photo');
        return (
            <>
                {detail(photo)}
                <output>{status}</output>
            </>
        );
    }
    await renderInDocument(<Client />);
    await act(async () => answer(photo));
    await waitUntil(() => asked().includes('path/photo/history'), 'the rest of the details');
    const pictures = () => [...document.querySelectorAll('img')].map((img) => img.src);
    const drawn = pictures();
    answers.set('photo', Promise.withResolvers());
    await act(async () => {
        client?.refetchQueries();
        answers.get('photo')?.reject(new TypeError('offline'));
    });
    await waitUntil(() => document.querySelector('output')?.textContent === 'error', 'the failed read');
    expect(pictures()).toEqual(drawn);
});

test('an item whose own answer fails shows the rest of its details all the same', async () => {
    const failed = Promise.withResolvers<Response>();
    answers.set('photo', failed);
    function NoRetry() {
        useQueryClient().setDefaultOptions({ queries: { retry: false } });
        return detail(photo);
    }
    await renderInDocument(<NoRetry />);
    await act(async () => failed.reject(new TypeError('offline')));
    await waitUntil(() => asked().includes('path/folder/breadcrumb'), 'the rest of the details');
    expect(asked()).toContain('thumb/photo.webp');
});

test('a file without a preview shows its type icon at once', async () => {
    await renderInDocument(detail(paper));
    expect(document.querySelectorAll('.absolute > svg')).toHaveLength(1);
});

test('the grid has loaded the thumbnail already, so there it shows at once', async () => {
    mode = 'grid';
    await renderInDocument(detail(animation));
    expect(asked()).toEqual(['path/animation', 'thumb/animation.webp']);
});
