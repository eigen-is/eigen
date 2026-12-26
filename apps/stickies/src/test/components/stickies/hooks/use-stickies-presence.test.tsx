// The board draws its columns again only when someone moves to another card, since each message of any peer, such as a
// mouse that moves, would otherwise draw every column.
import { expect, test } from 'bun:test';
import { offlinePresence, receivePeers } from '@workspace/ui/test/awareness-peers';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();
const { act } = await import('react');
const { useCardPresence } = await import('../../../../components/stickies/hooks/use-stickies-presence');

const ANNA = { user: { name: 'Anna', color: '#111111' }, selection: ['card-1'] };
const TOM = { user: { name: 'Tom', color: '#222222' }, selection: ['card-2'] };

test('a message that moves nobody to another card renders nothing, and a peer who stays keeps their object', async () => {
    const provider = offlinePresence();
    const seen: ReturnType<typeof useCardPresence>[] = [];
    function Board() {
        seen.push(useCardPresence(provider));
        return null;
    }
    const latest = () => seen[seen.length - 1];
    const { unmount } = await renderInDocument(<Board />);

    await act(async () => receivePeers(provider, { 7: ANNA, 8: TOM }));
    expect([...latest()]).toEqual([
        ['card-1', ANNA.user],
        ['card-2', TOM.user],
    ]);
    const renders = seen.length;
    const anna = latest().get('card-1');

    await act(async () => receivePeers(provider, { 7: { ...ANNA, mouse: { x: 4 } } }));
    expect(seen.length).toBe(renders);

    await act(async () => receivePeers(provider, { 8: { ...TOM, selection: ['card-3'] } }));
    expect([...latest().keys()]).toEqual(['card-1', 'card-3']);
    expect(latest().get('card-1')).toBe(anna);
    await unmount();
    provider.destroy();
});
