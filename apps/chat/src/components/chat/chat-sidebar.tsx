// Chat's sidebar: the user's personal chat rooms, then their teams' rooms under one heading, each
// with its members' avatars and a dot when it has unread messages.

import { useNavigate } from '@tanstack/react-router';
import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { useChatSections, useUnreadChatIds } from '@workspace/lib/chat';
import { useDriveAccess } from '@workspace/lib/drive';
import type { DrivePath } from '@workspace/lib/types/drive';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import { ChatCreateWizard } from '@workspace/ui/components/chat';
import { StorageUsage } from '@workspace/ui/components/home';
import { SidebarBody, SidebarItem, SidebarSection } from '@workspace/ui/components/layout/sidebar';
import { PrimaryActionButton } from '@workspace/ui/components/primary-action-button';
import { UnreadDot } from '@workspace/ui/components/unread-dot';
import { AvatarStack, UserAvatar } from '@workspace/ui/components/user';
import { MessageSquare } from 'lucide-react';
import { useState } from 'react';

const MAX_AVATARS = 4;

type ChatSidebarProps = {
    condensed?: boolean;
};

export function ChatSidebar({ condensed = false }: ChatSidebarProps) {
    const navigate = useNavigate();
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const unreadChatIds = useUnreadChatIds(user?.id ?? '');
    const { personal, teams, isLoading, error } = useChatSections();
    const [createChatOpen, setCreateChatOpen] = useState(false);

    const teamChats = teams.flatMap((team) => team.chats);

    return (
        <>
            <SidebarBody>
                {!isGuest && (
                    <PrimaryActionButton
                        label="New chat"
                        condensed={condensed}
                        onClick={() => setCreateChatOpen(true)}
                    />
                )}

                {isLoading ? (
                    <SidebarSection condensed={condensed} loading />
                ) : error ? (
                    <SidebarSection condensed={condensed} error="Could not load chats." />
                ) : (
                    personal.length > 0 && (
                        <SidebarSection condensed={condensed}>
                            {personal.map((chat) => (
                                <ChatItem
                                    key={chat.id}
                                    chat={chat}
                                    condensed={condensed}
                                    hasUnread={unreadChatIds.has(chat.id)}
                                />
                            ))}
                        </SidebarSection>
                    )
                )}

                {teamChats.length > 0 && (
                    <SidebarSection condensed={condensed} title={condensed ? undefined : 'Team chats'}>
                        {teamChats.map((chat) => (
                            <ChatItem
                                key={chat.id}
                                chat={chat}
                                condensed={condensed}
                                hasUnread={unreadChatIds.has(chat.id)}
                            />
                        ))}
                    </SidebarSection>
                )}

                {/* A guest has no storage of their own. */}
                {!isGuest && (
                    <StorageUsage budget="drive" className="mt-auto" condensed={condensed} onlyWhenNearlyFull />
                )}
            </SidebarBody>

            {!isGuest && (
                <ChatCreateWizard
                    open={createChatOpen}
                    onOpenChange={setCreateChatOpen}
                    onNavigate={(path) =>
                        navigate({
                            to: '/$ownerId/$mountId/$chatId',
                            params: { ownerId: path.ownerId, mountId: path.mountId, chatId: path.id },
                        })
                    }
                />
            )}
        </>
    );
}

type ChatItemProps = {
    chat: DrivePath;
    condensed: boolean;
    hasUnread: boolean;
};

function ChatItem({ chat, condensed, hasUnread }: ChatItemProps) {
    // The sidebar needs only the owner and the direct access entries, so an empty breadcrumb skips the fetch of
    // the access a chat inherits from its folders.
    const { allEntries } = useDriveAccess(chat, []);
    const label = stripEigenExtension(chat.name || 'Unnamed chat');
    const to = `/${chat.ownerId}/${chat.mountId}/${chat.id}`;

    return (
        <SidebarItem
            icon={
                <div className="relative">
                    <MessageSquare className="h-4 w-4" />
                    {hasUnread && <UnreadDot />}
                </div>
            }
            label={label}
            to={to}
            condensed={condensed}
        >
            {!condensed && (
                // Smaller pictures than elsewhere, as they stand in a row of text, so they overlap less.
                <AvatarStack className="ml-auto -space-x-2 *:ring-1">
                    {allEntries.slice(0, MAX_AVATARS).map((entry) => (
                        <UserAvatar key={entry.id} reference={entry.id} className="h-4 w-4" />
                    ))}
                </AvatarStack>
            )}
        </SidebarItem>
    );
}
