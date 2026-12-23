// What the list on Meet's start page reads of a call from the answer to its question: a call that goes on, with who is in
// it for whom may know that, and nothing for one nobody started. One question asks about all the meetings of an owner, and
// never joins and never knocks.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { CallAnswer, CallPerson } from '@workspace/lib/types/call';
import { installHappyDom } from '../../happy-dom';
import { renderHook } from '../../render-hook';
import { waitUntil } from '../../wait-until';

installHappyDom();

const asked: unknown[] = [];
const realAsk = { ...(await import('../../../core/call/ask')) };
mock.module('../../../core/call/ask', () => ({
    askForCalls: async (...question: [string, string[]]) => {
        asked.push(question);
        return question[1].map((id) => (id === 'failed' ? null : { status: 'ask-first' }));
    },
}));
afterAll(() => mock.module('../../../core/call/ask', () => realAsk));

const { liveCallOf, useLiveCalls } = await import('../../../core/call/hooks/use-live-calls');

beforeEach(() => {
    asked.length = 0;
});

const TOM: CallPerson = { identity: 't', name: 'Tom', kind: 'colleague' };
const ready = (people: CallPerson[], alreadyIn = false): CallAnswer => ({
    status: 'ready',
    alreadyIn,
    call: { title: 'Weekly', people },
});

test.each<[string, CallAnswer, ReturnType<typeof liveCallOf>]>([
    ['a call with somebody in it', ready([TOM]), { alreadyIn: false, people: [TOM] }],
    ['a call the viewer alone is in', ready([], true), { alreadyIn: true, people: [] }],
    ['a call the viewer has to ask for', { status: 'ask-first' }, { alreadyIn: false, people: [] }],
    ['a full call', { status: 'full' }, { alreadyIn: false, people: [] }],
    ['a call the viewer may start', ready([]), null],
    ['a call somebody else has to start', { status: 'not-started' }, null],
])('%s', (_what, answer, live) => {
    expect(liveCallOf(answer)).toEqual(live);
});

test('one question per owner names each meeting once, and each answer finds its own', async () => {
    const meeting = (ownerId: string, meetingId: string) => ({ ownerId, meetingId });
    const meetings = [meeting('anna', 'failed'), meeting('tom', 'failed'), meeting('anna', 'live')];
    let seen: ReturnType<typeof useLiveCalls> = new Map();
    const { unmount } = await renderHook(() => {
        seen = useLiveCalls([...meetings, meeting('anna', 'live')]);
    }, new QueryClient());
    await waitUntil(() => seen.size > 0, 'the answers');
    await unmount();
    expect(asked).toEqual([
        ['anna', ['failed', 'live']],
        ['tom', ['failed']],
    ]);
    expect([...seen]).toEqual([['anna/live', { alreadyIn: false, people: [] }]]);
});

test('without a meeting nothing is asked', async () => {
    const { unmount } = await renderHook(() => useLiveCalls([]), new QueryClient());
    await unmount();
    expect(asked).toEqual([]);
});
