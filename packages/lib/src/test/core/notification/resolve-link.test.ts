import { describe, expect, test } from 'bun:test';
import { isClickableNotification, resolveNotificationLink } from '../../../core/notification/resolve-link';
import { accessRequestTag, calendarInviteTag } from '../../../core/notification/tags';
import { referenceOf } from '../../../types/owner';

describe('isClickableNotification', () => {
    test('a share opens what was shared', () => {
        expect(isClickableNotification('calendar-share')).toBe(true);
    });

    test('an unshare has nothing to open', () => {
        expect(isClickableNotification('calendar-unshare')).toBe(false);
    });
});

describe('resolveNotificationLink', () => {
    test("an invitation opens Calendar on the event's local day, with the event", async () => {
        const tag = calendarInviteTag('organizer-event-1', new Date(2026, 10, 20, 14));
        expect(await resolveNotificationLink({ type: 'calendar-invite', tag, details: null }, 'u1')).toBe(
            '/?date=2026-11-20&eventId=organizer-event-1',
        );
    });
});

describe('a mail notification', () => {
    test("opens the message in the inbox of the user's own account", async () => {
        const link = (details: { mailId: string } | null) =>
            resolveNotificationLink({ type: 'mail', tag: 'mail', details }, 'u1');
        expect(await link({ mailId: 'm1' })).toBe('/u1/inbox?mailId=m1');
        expect(await link(null)).toBe('/u1/inbox');
    });
});

describe('an access request', () => {
    test("opens the share dialog with the requester's reference, never an address", async () => {
        const anna = referenceOf({ id: 'Anna0123456789abcdefABCDEFghijkl', email: 'anna@acme.com', isGuest: false });
        const tag = accessRequestTag({ ownerId: 'owner-1', mountId: 'default', pathId: 'doc-1' }, anna);
        const fetchBefore = globalThis.fetch;
        globalThis.fetch = Object.assign(async () => Response.json({ id: 'doc-1', parentId: 'folder-1' }), {
            preconnect: fetchBefore.preconnect,
        });
        try {
            const link = await resolveNotificationLink({ type: 'access-request', tag, details: null }, 'u1');
            expect(link).toContain(`fs/owner-1/default/folder-1?sharePathId=doc-1&shareRef=${anna}`);
            expect(link).not.toContain('anna@acme.com');
        } finally {
            globalThis.fetch = fetchBefore;
        }
    });
});
