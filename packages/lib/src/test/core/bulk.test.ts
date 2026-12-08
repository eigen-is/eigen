// The refetch a bulk change and the stream's events share. A list on its first load keeps loading through a burst of
// calls, so a device syncing card after card can't keep it from ever showing, and is asked again once it lands. A list
// already shown has its fetch in flight cancelled and asked again. Either fetch may have read before the change.
import { expect, test } from 'bun:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { debounceBulkRefetch } from '../../core/bulk';

const OWNER = 'owner-1';
const listKey = (ownerId: string) => ['things', ownerId, 'list'];

const refetch = debounceBulkRefetch(
    (ownerId) => ['things', ownerId],
    listKey,
    (queryClient, ownerId) => queryClient.invalidateQueries({ queryKey: listKey(ownerId) }),
);

// A list whose every fetch waits until the test answers it, counting the fetches started and aborted.
function openList(queryClient: QueryClient) {
    const fetches = { started: 0, aborted: 0, answer: [] as (() => void)[] };
    const observer = new QueryObserver(queryClient, {
        queryKey: listKey(OWNER),
        retry: false,
        queryFn: ({ signal }) =>
            new Promise<string[]>((resolve, reject) => {
                fetches.started++;
                fetches.answer.push(() => resolve(['a']));
                signal.addEventListener('abort', () => {
                    fetches.aborted++;
                    reject(new Error('aborted'));
                });
            }),
    });
    const unsubscribe = observer.subscribe(() => {});
    return { fetches, unsubscribe };
}

// Past the 250 ms debounce, so each call runs on its own.
const afterTheDebounce = () => new Promise((resolve) => setTimeout(resolve, 300));

test('a burst of calls never aborts a first load, whose data arrives and is then asked again', async () => {
    const queryClient = new QueryClient();
    const { fetches, unsubscribe } = openList(queryClient);
    for (let i = 0; i < 3; i++) {
        refetch(queryClient, OWNER);
        await afterTheDebounce();
    }

    expect(fetches).toMatchObject({ started: 1, aborted: 0 });
    fetches.answer[0]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queryClient.getQueryData(listKey(OWNER))).toEqual(['a']);
    expect(fetches.started).toBeGreaterThan(1);
    unsubscribe();
});

test('a shown list has its fetch in flight cancelled and asked again', async () => {
    const queryClient = new QueryClient();
    const { fetches, unsubscribe } = openList(queryClient);
    fetches.answer[0]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    void queryClient.refetchQueries({ queryKey: listKey(OWNER) });

    refetch(queryClient, OWNER);
    await afterTheDebounce();
    expect(fetches).toMatchObject({ started: 3, aborted: 1 });
    unsubscribe();
});
