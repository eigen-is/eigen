// A sidebar row that can be edited, such as a contact label or a mail folder: the caller's item with a pencil at its
// right that shows on hover and opens the caller's edit dialog. The item's link keeps its label clear of the pencil
// and stays lit while the pointer is on the pencil. The condensed rail shows the item alone.

import { Pencil } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn, SOFT_HOVER_REVEAL_CLASS } from '../../../lib/utils';
import { TooltipButton } from '../toolbar/tooltip-button';

type EditableSidebarItemProps = {
    children: ReactNode;
    editLabel: string;
    onEdit: () => void;
    condensed?: boolean;
};

export function EditableSidebarItem({ children, editLabel, onEdit, condensed = false }: EditableSidebarItemProps) {
    return (
        <div
            className={cn(
                'group relative',
                !condensed && '[&_a]:pr-8 hover:[&_a]:bg-muted hover:[&_a]:text-foreground',
            )}
        >
            {children}
            {/* Beside the link, or a click on it would open the item too. */}
            {!condensed && (
                <div className={cn(SOFT_HOVER_REVEAL_CLASS, 'absolute inset-y-0 right-2 flex items-center')}>
                    <TooltipButton icon={Pencil} tooltipText={editLabel} onClick={onEdit} />
                </div>
            )}
        </div>
    );
}
