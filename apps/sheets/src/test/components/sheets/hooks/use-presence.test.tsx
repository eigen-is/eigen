// The grid gets its peers again only when a cursor it draws has changed, since each message of any peer, such as a mouse
// that moves, would otherwise draw the sheet and its editor again. Going along with someone to another sheet publishes no
// cell of your own there until you stop.
import { afterAll, expect, mock, test } from 'bun:test';
import type { AuthUser } from '@workspace/lib/types/auth';
import type { WorkbookInstance } from '@workspace/sheet';
import { offlinePresence, receivePeers } from '@workspace/ui/test/awareness-peers';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useMyReference: () => 'me' }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

// The workbook's worker, on this thread.
await import('../../../../../../../packages/sheet/src/test/workers');
const { stored } = await import('../../../../../../../packages/sheet/src/test/document');
const { act, createRef, useState } = await import('react');
const { Workbook } = await import('@workspace/sheet');
const { usePresence } = await import('../../../../components/sheets/hooks/use-presence');

type PublishSelection = ReturnType<typeof usePresence>;

const ANNA = { user: { name: 'Anna', color: '#111111', userId: 'anna' }, selection: { sheetId: 's1', r: 1, c: 2 } };
const ME: AuthUser = {
    id: 'me',
    email: 'me@eigen.test',
    name: 'Me',
    role: 'user',
    emailVerified: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
};

test('a message that moves no cursor neither draws the peers again nor renders the editor', async () => {
    const provider = offlinePresence();
    const sheet = stored({ cells: { A1: 'cat' } });
    const drawn: string[] = [];
    let renders = 0;
    const setPresences: WorkbookInstance['setPresences'] = (rows) =>
        drawn.push(rows.map((row) => `${row.username} ${row.selection.r},${row.selection.c}`).join('; '));
    const grid = createRef<WorkbookInstance>();
    const workbook = {
        get current() {
            return grid.current && { ...grid.current, setPresences };
        },
    };
    function Editor() {
        renders++;
        usePresence(provider, workbook, ME, true, false);
        return <Workbook ref={grid} {...sheet} allowEdit />;
    }
    const { unmount } = await renderInDocument(<Editor />);

    await act(async () => receivePeers(provider, { 7: ANNA }));
    expect(drawn).toEqual(['', 'Anna 1,2']);
    const settled = renders;

    await act(async () => receivePeers(provider, { 7: { ...ANNA, mouse: { x: 4 } } }));
    expect(drawn).toEqual(['', 'Anna 1,2']);
    expect(renders).toBe(settled);

    await act(async () => receivePeers(provider, { 7: { ...ANNA, selection: { sheetId: 's1', r: 3, c: 2 } } }));
    expect(drawn.at(-1)).toBe('Anna 3,2');
    await act(async () => receivePeers(provider, { 7: null }));
    expect(drawn.at(-1)).toBe('');
    await unmount();
    provider.destroy();
});

test('your name shows to the others before the sheet has loaded', async () => {
    const provider = offlinePresence();
    function Editor() {
        usePresence(provider, { current: null }, ME, false, false);
        return null;
    }
    const { unmount } = await renderInDocument(<Editor />);
    expect(provider.awareness.getLocalState()?.user).toMatchObject({ name: 'Me', userId: 'me' });
    await unmount();
    provider.destroy();
});

test('a sheet someone else took you to publishes your cell there only once you stop following', async () => {
    const provider = offlinePresence();
    const published = () => provider.awareness.getLocalState()?.selection;
    const editor: { publish?: PublishSelection; follow?: (follows: boolean) => void } = {};
    function Editor() {
        const [follows, setFollows] = useState(false);
        editor.follow = setFollows;
        editor.publish = usePresence(provider, { current: null }, ME, true, follows);
        return null;
    }
    const { unmount } = await renderInDocument(<Editor />);
    editor.publish?.('s1', 4, 2);
    await act(async () => editor.follow?.(true));
    editor.publish?.('s2', 0, 0);
    expect(published()).toEqual({ sheetId: 's1', r: 4, c: 2 });
    await act(async () => editor.follow?.(false));
    expect(published()).toEqual({ sheetId: 's2', r: 0, c: 0 });
    await unmount();
    provider.destroy();
});
