import { describe, expect, test } from 'bun:test';
import { isClickableNotification, resolveNotificationLink } from '../../../core/notification/resolve-link';
import {
    accessRequestTag,
    calendarInviteTag,
    calendarUnsentTag,
    driveNotOpenTag,
    homeBackupUnverifiedTag,
    MAIL_QUEUE_BACKLOG_TAG,
    serverBackupFailedTag,
    serverBackupNotUploadedTag,
    serverBackupWarningsTag,
} from '../../../core/notification/tags';
import { referenceOf, teamOwnerId } from '../../../types/owner';

describe('isClickableNotification', () => {
    test('a share opens what was shared', () => {
        expect(isClickableNotification('calendar-share', null)).toBe(true);
    });

    test('an unshare has nothing to open', () => {
        expect(isClickableNotification('calendar-unshare', null)).toBe(false);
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

describe('an invitation that was not sent', () => {
    test("opens the organizer's event in Calendar", async () => {
        const tag = calendarUnsentTag('event-1', new Date(2026, 10, 20, 14));
        expect(isClickableNotification('calendar-invite-unsent', tag)).toBe(true);
        expect(await resolveNotificationLink({ type: 'calendar-invite-unsent', tag, details: null }, 'u1')).toBe(
            '/?date=2026-11-20&eventId=event-1',
        );
    });

    test('opens nothing once the event is deleted', () => {
        expect(isClickableNotification('calendar-invite-unsent', null)).toBe(false);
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

describe('an admin alert', () => {
    const anna = 'Anna0123456789abcdefABCDEFghijkl';
    const team = 'Team0123456789abcdefABCDEFghijkl';

    test.each([
        ["a team's drive that can't open", driveNotOpenTag(teamOwnerId(team), 'm1'), `/teams?teamId=${team}`],
        ["a person's drive that can't open", driveNotOpenTag(anna, 'default'), `/users?userId=${anna}`],
        ["a team's backup that did not verify", homeBackupUnverifiedTag(teamOwnerId(team)), `/teams?teamId=${team}`],
        ["a person's backup that did not verify", homeBackupUnverifiedTag(anna), `/users?userId=${anna}`],
        ['a failed server backup', serverBackupFailedTag('schedule'), '/backups'],
        ['a server backup with warnings', serverBackupWarningsTag('eigen-1.tar'), '/backups'],
        ['a server backup that was not uploaded', serverBackupNotUploadedTag('eigen-1.tar'), '/backups'],
    ])('%s opens its page in Admin', async (_what, tag, link) => {
        expect(isClickableNotification('admin-alert', tag)).toBe(true);
        expect(await resolveNotificationLink({ type: 'admin-alert', tag, details: null }, 'u1')).toBe(link);
    });

    test('a mail queue backlog has no page to open', () => {
        expect(isClickableNotification('admin-alert', MAIL_QUEUE_BACKLOG_TAG)).toBe(false);
    });
});
