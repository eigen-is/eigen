import { afterAll, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { ExternalToast } from 'sonner';
import { publicUserKeys } from '../../../core/public/hooks/keys';
import { referenceOf } from '../../../types/owner';
import type { Person } from '../../../types/public';
import { SSEventType } from '../../../types/sse';
import { formatMention } from '../../../validation';

// The toast is what this file is about, so sonner is swapped for a recorder.
const realSonnerModule = { ...(await import('sonner')) };
const toasts: { title: string; description: ExternalToast['description'] }[] = [];
mock.module('sonner', () => ({
    toast: (title: string, options: ExternalToast) => toasts.push({ title, description: options.description }),
}));
afterAll(() => {
    mock.module('sonner', () => realSonnerModule);
});

const { handleNotificationSSEvent } = await import('../../../core/notification/sse-handlers');

const BOB = referenceOf({ id: 'Bob0123456789abcdefABCDEFghijklm', email: 'bob@eigen.is', isGuest: false });

test('a chat toast names a token as the lookup’s cache knows the person', () => {
    const queryClient = new QueryClient();
    const bob: Person = { kind: 'member', name: 'Bob Jones', email: 'bob@eigen.is', avatar: '' };
    queryClient.setQueryData(publicUserKeys.person(BOB, true), bob);
    handleNotificationSSEvent(
        {
            type: SSEventType.NOTIFICATION_CREATED,
            title: 'New message',
            body: `hi ${formatMention(BOB)}`,
            notificationType: 'chat-message',
        },
        queryClient,
        'me',
    );
    expect(toasts).toEqual([{ title: 'New message', description: 'hi @Bob Jones' }]);
});
