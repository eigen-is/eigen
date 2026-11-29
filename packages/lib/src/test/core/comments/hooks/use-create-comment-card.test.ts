import { afterAll, describe, expect, mock, test } from 'bun:test';
import * as Y from 'yjs';
import type { CreateCommentCardInput } from '../../../../core/comments/hooks/use-create-comment-card';
import { writeCardToDoc } from '../../../../core/comments/hooks/use-create-comment-card';
import { parseReference } from '../../../../types/owner';
import { installHappyDom } from '../../../happy-dom';

installHappyDom();

describe('writeCardToDoc', () => {
    test('writes id/title/description/color/chatName/creator/createdAt into the named map', () => {
        const doc = new Y.Doc();
        writeCardToDoc(doc, 'comments', {
            id: 'c1',
            title: 't',
            description: 'd',
            color: '#ff0000',
            chatName: 'c1.eigenchat',
            creator: parseReference('alice@example.com')?.ref,
            createdAt: 1700000000000,
        });
        const y = doc.getMap<Y.Map<unknown>>('comments').get('c1')!;
        expect(y.get('id')).toBe('c1');
        expect(y.get('title')).toBe('t');
        expect(y.get('description')).toBe('d');
        expect(y.get('color')).toBe('#ff0000');
        expect(y.get('chatName')).toBe('c1.eigenchat');
        expect(y.get('creator')).toBe('alice@example.com');
        expect(y.get('createdAt')).toBe(1700000000000);
    });

    test('omits optional fields when not provided', () => {
        const doc = new Y.Doc();
        writeCardToDoc(doc, 'comments', { id: 'c2', title: '', description: '', chatName: 'c2.eigenchat' });
        const y = doc.getMap<Y.Map<unknown>>('comments').get('c2')!;
        expect(y.has('color')).toBe(false);
        expect(y.has('creator')).toBe(false);
        expect(y.has('createdAt')).toBe(false);
    });

    test('persists attachments only when non-empty', () => {
        const doc = new Y.Doc();
        writeCardToDoc(doc, 'comments', {
            id: 'c4',
            title: '',
            description: '',
            chatName: 'c4.eigenchat',
            attachments: ['a.png'],
        });
        expect(doc.getMap<Y.Map<unknown>>('comments').get('c4')!.get('attachments')).toEqual(['a.png']);

        writeCardToDoc(doc, 'comments', {
            id: 'c5',
            title: '',
            description: '',
            chatName: 'c5.eigenchat',
            attachments: [],
        });
        expect(doc.getMap<Y.Map<unknown>>('comments').get('c5')!.has('attachments')).toBe(false);
    });

    test('honours alternate mapName ("tasks" for stickies)', () => {
        const doc = new Y.Doc();
        writeCardToDoc(doc, 'tasks', { id: 'c3', title: '', description: '', chatName: 'c3.eigenchat' });
        expect(doc.getMap('tasks').has('c3')).toBe(true);
        expect(doc.getMap('comments').has('c3')).toBe(false);
    });
});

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
