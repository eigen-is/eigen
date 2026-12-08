// A selection over the cap goes to its bulk route in turns. A turn that fails as a whole fails its own ids with its
// reason, and the turns after it still go, so what failed earlier is kept. Only when every turn fails does the
// first error come back as it is.
import { describe, expect, test } from 'bun:test';
import { MAX_BULK_IDS } from '../../constants/bulk';
import { inTurns } from '../../core/bulk';
import type { BulkResult } from '../../types/bulk';

const ids = Array.from({ length: MAX_BULK_IDS * 2 + 1 }, (_, i) => `id-${i}`);

describe('inTurns', () => {
    test('a turn that throws fails its ids with its reason, and the next turns still go', async () => {
        const sent: number[] = [];
        const result = await inTurns(ids, async (turn): Promise<BulkResult> => {
            sent.push(turn.length);
            if (sent.length === 2) throw new Error('Connection lost');
            return { failed: [{ id: turn[0], message: 'No access' }] };
        });
        expect(sent).toEqual([MAX_BULK_IDS, MAX_BULK_IDS, 1]);
        expect(result.failed).toHaveLength(MAX_BULK_IDS + 2);
        expect(result.failed[0]).toEqual({ id: 'id-0', message: 'No access' });
        expect(result.failed[1]).toEqual({ id: `id-${MAX_BULK_IDS}`, message: 'Connection lost' });
        expect(result.failed.at(-1)).toEqual({ id: `id-${MAX_BULK_IDS * 2}`, message: 'No access' });
    });

    test('when every turn throws, the first error comes back', async () => {
        const first = new Error('Server error');
        let calls = 0;
        const sending = inTurns(ids, async () => {
            calls++;
            throw calls === 1 ? first : new Error('Later');
        });
        await expect(sending).rejects.toBe(first);
        expect(calls).toBe(3);
    });
});
