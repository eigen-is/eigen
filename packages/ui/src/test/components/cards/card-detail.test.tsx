// CardDetail hands any host the parts of an opened card, with no dialog around it: the title, whether it is deleted,
// its actions, its body, and the edit form only while the host edits. The host's Edit action opens the form and the
// form's Cancel closes it, through the host's own editing state. With no card open it hands null, so a frame that
// stays, such as a column over its list, keeps its place. The thread hears from the comment's index row whether it has
// replies, and without a row it has none. A Save whose attachments fail to land assigns nobody.
import { afterAll, expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { CommentEntry } from '@workspace/lib/types/chat';
import type { CommentCard } from '@workspace/lib/types/comments';
import type { Reference } from '@workspace/lib/types/owner';
import type { ReactNode } from 'react';
import type { CardDetailParts } from '../../../components/cards/card-detail';
import { installHappyDom } from '../../happy-dom';
import { pressTrigger } from '../../pointer-press';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { act, createElement, useState } = await import('react');
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realChat = { ...(await import('@workspace/lib/chat')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realThread = { ...(await import('../../../components/comments/comment-thread')) };
// Who is signed in: nobody, unless a test says so.
const signedIn: { me?: Reference } = {};
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: null }),
    useIsGuest: () => false,
    useMyReference: () => signedIn.me,
}));
// The copy or upload of a staged file, as the test has it end.
const landing = { resolve: async (): Promise<string[]> => ['roof.png'] };
mock.module('@workspace/lib/chat', () => ({ ...realChat, useResolveAttachments: () => () => landing.resolve() }));
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useMediaResolver: () => ({ ...realDrive.useMediaResolver(), mediaFolderId: 'media-1' }),
}));
// The thread's chat room fetches, so it shows only the card above it, and whether it was told of replies.
mock.module('../../../components/comments/comment-thread', () => ({
    CommentThread: ({ lead, hasReplies }: { lead: ReactNode; hasReplies: boolean }) =>
        createElement('div', { 'data-has-replies': hasReplies }, lead),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/chat', () => realChat);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('../../../components/comments/comment-thread', () => realThread);
});

const { CardDetail } = await import('../../../components/cards/card-detail');
const { PreviewProvider } = await import('../../../components/preview-provider');

const card: CommentCard = {
    id: 'card-1',
    title: 'Audit card',
    description: '<p>Check the roof</p>',
    color: '#fde68a',
    chatName: 'audit.eigenchat',
};

const row: CommentEntry = {
    chatName: card.chatName,
    status: 'open',
    resolvedBy: null,
    resolvedAt: null,
    lastAuthor: null,
    lastActivityAt: null,
    messageCount: 0,
    createdAt: new Date('2026-11-25T09:00:00Z'),
    assignee: null,
    title: null,
};

// The parts as the host last got them.
let parts: CardDetailParts | null | undefined;
// What the host was asked to write, in order.
const writes: string[] = [];

// A host with no dialog: it lays the parts out in plain sections.
function Host({ deleted = false, open = true, entry }: { deleted?: boolean; open?: boolean; entry?: CommentEntry }) {
    const [editing, setEditing] = useState(false);
    return createElement(
        PreviewProvider,
        null,
        createElement(CardDetail, {
            card: open ? card : null,
            entry,
            ownerId: 'owner-1',
            mountId: 'm1',
            pathId: 'board-1',
            deleted,
            isEditing: editing,
            onEditingChange: setEditing,
            members: [],
            onAssign: (_chatName, assignee) => writes.push(`assign ${assignee}`),
            onUpdate: ({ attachments }) => {
                writes.push(`save ${attachments}`);
            },
            children: (handed: CardDetailParts | null) => {
                parts = handed;
                if (!handed) return createElement('main', null, 'Frame');
                return createElement(
                    'main',
                    null,
                    createElement('section', { 'data-part': 'actions' }, handed.actions),
                    createElement('section', { 'data-part': 'body' }, handed.body),
                    handed.editForm &&
                        createElement(
                            'section',
                            { 'data-part': 'edit' },
                            handed.editForm({
                                pending: false,
                                run: async (action) => {
                                    await Promise.resolve(action()).catch(() => writes.push('failed'));
                                    return undefined;
                                },
                                onChangedChange: () => {},
                            }),
                        ),
                );
            },
        }),
    );
}

const part = (name: string) => document.querySelector(`[data-part="${name}"]`);
const click = (label: string) =>
    act(async () => {
        const button = [...document.querySelectorAll('button')].find(
            (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label,
        );
        if (!button) throw new Error(`no ${label} button`);
        button.click();
    });

test('a card hands its title, actions and body, and no edit form until the host edits', async () => {
    const { unmount } = await renderInDocument(createElement(Host));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect([parts?.title, parts?.deleted, parts?.editForm]).toEqual(['Audit card', false, null]);
    expect(part('actions')?.querySelector('button[aria-label="Edit"]')).not.toBeNull();
    expect(part('body')?.textContent).toContain('Check the roof');
    expect(part('edit')).toBeNull();
    await unmount();
});

test("the Edit action brings the edit form and the form's Cancel takes it away", async () => {
    const { unmount } = await renderInDocument(createElement(Host));
    await click('Edit');
    expect(part('edit')?.querySelector('form')).not.toBeNull();
    await click('Cancel');
    expect([part('edit'), parts?.editForm]).toEqual([null, null]);
    await unmount();
});

test.each([
    { files: 'land', resolve: async () => ['roof.png'], expected: ['assign null', 'save roof.png'] },
    { files: 'fail to land', resolve: () => Promise.reject(new Error('no copy')), expected: ['failed'] },
])('a Save with a new assignee and files that $files writes both or neither', async ({ resolve, expected }) => {
    signedIn.me = testRef('me'.padEnd(32, '0'));
    landing.resolve = resolve;
    writes.length = 0;
    const { unmount } = await renderInDocument(createElement(Host, { entry: { ...row, assignee: signedIn.me } }));
    await click('Edit');
    const form = part('edit')?.querySelector('form');
    const label = [...(form?.querySelectorAll('label') ?? [])].find((entry) => entry.textContent === 'Assignee');
    const assignee = label?.nextElementSibling;
    if (!form || !(assignee instanceof HTMLElement)) throw new Error('no edit form with an assignee');
    await pressTrigger(assignee, 'touch');
    await click('Unassigned');
    const clipboardData = { files: [new File(['pixels'], 'roof.png', { type: 'image/png' })], types: ['Files'] };
    await act(async () => {
        const paste = new Event('paste', { bubbles: true, cancelable: true });
        form.firstElementChild?.dispatchEvent(Object.assign(paste, { clipboardData }));
    });
    await click('Save');
    expect(writes).toEqual([...expected]);
    signedIn.me = undefined;
    await unmount();
});

test('a deleted card hands the deleted state, with nothing that acts', async () => {
    const { unmount } = await renderInDocument(createElement(Host, { deleted: true }));
    expect([parts?.title, parts?.deleted, parts?.editForm]).toEqual(['Audit card', true, null]);
    expect(part('body')?.textContent).toContain('This comment was deleted');
    expect(document.querySelectorAll('button').length).toBe(0);
    await unmount();
});

test.each([
    ['no index row', undefined, 'false'],
    ['a row that counts no reply', 0, 'false'],
    ['a row that counts replies', 2, 'true'],
])('with %s, the thread is told whether it has replies', async (_row, messageCount, told) => {
    const entry = messageCount === undefined ? undefined : { ...row, messageCount };
    const { unmount } = await renderInDocument(createElement(Host, { entry }));
    expect(document.querySelector('[data-has-replies]')?.getAttribute('data-has-replies')).toBe(told);
    await unmount();
});

test('with no card open it hands null, and the frame still renders', async () => {
    const { unmount } = await renderInDocument(createElement(Host, { open: false }));
    expect(parts).toBeNull();
    expect(document.querySelector('main')?.textContent).toBe('Frame');
    await unmount();
});
