import { describe, expect, test } from 'bun:test';
import { describeNotification } from '../../../core/notification/describe';
import type { Notification } from '../../../types/notification';
import { referenceOf } from '../../../types/owner';
import { formatMention } from '../../../validation';

const BOB = referenceOf({ id: 'Bob0123456789abcdefABCDEFghijklm', email: 'bob@eigen.is', isGuest: false });
const nameOf = () => 'Bob Jones';

function notice(overrides: Partial<Notification>): Notification {
    return {
        id: 'n1',
        type: 'chat-message',
        actor: null,
        title: 'Title',
        body: null,
        tag: null,
        read: false,
        createdAt: new Date(0),
        details: null,
        ...overrides,
    };
}

describe('describeNotification', () => {
    test('a chat notice names a token by the name its caller looked up', () => {
        const lines = describeNotification(notice({ body: `hi ${formatMention(BOB)}` }), { nameOf });
        expect(lines.primary).toBe('hi @Bob Jones');
    });

    test('a watcher’s comment notice reads as the server named it, a token in a display name included', () => {
        const body = `“hi @${formatMention(BOB)}”`;
        const lines = describeNotification(
            notice({ type: 'file-event', body, details: { chatName: 'comment-1.eigenchat', pathType: 'doc' } }),
            { nameOf },
        );
        expect(lines.primary).toBe(body);
    });

    test('an unsent invitation says what to do about it', () => {
        const title = 'Invitation not sent: Planning';
        const lines = describeNotification(notice({ type: 'calendar-invite-unsent', title, body: 'Anna and Ben' }), {
            nameOf,
        });
        expect(lines).toEqual({ action: title, primary: 'Anna and Ben', secondary: 'Let them know another way.' });
    });
});
