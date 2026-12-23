// Handles the notification events from the stream: each refreshes the bell, and notification:created also raises the
// toast, except for a chat or comment thread the user is looking at. Every toast has a row in the bell.

import type { QueryClient } from '@tanstack/react-query';
import { publicUserKeys, shownPerson } from '@workspace/lib/public';
import type { Contact } from '@workspace/lib/types/contact';
import type { Person } from '@workspace/lib/types/public';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import type { ExternalToast } from 'sonner';
import { toast } from 'sonner';
import { formatChatPreview } from '../chat/format-preview';
import { contactKeys } from '../contacts/hooks/keys';
import { CHAT_TEXT_NOTIFICATION_TYPES } from './describe';
import { invalidateNotificationsSoon } from './hooks/keys';
import { isClickableNotification, resolveNotificationLink } from './resolve-link';
import { parseChatNotificationThread } from './tags';

export function handleNotificationSSEvent(event: SSEvent, queryClient: QueryClient, userId: string): void {
    switch (event.type) {
        case SSEventType.NOTIFICATION_CREATED: {
            invalidateNotificationsSoon(queryClient, userId);
            const { notificationType, tag } = event;
            const isChatText = CHAT_TEXT_NOTIFICATION_TYPES.has(notificationType);
            if (isChatText && tag && isThreadOnScreen(notificationType, tag)) break;
            // A chat toast carries the raw message text. It names each person as the caches already know them, and
            // this scope doesn't know who the viewer is, so an emote aimed at them names them, not "you".
            let description = event.body;
            if (description && isChatText) {
                const contacts = queryClient.getQueryData<Contact[]>(contactKeys.lists(userId)) ?? [];
                description = formatChatPreview(description, {
                    nameOf: (ref) => {
                        const person = queryClient.getQueryData<Person>(publicUserKeys.person(ref, true));
                        return person && shownPerson(ref, person, contacts).displayName;
                    },
                });
            }
            const options: ExternalToast = description ? { description } : {};
            if (tag && isClickableNotification(notificationType, tag)) {
                options.action = {
                    label: 'View',
                    onClick: () => {
                        resolveNotificationLink({ type: notificationType, tag, details: null }, userId)
                            .then((url) => {
                                if (url) window.location.assign(url);
                            })
                            .catch(() => {});
                    },
                };
            }
            toast(event.title, options);
            break;
        }

        case SSEventType.NOTIFICATION_CHANGED:
            invalidateNotificationsSoon(queryClient, userId);
            break;
    }
}

// The URL alone says which thread is open: a room by its path, a comment thread by its document's ?chat=.
function isThreadOnScreen(type: string, tag: string): boolean {
    const thread = parseChatNotificationThread(type, tag);
    if (!thread || document.visibilityState === 'hidden') return false;
    const { pathname, search } = window.location;
    const openChatName = new URLSearchParams(search).get('chat') ?? undefined;
    return pathname.split('/').includes(thread.pathId) && thread.chatName === openChatName;
}
