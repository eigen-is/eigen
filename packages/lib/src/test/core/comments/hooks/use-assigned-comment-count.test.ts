import { expect, test } from 'bun:test';
import { useAssignedCommentCount } from '../../../../core/comments/hooks/use-assigned-comment-count';
import type { CommentEntry } from '../../../../types/chat';
import type { CommentCard } from '../../../../types/comments';
import type { Reference } from '../../../../types/owner';
import { parseReference } from '../../../../types/owner';
import { installHappyDom } from '../../../happy-dom';

installHappyDom();

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}

const OLD_ANNA = ref('oldanna'.padEnd(32, '0'));
const NEW_ANNA = ref('newanna'.padEnd(32, '0'));
const ANNA_ADDRESS = ref('anna@test.eigen.is');

function entry(chatName: string, assignee: Reference | null, status: 'open' | 'resolved' = 'open'): CommentEntry {
    return {
        chatName,
        status,
        resolvedBy: null,
        resolvedAt: null,
        lastAuthor: null,
        lastActivityAt: null,
        messageCount: 0,
        createdAt: new Date(0),
        assignee,
        title: null,
    };
}

async function countFor(entries: CommentEntry[], me: Reference | undefined): Promise<number> {
    const { act, createElement } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const cards: Record<string, CommentCard> = Object.fromEntries(
        entries.map((e) => [e.chatName, { id: e.chatName, title: '', description: '', chatName: e.chatName }]),
    );
    const active = new Set(Object.keys(cards));
    let count = -1;
    function Harness() {
        count = useAssignedCommentCount(cards, entries, active, me);
        return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(createElement(Harness)));
    await act(async () => root.unmount());
    return count;
}

test('the badge counts the open comments assigned to my reference', async () => {
    const entries = [entry('a', NEW_ANNA), entry('b', NEW_ANNA, 'resolved'), entry('c', null)];
    expect(await countFor(entries, NEW_ANNA)).toBe(1);
    expect(await countFor(entries, undefined)).toBe(0);
});

// Old Anna is deleted and new Anna gets her address: what old Anna was assigned, by id or by address, is not hers.
test("new Anna's badge leaves out old Anna's open assignments", async () => {
    expect(await countFor([entry('a', OLD_ANNA), entry('b', ANNA_ADDRESS)], NEW_ANNA)).toBe(0);
});
