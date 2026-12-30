// An editor's Activity panel opens what a row names: a card row by its card id, and a comment row by its chat name.
// The host's lifecycle decides whether that comment opens live or as deleted, so the panel never looks a card up.
// Without a row it says so in text alone, and only once the list has loaded. A load that failed says what and why.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { FileEvent } from '@workspace/lib/types/file-history';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const row = {
    pathId: 'path-1',
    pathName: 'Plan',
    pathType: 'file',
    actor: testRef('ann@example.com'),
    createdAt: new Date('2026-11-01T10:00:00Z'),
} as const;
const events: FileEvent[] = [
    { ...row, id: 'e1', eventType: 'commented', details: { preview: 'Looks good', chatName: 'live.eigenchat' } },
    { ...row, id: 'e2', eventType: 'card-added', details: { card: 'Ship it', toColumn: 'Done', cardId: 'card-2' } },
];

type History = { data?: FileEvent[]; isPending: boolean; error?: Error };
let history: History = { data: events, isPending: false };

const realDrive = { ...(await import('@workspace/lib/drive')) };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useFileHistory: () => history,
}));
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: 'u1'.padEnd(32, '0'), email: 'u1@example.com' } }),
}));
afterAll(() => {
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement } = await import('react');
const { ActivityPanel } = await import('../../../components/comments/activity-panel');

let unmount = async () => {};
afterEach(() => unmount());

async function renderPanel(next: History) {
    history = next;
    const onOpenCard = mock((_cardId: string) => {});
    const onOpenChat = mock((_chatName: string) => {});
    const rendered = await renderInDocument(
        createElement(ActivityPanel, {
            path: drivePath({ name: 'Plan', mimeType: 'application/eigendoc' }),
            onOpenCard,
            onOpenChat,
        }),
    );
    unmount = rendered.unmount;
    return { container: rendered.container, onOpenCard, onOpenChat };
}

test('a comment row opens its chat name and a card row its card id', async () => {
    const { onOpenCard, onOpenChat } = await renderPanel({ data: events, isPending: false });
    const rows = [...document.querySelectorAll('[role="button"]')];
    expect(rows.length).toBe(2);

    await act(async () => rows[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(onOpenChat.mock.calls).toEqual([['live.eigenchat']]);
    expect(onOpenCard).not.toHaveBeenCalled();

    await act(async () => rows[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(onOpenCard.mock.calls).toEqual([['card-2']]);
});

test('an empty list says so in text alone, and says nothing before it has loaded', async () => {
    const loading = await renderPanel({ isPending: true });
    expect(loading.container.textContent).toBe('');
    await unmount();

    const { container } = await renderPanel({ data: [], isPending: false });
    expect(container.textContent).toBe('No activity');
    expect(container.querySelectorAll('svg').length).toBe(0);
});

test('a load that failed says so, and a failed refetch keeps the rows', async () => {
    const error = new Error('Server error (500)');
    const failed = await renderPanel({ isPending: false, error });
    expect(failed.container.textContent).toBe(
        'Encountering the null vector: a rendezvous with nothing at all.Could not load the activity. Server error (500)',
    );
    await unmount();

    const { container } = await renderPanel({ data: events, isPending: false, error });
    expect(container.querySelectorAll('[role="button"]').length).toBe(2);
    expect(container.textContent).not.toContain('Could not load');
});
