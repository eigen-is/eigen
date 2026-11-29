import { afterAll, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { ExternalToast } from 'sonner';
import { contactKeys } from '../../../core/contacts/hooks/keys';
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

test('a chat toast names an outside address by the viewer’s card for it, as the bell does', () => {
    toasts.length = 0;
    const queryClient = new QueryClient();
    const jan = referenceOf({ id: 'guest', email: 'jan@other.org', isGuest: true });
    const person: Person = { kind: 'email', email: 'jan@other.org', memberDomain: false };
    queryClient.setQueryData(publicUserKeys.person(jan, true), person);
    queryClient.setQueryData(contactKeys.lists('me'), [
        { id: 'c1', firstName: 'Jan', lastName: 'Card', email: ['jan@other.org'], etag: 'e1' },
    ]);
    handleNotificationSSEvent(
        {
            type: SSEventType.NOTIFICATION_CREATED,
            title: 'New message',
            body: `hi ${formatMention(jan)}`,
            notificationType: 'chat-message',
        },
        queryClient,
        'me',
    );
    expect(toasts).toEqual([{ title: 'New message', description: 'hi @Jan Card' }]);
});
