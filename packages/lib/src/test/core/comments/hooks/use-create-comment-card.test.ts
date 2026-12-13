import { afterAll, describe, expect, mock, test } from 'bun:test';
import * as Y from 'yjs';
import type { CreateCommentCardInput } from '../../../../core/comments/hooks/use-create-comment-card';
import { parseReference } from '../../../../types/owner';
import { installHappyDom } from '../../../happy-dom';

installHappyDom();

// A new card names its creator by reference: a member by id, a guest by address, and with nobody signed in it names
// no one.
const session: { user: { id: string; email: string; role?: string } | null } = { user: null };
const realAuthContext = { ...(await import('../../../../core/auth/auth-context')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realChat = { ...(await import('@workspace/lib/chat')) };
const assigned: unknown[] = [];

describe('useCreateCommentCard', () => {
    mock.module('../../../../core/auth/auth-context', () => ({ ...realAuthContext, useAuth: () => session }));
    mock.module('@workspace/lib/drive', () => ({
        ...realDrive,
        useCreateDriveItem: () => ({ mutateAsync: async () => ({ name: 'card.eigenchat' }) }),
    }));
    mock.module('@workspace/lib/chat', () => ({
        ...realChat,
        useAssignComment: () => ({ mutate: (input: unknown) => assigned.push(input) }),
    }));
    afterAll(() => {
        mock.module('../../../../core/auth/auth-context', () => realAuthContext);
        mock.module('@workspace/lib/drive', () => realDrive);
        mock.module('@workspace/lib/chat', () => realChat);
    });

    async function creatorOfNewCard(input: CreateCommentCardInput = { title: 'New' }): Promise<unknown> {
        const { act, createElement } = await import('react');
        const { createRoot } = await import('react-dom/client');
        const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
        const { useCreateCommentCard } = await import('../../../../core/comments/hooks/use-create-comment-card');
        const doc = new Y.Doc();
        let create: ReturnType<typeof useCreateCommentCard> | undefined;
        function Harness() {
            create = useCreateCommentCard('owner-1', 'm1', 'doc-1', 'chat-1', null, doc);
            return null;
        }
        const root = createRoot(document.createElement('div'));
        const client = new QueryClient();
        await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Harness))));
        const card = await create?.(input);
        await act(async () => root.unmount());
        const y = card && doc.getMap('comments').get(card.id);
        return y instanceof Y.Map ? (y.get('creator') ?? null) : undefined;
    }

    test('a member is the creator by id, a guest by address', async () => {
        session.user = { id: 'mo'.padEnd(32, '0'), email: 'mo@test.eigen.is' };
        expect(await creatorOfNewCard()).toBe('mo'.padEnd(32, '0'));
        session.user = { id: 'guest'.padEnd(32, '0'), email: 'gita@other.org', role: 'guest' };
        expect(await creatorOfNewCard()).toBe('gita@other.org');
    });

    test('a card saved with an assignee is assigned by its thread, and one without makes no call', async () => {
        session.user = { id: 'mo'.padEnd(32, '0'), email: 'mo@test.eigen.is' };
        const anna = parseReference('anna'.padEnd(32, '0'))?.ref;
        assigned.length = 0;
        await creatorOfNewCard({ title: 'New' });
        expect(assigned).toEqual([]);
        await creatorOfNewCard({ title: 'New', assignee: anna });
        await creatorOfNewCard({ title: 'New', assignee: null });
        expect(assigned).toEqual([
            { chatName: 'card.eigenchat', assignee: anna, title: 'New' },
            { chatName: 'card.eigenchat', assignee: null, title: 'New' },
        ]);
    });
});
