// One row of the Drive table: the item's icon and name, with its owner, sharing, size and date in the
// columns the container is wide enough for, and a ⋮ that opens the row menu. DriveTable draws one per
// item and hands it the listing's controller for selection, drag and menus.

import { formatDateTime } from '@workspace/lib/date';
import { formatFileSize } from '@workspace/lib/format';
import type { DrivePath } from '@workspace/lib/types/drive';
import { parseReference } from '@workspace/lib/types/owner';
import { cn } from '@workspace/ui/lib/utils';
import type { useLongPress } from '../../hooks/use-long-press';
import { ContextMenuButton } from '../context-menu';
import { UnreadDot } from '../unread-dot';
import { UserAvatar } from '../user/user-avatar';
import { DriveItemNameLink } from './drive-item-name-link';
import { DriveShareSummary } from './drive-share-summary';
import { getFileIcon, getFilePresentation } from './file-presentation';
import type { useDriveItemController } from './use-drive-item-controller';

type DriveRowProps = {
    item: DrivePath;
    index: number;
    // The open row, such as the one whose details show beside the list.
    isActive: boolean;
    isCursor: boolean;
    isSelected: boolean;
    disabled: boolean;
    gridCols: string;
    coarse: boolean;
    controller: ReturnType<typeof useDriveItemController>;
    // The table shares one useLongPress, and bind(item) gives this row its touch handlers.
    longPressBind: ReturnType<typeof useLongPress<DrivePath>>['bind'];
    getItemHref?: (item: DrivePath) => string | undefined;
    onItemClick?: (item: DrivePath) => void;
    onShareClick?: (item: DrivePath) => void;
    hideOwner?: boolean;
    hideShared?: boolean;
    hideModified?: boolean;
    hideActions?: boolean;
    getItemDate?: (item: DrivePath) => Date | null;
    ancestorBreadcrumb: readonly DrivePath[];
    unreadPathIds?: ReadonlySet<string>;
};

export function DriveRow({
    item,
    index,
    isActive,
    isCursor,
    isSelected,
    disabled,
    gridCols,
    coarse,
    controller,
    longPressBind,
    getItemHref,
    onItemClick,
    onShareClick,
    hideOwner = false,
    hideShared = false,
    hideModified = false,
    hideActions = false,
    getItemDate,
    ancestorBreadcrumb,
    unreadPathIds,
}: DriveRowProps) {
    const {
        selection,
        drag,
        handleContextMenu,
        openContextMenuBelow,
        isValidFolderDrop,
        getDropProps,
        dragOverItemId,
    } = controller;
    const presentation = getFilePresentation(item.mimeType, item.type, item.name);
    const itemDate = getItemDate ? getItemDate(item) : item.updatedAt;

    return (
        <div
            role="row"
            aria-rowindex={index + 1}
            className={cn(
                'grid border-b eigen-list-item app-gutter-x',
                gridCols,
                // As in Mail: the open row gets the stripe and the wash, the cursor on another row the stripe only.
                isActive && 'eigen-list-item-active',
                !isActive && isCursor && 'eigen-list-item-cursor',
                isSelected && 'eigen-list-item-selected',
                dragOverItemId === item.id && isValidFolderDrop(item) && 'bg-accent',
                // A disabled row keeps its pointer events, so a right-click on it lands here and never opens the
                // background menu. Its other handlers below do nothing while it is disabled.
                disabled && 'opacity-40',
            )}
            onClick={(e) => {
                if (disabled) return;
                selection.handleItemClick(item.id, e);
                if (!e.shiftKey && !e.metaKey && !e.ctrlKey) {
                    onItemClick?.(item);
                }
            }}
            onContextMenu={
                hideActions
                    ? (e) => {
                          // A picker row has no actions. The right-click still must not reach DriveBrowser's
                          // background menu, which would offer a new folder beside this row.
                          e.preventDefault();
                          e.stopPropagation();
                      }
                    : (e) => handleContextMenu(e, item)
            }
            {...(disabled || hideActions ? {} : longPressBind(item))}
            {...(disabled ? {} : drag.getDragProps(item))}
            {...(disabled ? {} : getDropProps(item))}
        >
            {/* The height goes by the window, as the ⋮ that sets it hides once the details beside the list narrow it. */}
            <div className={cn('pr-2 py-1.5 flex items-center min-w-0', !hideActions && 'md:min-h-10')}>
                <div className="relative mr-2 flex-shrink-0">
                    {getFileIcon(item.mimeType, item.type, item.name, {
                        className: 'h-4 w-4',
                        style: { color: presentation.colorVar, fill: presentation.fillColorVar },
                    })}
                    {unreadPathIds?.has(item.id) && <UnreadDot />}
                </div>
                <DriveItemNameLink name={item.name} href={getItemHref?.(item)} />
            </div>
            {!hideOwner && (
                <div className="hidden @[800px]:flex items-center justify-center px-2 py-1.5">
                    <div className="-my-0.5">
                        <UserAvatar reference={parseReference(item.ownerId)?.ref} size="sm" tooltip />
                    </div>
                </div>
            )}
            {!hideShared && (
                <div className="hidden @[800px]:flex items-center justify-center px-2 py-1.5 group">
                    <DriveShareSummary
                        path={item}
                        onClick={onShareClick && (() => onShareClick(item))}
                        showIconOnHover={!!onShareClick}
                        ancestorBreadcrumb={ancestorBreadcrumb}
                        // The row's menu key reaches Share, so Tab doesn't stop on every row.
                        tabIndex={-1}
                    />
                </div>
            )}
            <div className="hidden @[800px]:flex items-center justify-end pl-2 pr-4 py-1.5 whitespace-nowrap text-xs text-muted-foreground">
                {formatFileSize(item.size)}
            </div>
            {!hideModified && (
                <div className="hidden @[600px]:flex items-center justify-end px-2 py-1.5 whitespace-nowrap text-xs text-muted-foreground">
                    {itemDate ? formatDateTime(itemDate) : 'Unknown'}
                </div>
            )}
            {!hideActions && (
                <div
                    className={
                        coarse
                            ? 'flex items-center justify-center py-1.5'
                            : 'hidden @[800px]:flex items-center justify-center py-1.5'
                    }
                >
                    <ContextMenuButton onOpen={(button) => openContextMenuBelow(button, item)} className="h-7 w-7" />
                </div>
            )}
        </div>
    );
}
