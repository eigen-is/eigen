// The Stickies board's bar: File, Edit, Insert and Filter menus on the left, the color filter dots in the middle
// and the share cluster on the right. The board owns the comment filter the Filter menu and the dots edit. The bar
// holds which menu is open, so a pick in Filter that the menu can't close itself, such as an assignee, closes it.

import { useYjsUndoState } from '@workspace/lib/collab';
import type { useCommentFilter } from '@workspace/lib/comments';
import { useIsCompactToolbar } from '@workspace/lib/media';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { EffectiveMember } from '@workspace/lib/types/drive-access';
import { CommentColorFilterRow, CommentFilterMenuItems, FilterSummary } from '@workspace/ui/components/comments';
import { DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import {
    AppBarMenu,
    CenteredToolbar,
    DocumentShareCluster,
    EditMenu,
    FileMenu,
} from '@workspace/ui/components/layout/toolbar';
import { Menubar } from '@workspace/ui/components/menubar';
import { Plus, SquareKanban } from 'lucide-react';
import { useState } from 'react';
import type * as Y from 'yjs';

type ToolbarProps = {
    canWrite: boolean;
    offline: boolean;
    storageUnavailable: boolean;
    undoManager: Y.UndoManager | null;
    onAccessDialogOpen: () => void;
    onAddColumn: () => void;
    path: DrivePath;
    filter: ReturnType<typeof useCommentFilter>;
    members: readonly EffectiveMember[];
    onToggleActivity?: () => void;
    activityOpen: boolean;
};

export function Toolbar({
    canWrite,
    offline,
    storageUnavailable,
    undoManager,
    onAccessDialogOpen,
    onAddColumn,
    path,
    filter,
    members,
    onToggleActivity,
    activityOpen,
}: ToolbarProps) {
    const { canUndo, canRedo, undo, redo } = useYjsUndoState(undoManager, canWrite);
    const isCompact = useIsCompactToolbar();
    const [openMenu, setOpenMenu] = useState('');

    return (
        <CenteredToolbar
            left={
                <Menubar value={openMenu} onValueChange={setOpenMenu}>
                    <FileMenu
                        path={path}
                        canWrite={canWrite}
                        onAccessDialogOpen={onAccessDialogOpen}
                        createLabel="New stickies"
                        createIcon={SquareKanban}
                        createType="stickies"
                    />
                    <EditMenu canEdit={canWrite} canUndo={canUndo} canRedo={canRedo} onUndo={undo} onRedo={redo} />
                    {canWrite && (
                        <AppBarMenu label="Insert">
                            <DropdownMenuItem onClick={onAddColumn}>
                                <Plus className="h-4 w-4" /> Column
                            </DropdownMenuItem>
                        </AppBarMenu>
                    )}
                    <AppBarMenu label="Filter" value="filter">
                        <CommentFilterMenuItems filter={filter} members={members} onClose={() => setOpenMenu('')} />
                    </AppBarMenu>
                </Menubar>
            }
            center={
                isCompact ? null : (
                    <div className="flex items-center gap-1.5">
                        <CommentColorFilterRow filter={filter} />
                        {filter.isActive && <FilterSummary filter={filter} onClear={filter.clear} inline />}
                    </div>
                )
            }
            right={
                <DocumentShareCluster
                    canWrite={canWrite}
                    offline={offline}
                    storageUnavailable={storageUnavailable}
                    onAccessDialogOpen={onAccessDialogOpen}
                    onToggleActivity={onToggleActivity}
                    activityOpen={activityOpen}
                    watchTarget={{ ownerId: path.ownerId, mountId: path.mountId, pathId: path.id }}
                />
            }
        />
    );
}
