// The notification types the API and the apps share: which kinds exist, the details each kind carries, and the
// shapes written and read.

import type { DrivePathType } from './drive';
import type { Reference } from './owner';

export type NotificationType =
    | 'share'
    | 'unshare'
    | 'calendar-share'
    | 'calendar-unshare'
    | 'calendar-invite'
    | 'calendar-invite-updated'
    | 'calendar-invite-cancelled'
    | 'calendar-invite-unsent'
    | 'mail'
    | 'mention-chat'
    | 'mention-comment'
    | 'chat-message'
    | 'comment-reply'
    | 'assigned'
    | 'access-request'
    | 'file-event'
    | 'admin-alert';

// The Drive path a notification's tag names.
export type NotificationPath = {
    ownerId: string;
    mountId: string;
    pathId: string;
};

// The thread a chat notification belongs to: a standalone chat's own path, or the container a comment
// sits in plus that comment chat's file name.
export type ChatNotificationThread = NotificationPath & { chatName?: string };

type NotificationDetailsMap = {
    mail: { mailId: string; snippet?: string };
    'calendar-invite': { startTime: number };
    'calendar-invite-updated': { startTime: number };
    share: { pathType?: DrivePathType };
    unshare: { pathType?: DrivePathType };
    'mention-comment': { pathType?: DrivePathType };
    'comment-reply': { pathType?: DrivePathType };
    assigned: { pathType?: DrivePathType };
    'access-request': { message?: string; pathType?: DrivePathType };
    'file-event': { secondary?: string; cardId?: string; chatName?: string; pathType?: DrivePathType };
};

export type NotificationDetails = NotificationDetailsMap[keyof NotificationDetailsMap];

// The write input allows details exactly when the type carries them.
export type NotificationPersistInput = {
    [K in NotificationType]: {
        type: K;
        // Who acted: a member's id or a guest's address. A team and a mail's sender are no actor.
        actor?: Reference | null;
        title: string;
        body?: string | null;
        tag?: string | null;
        coalesce?: boolean;
    } & (K extends keyof NotificationDetailsMap ? { details?: NotificationDetailsMap[K] } : { details?: undefined });
}[NotificationType];

// The type stays a string, because a stored row can hold a retired type and there is no honest value to coerce it to.
export type Notification = {
    id: string;
    type: string;
    actor: Reference | null;
    title: string;
    body: string | null;
    tag: string | null;
    read: boolean;
    createdAt: Date;
    details: NotificationDetails | null;
};
