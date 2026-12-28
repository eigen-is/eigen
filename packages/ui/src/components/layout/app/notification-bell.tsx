// The bell in every app's top bar: the unread count, and a list of the user's notifications that opens what each one
// names. It says there are none only once its first fetch has answered, and what went wrong when that failed.
// describeNotification gives each row its words, and the row shows who acted by reference.

import { useAuth, useMyReference } from '@workspace/lib/auth';
import { peopleInChatPreview } from '@workspace/lib/chat';
import {
    CHAT_TEXT_NOTIFICATION_TYPES,
    describeNotification,
    isClickableNotification,
    resolveNotificationLink,
    useDismissNotification,
    useMarkAllNotificationsRead,
    useMarkNotificationRead,
    useNotifications,
    useUnreadNotificationCount,
} from '@workspace/lib/notification';
import { usePeople } from '@workspace/lib/public';
import type { Notification } from '@workspace/lib/types/notification';
import { Bell, Check, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ActivityRow } from '../../activity-row';
import { Button } from '../../button';
import { CountBadge } from '../../count-badge';
import { Popover, PopoverContent, PopoverTrigger } from '../../popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../tooltip';
import { LoadErrorState } from './error-state';
import { LoadingState } from './loading-state';
import { NotificationBadge } from './notification-badge';

type PreviewOptions = Parameters<typeof describeNotification>[1];

type NotificationItemProps = {
    ownerId: string;
    notification: Notification;
    previewOpts: PreviewOptions;
    onMarkRead: (id: string) => void;
    onDismiss: (id: string) => void;
};

function NotificationItem({ ownerId, notification, previewOpts, onMarkRead, onDismiss }: NotificationItemProps) {
    const lines = describeNotification(notification, previewOpts);
    const details = notification.details;
    const pathType = details && 'pathType' in details ? details.pathType : undefined;

    const handleOpen = async () => {
        if (!notification.read) onMarkRead(notification.id);
        const url = await resolveNotificationLink(notification, ownerId);
        if (url) window.location.assign(url);
    };

    return (
        <ActivityRow
            actor={notification.actor}
            badge={<NotificationBadge type={notification.type} pathType={pathType} />}
            action={lines.action}
            primary={lines.primary}
            secondary={lines.secondary}
            createdAt={notification.createdAt}
            unread={!notification.read}
            onOpen={isClickableNotification(notification.type, notification.tag) ? handleOpen : undefined}
            trailing={
                <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Dismiss notification"
                    className="shrink-0 h-6 w-6 opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                    onClick={(e) => {
                        e.stopPropagation();
                        onDismiss(notification.id);
                    }}
                >
                    <X className="h-3 w-3" />
                </Button>
            }
        />
    );
}

export function NotificationBell() {
    const [open, setOpen] = useState(false);
    const auth = useAuth();
    const ownerId = auth.user?.id ?? '';
    const { data: count = 0 } = useUnreadNotificationCount(ownerId);
    const { data: notifications, isPending, error } = useNotifications(ownerId, open);
    const markAllRead = useMarkAllNotificationsRead(ownerId);
    const markRead = useMarkNotificationRead(ownerId);
    const dismiss = useDismissNotification(ownerId);

    // The people a chat body names, such as a mention or an emote's target, are looked up for their names.
    const people = useMemo(
        () => [
            ...new Set(
                (notifications ?? []).flatMap((n) =>
                    CHAT_TEXT_NOTIFICATION_TYPES.has(n.type) ? peopleInChatPreview(n.body ?? '') : [],
                ),
            ),
        ],
        [notifications],
    );
    const named = usePeople(people);
    const viewer = useMyReference();
    const previewOpts = useMemo<PreviewOptions>(
        () => ({ nameOf: (ref) => named[ref]?.displayName, viewer }),
        [named, viewer],
    );

    if (!auth.isAuthenticated) return null;

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <PopoverTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label={count > 0 ? `Notifications, ${count} unread` : 'Notifications'}
                            className="relative h-8 w-8 text-[var(--topbar-icon)] hover:bg-[var(--topbar-icon-hover-bg)] hover:text-[var(--topbar-icon-hover-fg)]"
                        >
                            <Bell className="h-4 w-4" />
                            <CountBadge count={count} />
                        </Button>
                    </PopoverTrigger>
                </TooltipTrigger>
                {/* The top bar leaves room only below, where a pointer back on the bell would lay it over the list. */}
                {!open && <TooltipContent>Notifications</TooltipContent>}
            </Tooltip>
            <PopoverContent className="w-80 sm:w-96 p-0" align="end">
                <div className="flex items-center justify-between app-gutter-x py-2 border-b">
                    <span className="text-sm font-medium">Notifications</span>
                    {count > 0 && (
                        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => markAllRead.mutate()}>
                            <Check className="h-3 w-3 mr-1" />
                            Mark all read
                        </Button>
                    )}
                </div>
                <div className="max-h-80 sm:max-h-112 overflow-y-auto">
                    {isPending && (
                        <div className="h-21">
                            <LoadingState />
                        </div>
                    )}
                    {error && !notifications && <LoadErrorState what="notifications" error={error} />}
                    {notifications?.length === 0 && (
                        <div className="px-3 py-8 text-center text-sm text-muted-foreground">No notifications</div>
                    )}
                    {notifications?.map((n) => (
                        <div key={n.id} className="group/item border-b last:border-b-0">
                            <NotificationItem
                                ownerId={ownerId}
                                notification={n}
                                previewOpts={previewOpts}
                                onMarkRead={(id) => markRead.mutate(id)}
                                onDismiss={(id) => dismiss.mutate(id)}
                            />
                        </div>
                    ))}
                </div>
            </PopoverContent>
        </Popover>
    );
}
