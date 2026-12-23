// What the list on Meet's start page reads of a call from the answer to its question: a call that goes on, with who is in
// it for whom may know that, and nothing for one nobody started. The question itself never joins and never knocks.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { CallAnswer, CallPerson } from '@workspace/lib/types/call';
import { installHappyDom } from '../../happy-dom';
import { renderHook } from '../../render-hook';

installHappyDom();

const asked: unknown[] = [];
const realAsk = { ...(await import('../../../core/call/ask')) };
mock.module('../../../core/call/ask', () => ({
    askForCall: async (...question: unknown[]) => {
        asked.push(question);
        return { status: 'ask-first' };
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

test('two meetings with one link ask once, and only look', async () => {
    const weekly = { ownerId: 'anna', meetingId: 'weekly' };
    const { unmount } = await renderHook(() => useLiveCalls([weekly, { ...weekly }]), new QueryClient());
    await unmount();
    expect(asked).toEqual([[weekly, {}]]);
});
