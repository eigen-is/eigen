// The rows of a comment's or a board card's menu: view, edit, color, assign, resolve or reopen, and delete. Where there
// is no comment it draws only the Add row. A card's own menu draws the rows alone; a host's menu, such as a cell's,
// draws them in its groups.

import { useMyReference } from '@workspace/lib/auth';
import { EIGEN_STICKIES_COLORS, softMark } from '@workspace/lib/constants/colors';
import type { CommentEntry } from '@workspace/lib/types/chat';
import type { CommentCard } from '@workspace/lib/types/comments';
import type { EffectiveMember } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { Check, MessageSquare, MessageSquarePlus, Palette, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { MenuSections } from '../context-menu/menu-sections';
import { ChoiceMenuSub, DropdownMenuItem } from '../dropdown-menu';
import { AssigneeMenuItems } from './assignee-menu-items';

export type CommentContextMenuItem = { card: CommentCard; entry: CommentEntry | undefined };

type CommentMenuItemsProps = {
    item: CommentContextMenuItem | null;
    // Noun in user-visible labels: "Edit {noun}", "{Noun} color", "Delete {noun}".
    noun?: string;
    onAddComment?: () => void;
    onOpen?: (cardId: string) => void;
    onEdit?: (cardId: string) => void;
    onChangeColor?: (cardId: string, color: string) => void;
    onResolve?: (chatName: string, title?: string) => void;
    onReopen?: (chatName: string, title?: string) => void;
    onDelete?: (cardId: string) => void;
    members?: readonly EffectiveMember[];
    onAssign?: (chatName: string, assignee: Reference | null, title?: string) => void;
    // Alone, as a card's own menu, the rows take MenuSections' groups. In a host's menu about something else (a
    // cell, an image) the host draws 'rows' in its collaborate group and 'delete' in its destructive group.
    part?: 'rows' | 'delete';
};

export function CommentMenuItems({
    item,
    noun = 'comment',
    onAddComment,
    onOpen,
    onEdit,
    onChangeColor,
    onResolve,
    onReopen,
    onDelete,
    members,
    onAssign,
    part,
}: CommentMenuItemsProps) {
    const me = useMyReference();
    const Noun = noun.charAt(0).toUpperCase() + noun.slice(1);
    if (!item) {
        if (!onAddComment || part === 'delete') return null;
        return (
            <DropdownMenuItem onClick={onAddComment}>
                <MessageSquarePlus className="h-4 w-4" /> Add {noun}
            </DropdownMenuItem>
        );
    }
    const { card, entry } = item;
    // A missing entry is a thread with no row, open and unassigned (matchesCommentFilter's rule). Its first message
    // adds the row.
    const { chatName } = card;
    const status = entry?.status ?? 'open';
    const view = onOpen && (
        <DropdownMenuItem onClick={() => onOpen(card.id)}>
            <MessageSquare className="h-4 w-4" /> View {noun}
        </DropdownMenuItem>
    );
    const organize = (
        <>
            {onEdit && (
                <DropdownMenuItem onClick={() => onEdit(card.id)}>
                    <Pencil className="h-4 w-4" /> Edit {noun}
                </DropdownMenuItem>
            )}
            {onChangeColor && (
                <ChoiceMenuSub
                    trigger={
                        <>
                            <Palette className="h-4 w-4" /> {Noun} color
                        </>
                    }
                    value={card.color}
                    options={EIGEN_STICKIES_COLORS[0].map((c) => ({
                        value: c.value,
                        label: (
                            <>
                                <span
                                    className="h-4 w-4 shrink-0 rounded-full border border-border/50"
                                    style={{ backgroundColor: softMark(c.value) }}
                                />
                                {c.name}
                            </>
                        ),
                    }))}
                    onChange={(color) => onChangeColor(card.id, color)}
                />
            )}
            {onAssign && members && me && (
                <AssigneeMenuItems
                    members={members}
                    me={me}
                    assignee={entry?.assignee ?? null}
                    onAssign={(assignee) => onAssign(chatName, assignee, card.title)}
                />
            )}
            {status === 'open' && onResolve && (
                <DropdownMenuItem onClick={() => onResolve(chatName, card.title)}>
                    <Check className="h-4 w-4" /> Resolve {noun}
                </DropdownMenuItem>
            )}
            {status === 'resolved' && onReopen && (
                <DropdownMenuItem onClick={() => onReopen(chatName, card.title)}>
                    <RotateCcw className="h-4 w-4" /> Reopen {noun}
                </DropdownMenuItem>
            )}
        </>
    );
    const remove = onDelete && (
        <DropdownMenuItem variant="destructive" onClick={() => onDelete(card.id)}>
            <Trash2 className="h-4 w-4" /> Delete {noun}
        </DropdownMenuItem>
    );
    if (part === 'rows') {
        return (
            <>
                {view}
                {organize}
            </>
        );
    }
    if (part === 'delete') return remove ?? null;
    return <MenuSections open={view} organize={organize} destructive={remove} />;
}
