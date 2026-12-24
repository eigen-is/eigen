// Turns a notification into the link its row opens, when the bell's row or a toast's View action is clicked. No URL
// is stored, so the link comes from the tag, and a Drive item is fetched at click time, so the link follows the item
// to the app its type opens in and survives a move.

import {
    driveApi,
    getAdminAppUrl,
    getCalendarAppUrl,
    getDriveAppUrl,
    getDriveItemUrl,
    getDriveShareUrl,
    getMailboxUrl,
} from '@workspace/lib/api';
import { calendarEventLink } from '@workspace/lib/calendar';
import { MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import type { DrivePath } from '@workspace/lib/types/drive';
import { isChatType, isCollabType } from '@workspace/lib/types/drive';
import type { ChatNotificationThread, Notification, NotificationPath } from '@workspace/lib/types/notification';
import {
    CHAT_NOTIFICATION_TYPES,
    parseAccessRequestTag,
    parseAdminAlertTag,
    parseCalendarInviteTag,
    parseChatNotificationThread,
    parsePathTag,
} from './tags';

export function isClickableNotification(type: string, tag: string | null): boolean {
    if (type === 'admin-alert') return !!tag && adminAlertLink(tag) !== null;
    // An answer that came from deleting an invitation, or one date of it, is about something that is gone.
    if (type === 'calendar-invite-unsent') return !!tag;
    return [
        ...CHAT_NOTIFICATION_TYPES,
        'share',
        'calendar-share',
        'calendar-invite',
        'calendar-invite-updated',
        'calendar-invite-cancelled',
        'mail',
        'access-request',
        'file-event',
    ].includes(type);
}

// `userId` is whose notification it is, so a mail one opens the user's own mailbox.
export async function resolveNotificationLink(
    notification: Pick<Notification, 'type' | 'tag' | 'details'>,
    userId: string,
): Promise<string | null> {
    const { type, tag, details } = notification;
    if (!tag) return null;

    if (CHAT_NOTIFICATION_TYPES.some((t) => t === type))
        return resolveDriveLink(parseChatNotificationThread(type, tag));

    switch (type) {
        case 'share':
            return resolveDriveLink(parsePathTag('share', tag));

        case 'calendar-invite':
        case 'calendar-invite-updated':
        case 'calendar-invite-cancelled':
        case 'calendar-invite-unsent': {
            const parsed = parseCalendarInviteTag(tag);
            if (!parsed?.startTime) return getCalendarAppUrl();
            return calendarEventLink({ date: new Date(parsed.startTime), eventId: parsed.eventId });
        }

        case 'calendar-share':
            return getCalendarAppUrl();

        case 'mail': {
            const mailId = details && 'mailId' in details ? details.mailId : undefined;
            return getMailboxUrl(userId, MAILBOX_INBOX, mailId ? { mailId } : {});
        }

        case 'access-request': {
            const parsed = parseAccessRequestTag(tag);
            if (!parsed) return null;
            const path = await fetchDrivePath(parsed);
            if (!path) return null;
            return getDriveAppUrl(
                `fs/${parsed.ownerId}/${parsed.mountId}/${path.parentId ?? path.id}?sharePathId=${parsed.pathId}&shareRef=${encodeURIComponent(parsed.requester)}`,
            );
        }

        case 'file-event': {
            const parsed = parsePathTag('file-event', tag);
            if (!parsed) return getDriveAppUrl();
            const path = await fetchDrivePath(parsed);
            if (!path) return getDriveAppUrl();
            if (isCollabType(path.type) || isChatType(path.type)) {
                const cardId = details && 'cardId' in details ? details.cardId : undefined;
                const chatName = details && 'chatName' in details ? details.chatName : undefined;
                const itemUrl = getDriveItemUrl(path, { card: cardId, chat: chatName });
                if (itemUrl) return itemUrl;
            }
            return getDriveAppUrl(`fs/${parsed.ownerId}/${parsed.mountId}/${path.parentId ?? path.id}?pid=${path.id}`);
        }

        case 'admin-alert':
            return adminAlertLink(tag);

        default:
            return null;
    }
}

function adminAlertLink(tag: string): string | null {
    const about = parseAdminAlertTag(tag);
    if (about === 'server-backups') return getAdminAppUrl('backups');
    switch (about?.type) {
        case 'team':
            return getAdminAppUrl(`teams?teamId=${about.id}`);
        case 'user':
            return getAdminAppUrl(`users?userId=${about.id}`);
        default:
            return null;
    }
}

async function resolveDriveLink(parsed: ChatNotificationThread | null): Promise<string> {
    if (!parsed) return getDriveAppUrl();
    const path = await fetchDrivePath(parsed);
    if (!path) return getDriveAppUrl();
    return getDriveShareUrl(path, { chat: parsed.chatName });
}

async function fetchDrivePath(path: NotificationPath): Promise<DrivePath | null> {
    const response = await driveApi({ ownerId: path.ownerId })({ mountId: path.mountId })
        .path({ pathId: path.pathId })
        .get();
    return response.error ? null : response.data;
}
