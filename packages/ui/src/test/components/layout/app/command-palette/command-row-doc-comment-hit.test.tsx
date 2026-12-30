// A comment hit's context line names who last spoke in the thread. The server sends their reference, and the row
// shows it as usePerson does: a member by name, an address as the address.
import { afterAll, expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { Reference } from '@workspace/lib/types/owner';
import { installHappyDom } from '../../../../happy-dom';
import { renderInDocument } from '../../../../render-in-document';

installHappyDom();

const DANA = testRef('dana'.padEnd(32, '0'));
const shownAs: Record<string, string> = { [DANA]: 'Dana Quillfeather', 'stranger@example.com': 'stranger@example.com' };
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePerson: (ref: Reference | undefined) => ({ displayName: ref ? (shownAs[ref] ?? '') : '' }),
}));

afterAll(() => {
    mock.module('@workspace/lib/public', () => realPublic);
});

const { createElement } = await import('react');
const { MessageSquareText } = await import('lucide-react');
const { Command, CommandList } = await import('../../../../../components/command');
const { CommandRowDocCommentHit } = await import(
    '../../../../../components/layout/app/command-palette/command-row-doc-comment-hit'
);

async function contextLine(context: Reference | undefined): Promise<string[]> {
    const result = {
        kind: 'doc-comment-hit' as const,
        id: 'doc-comment.thread-1',
        title: 'the pineapple roadmap',
        icon: MessageSquareText,
        group: 'doc-comments' as const,
        rank: 0,
        payload: { id: 'thread-1', label: 'the pineapple roadmap', context },
        run: () => {},
    };
    const row = createElement(CommandRowDocCommentHit, { result, onSelect: () => {} });
    const { container, unmount } = await renderInDocument(
        createElement(Command, null, createElement(CommandList, null, row)),
    );
    const lines = [...container.querySelectorAll('[cmdk-item] .text-xs')].map((line) => line.textContent ?? '');
    await unmount();
    return lines;
}

test('the last author shows by name, from their reference', async () => {
    expect(await contextLine(DANA)).toEqual(['Dana Quillfeather']);
});

test('an author stored by address shows as the address', async () => {
    expect(await contextLine(testRef('stranger@example.com'))).toEqual(['stranger@example.com']);
});

test('a hit with no last author has no context line', async () => {
    expect(await contextLine(undefined)).toEqual([]);
});
