// A card as it sits on a board or in a list, such as the comments pane: its cover image, title, a preview of the
// description, how far its checklist is done, and a muted footer with an unread dot, replies, attachments and
// the assignee, whose avatar gets a ring in the app's color on an open card assigned to the viewer. A deleted
// comment keeps the uncolored frame and only its title. The caller handles a click, usually by opening the card
// dialog.

import { useMyReference } from '@workspace/lib/auth';
import { CARD_DESCRIPTION_CLASS } from '@workspace/lib/constants/card';
import { countTaskItems } from '@workspace/lib/html';
import type { Reference } from '@workspace/lib/types/owner';
import { colorSurface } from '@workspace/ui/lib/color-surface';
import { cn } from '@workspace/ui/lib/utils';
import { Check, Paperclip } from 'lucide-react';
import type { HTMLAttributes } from 'react';
import { DeletedComment } from '../comments/deleted-comment';
import { MemberAvatar } from '../comments/member-avatar';
import { Progress } from '../progress';
import { UnreadDot } from '../unread-dot';

type CardTileProps = Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'color'> & {
    title: string;
    description?: string;
    color?: string | null;
    resolved?: boolean;
    replyCount?: number;
    unread?: boolean;
    coverThumbnailUrl?: string;
    attachmentCount?: number;
    assignee?: Reference | null;
    deleted?: boolean;
    ref?: React.Ref<HTMLDivElement>;
};

export function CardTile({
    title,
    description,
    color,
    resolved,
    replyCount,
    unread,
    coverThumbnailUrl,
    attachmentCount,
    assignee,
    deleted,
    onClick,
    onContextMenu,
    className,
    style,
    ref,
    ...rest
}: CardTileProps) {
    const me = useMyReference();
    const { checked, total } = countTaskItems(description ?? '');
    const surface = color && !deleted ? colorSurface(color) : undefined;
    // Open only, as the toolbar badge counts: a resolved card asks nothing more of you.
    const onMyPlate = !resolved && !!me && assignee === me;

    return (
        <div
            ref={ref}
            className={cn(
                'eigen-block w-full select-none p-3 text-sm',
                surface?.className ?? 'border bg-card text-card-foreground',
                onClick && 'cursor-pointer',
                className,
            )}
            style={{ ...surface?.style, ...style }}
            onClick={onClick}
            onContextMenu={onContextMenu}
            {...rest}
        >
            {deleted ? (
                <DeletedComment title={title} />
            ) : (
                <>
                    {coverThumbnailUrl && (
                        <img
                            src={coverThumbnailUrl}
                            alt=""
                            draggable={false}
                            className="mb-2 h-20 w-full object-cover"
                        />
                    )}
                    <span className="line-clamp-2">{title}</span>
                    {description && (
                        <div className={CARD_DESCRIPTION_CLASS} dangerouslySetInnerHTML={{ __html: description }} />
                    )}
                    {total > 0 && (
                        <div className="mt-2 flex items-center gap-2 opacity-60">
                            <Progress
                                aria-label="Checklist"
                                value={(checked / total) * 100}
                                className="flex-1 h-1 bg-current/20"
                                indicatorClassName="bg-current"
                            />
                            <span className="text-xs tabular-nums">
                                {checked}/{total}
                            </span>
                        </div>
                    )}
                    {(unread || !!replyCount || !!attachmentCount || resolved || assignee) && (
                        // Without relative, the dot's hidden word escapes the list's scroll and scrolls the page.
                        <p className="relative text-xs mt-2 flex items-center gap-2">
                            {unread && <UnreadDot className="static shrink-0" />}
                            {!!replyCount && (
                                <span className="opacity-50">
                                    {replyCount} {replyCount === 1 ? 'reply' : 'replies'}
                                </span>
                            )}
                            {!!attachmentCount && (
                                <span className="flex items-center gap-0.5 opacity-50">
                                    <Paperclip className="h-3 w-3" /> {attachmentCount}
                                </span>
                            )}
                            {resolved && <Check className="h-3 w-3 ml-auto opacity-50" />}
                            {assignee && (
                                <MemberAvatar
                                    reference={assignee}
                                    className={cn(
                                        !resolved && 'ml-auto',
                                        onMyPlate ? 'ring-1 ring-(--app-current-color)' : 'opacity-50',
                                    )}
                                />
                            )}
                        </p>
                    )}
                </>
            )}
        </div>
    );
}
