// The docs toolbar's Tools menu: Word count. Viewers get it too. A phone has no room for it, so the share cluster's
// kebab holds Word count there.

import { hotkeyLabel } from '@workspace/lib/hotkey-label';
import { DropdownMenuItem, DropdownMenuShortcut } from '@workspace/ui/components/dropdown-menu';
import { AppBarMenu } from '@workspace/ui/components/layout/toolbar';
import { WholeWord } from 'lucide-react';

export const WORD_COUNT_HOTKEY = 'Mod+Shift+C';

export const WordCountItem = ({ onClick }: { onClick: () => void }) => (
    <DropdownMenuItem onClick={onClick}>
        <WholeWord className="h-4 w-4" /> Word count
        <DropdownMenuShortcut>{hotkeyLabel(WORD_COUNT_HOTKEY)}</DropdownMenuShortcut>
    </DropdownMenuItem>
);

type ToolsMenuProps = {
    keepEditorFocus: (e: Event) => void;
    onWordCount: () => void;
};

export const ToolsMenu = ({ keepEditorFocus, onWordCount }: ToolsMenuProps) => (
    <AppBarMenu label="Tools" onCloseAutoFocus={keepEditorFocus}>
        <WordCountItem onClick={onWordCount} />
    </AppBarMenu>
);
