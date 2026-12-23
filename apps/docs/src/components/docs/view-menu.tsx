// The docs toolbar's View menu: Show outline, which shows and hides the outline over the page's left side. Viewers get
// it too. A phone has no room for it, so the share cluster's kebab holds Show outline there, which opens the outline's
// pane.

import { DropdownMenuCheckboxItem, DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import { AppBarMenu } from '@workspace/ui/components/layout/toolbar';
import { TableOfContents } from 'lucide-react';

export const ShowOutlineItem = ({ onClick }: { onClick: () => void }) => (
    <DropdownMenuItem onClick={onClick}>
        <TableOfContents className="h-4 w-4" /> Show outline
    </DropdownMenuItem>
);

type ViewMenuProps = {
    keepEditorFocus: (e: Event) => void;
    outlineShown: boolean;
    onToggleOutline: () => void;
};

export const ViewMenu = ({ keepEditorFocus, outlineShown, onToggleOutline }: ViewMenuProps) => (
    <AppBarMenu label="View" onCloseAutoFocus={keepEditorFocus}>
        <DropdownMenuCheckboxItem checked={outlineShown} onCheckedChange={onToggleOutline}>
            Show outline
        </DropdownMenuCheckboxItem>
    </AppBarMenu>
);
