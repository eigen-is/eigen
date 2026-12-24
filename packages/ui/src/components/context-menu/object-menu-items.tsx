// The object menus' and Edit menus' shared rows, one set of labels and order for every host (the writes stay
// host-side), plus the rows of a picture: its crop, flips and reset, and the download of its original file or of the
// image the browser draws of a chart or a selection.

import {
    COPY_HOTKEY,
    CUT_HOTKEY,
    DUPLICATE_HOTKEY,
    PASTE_HOTKEY,
    PASTE_VALUES_HOTKEY,
    SELECT_ALL_HOTKEY,
} from '@workspace/lib/constants/hotkeys';
import { downloadDriveFile } from '@workspace/lib/download';
import { hotkeyLabel } from '@workspace/lib/hotkey-label';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { FlipAxis, ZOp } from '@workspace/lib/vector';
import {
    ArrowDownToLine,
    ArrowUpToLine,
    ChevronDown,
    ChevronUp,
    ClipboardPaste,
    ClipboardType,
    Copy,
    CopyPlus,
    Crop,
    Download,
    FlipHorizontal,
    FlipVertical,
    ImageDown,
    Layers,
    RotateCcw,
    Scissors,
    TextSelect,
    Trash2,
} from 'lucide-react';
import {
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuShortcut,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from '../dropdown-menu';
import { Z_ORDER_ROWS } from '../properties-panel/z-order';

const ORDER_ICONS = { toFront: ArrowUpToLine, forward: ChevronUp, backward: ChevronDown, toBack: ArrowDownToLine };

// Google Slides' Order ▸, with the brackets useZOrderHotkeys answers to. Presentational: the host owns what each op does.
export function OrderMenuSub({ onApply }: { onApply: (op: ZOp) => void }) {
    return (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger>
                <Layers className="h-4 w-4" /> Order
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
                {Z_ORDER_ROWS.map(({ op, label, hotkey }) => {
                    const Icon = ORDER_ICONS[op];
                    return (
                        <DropdownMenuItem key={op} onClick={() => onApply(op)}>
                            <Icon className="h-4 w-4" /> {label}
                            <DropdownMenuShortcut>{hotkeyLabel(hotkey)}</DropdownMenuShortcut>
                        </DropdownMenuItem>
                    );
                })}
            </DropdownMenuSubContent>
        </DropdownMenuSub>
    );
}

// The clipboard rows in the order of every Edit menu, each drawn only when its callback is supplied. With nothing
// selected, the rows that act on the selection grey out; while the host is locked, all do.
export function ClipboardMenuItems({
    onCut,
    onCopy,
    onPaste,
    onPasteValues,
    onSelectAll,
    onDuplicate,
    onDelete,
    selectionEmpty = false,
    locked = false,
}: {
    onCut?: () => void;
    onCopy?: () => void;
    onPaste?: () => void;
    onPasteValues?: () => void;
    onSelectAll?: () => void;
    onDuplicate?: () => void;
    onDelete?: () => void;
    selectionEmpty?: boolean;
    // The host's clipboard keys stand down, such as while a canvas edits a text box, so every row greys as well.
    locked?: boolean;
}) {
    const actsOnSelection = !selectionEmpty && !locked;
    return (
        <>
            {onCut && (
                <DropdownMenuItem onClick={onCut} disabled={!actsOnSelection}>
                    <Scissors className="h-4 w-4" /> Cut
                    <DropdownMenuShortcut>{hotkeyLabel(CUT_HOTKEY)}</DropdownMenuShortcut>
                </DropdownMenuItem>
            )}
            {onCopy && (
                <DropdownMenuItem onClick={onCopy} disabled={!actsOnSelection}>
                    <Copy className="h-4 w-4" /> Copy
                    <DropdownMenuShortcut>{hotkeyLabel(COPY_HOTKEY)}</DropdownMenuShortcut>
                </DropdownMenuItem>
            )}
            {onPaste && (
                <DropdownMenuItem onClick={onPaste} disabled={locked}>
                    <ClipboardPaste className="h-4 w-4" /> Paste
                    <DropdownMenuShortcut>{hotkeyLabel(PASTE_HOTKEY)}</DropdownMenuShortcut>
                </DropdownMenuItem>
            )}
            {onPasteValues && (
                <DropdownMenuItem onClick={onPasteValues} disabled={locked}>
                    <ClipboardType className="h-4 w-4" /> Paste values only
                    <DropdownMenuShortcut>{hotkeyLabel(PASTE_VALUES_HOTKEY)}</DropdownMenuShortcut>
                </DropdownMenuItem>
            )}
            {(onSelectAll || onDuplicate || onDelete) && <DropdownMenuSeparator />}
            {onSelectAll && (
                <DropdownMenuItem onClick={onSelectAll} disabled={locked}>
                    <TextSelect className="h-4 w-4" /> Select all
                    <DropdownMenuShortcut>{hotkeyLabel(SELECT_ALL_HOTKEY)}</DropdownMenuShortcut>
                </DropdownMenuItem>
            )}
            {onDuplicate && (
                <DropdownMenuItem onClick={onDuplicate} disabled={!actsOnSelection}>
                    <CopyPlus className="h-4 w-4" /> Duplicate
                    <DropdownMenuShortcut>{hotkeyLabel(DUPLICATE_HOTKEY)}</DropdownMenuShortcut>
                </DropdownMenuItem>
            )}
            {onDelete && (
                <DropdownMenuItem variant="destructive" onClick={onDelete} disabled={!actsOnSelection}>
                    <Trash2 className="h-4 w-4" /> Delete
                </DropdownMenuItem>
            )}
        </>
    );
}

export type ImageActions = {
    // Starts crop mode, or ends it. Omitted where there is none, such as on a phone, and the row hides.
    onCrop?: () => void;
    // Only one picture at a time, once it is drawn and, if it is fitted into its box, its own size is known.
    canCrop?: boolean;
    onFlip: (axis: FlipAxis) => void;
    onReset: () => void;
    // False for a whole picture at its own ratio, and while the picture's own size isn't known.
    canReset: boolean;
};

export function ImageMenuItems({ onCrop, canCrop, onFlip, onReset, canReset }: ImageActions) {
    return (
        <>
            {onCrop && (
                <DropdownMenuItem onClick={onCrop} disabled={!canCrop}>
                    <Crop className="h-4 w-4" /> Crop image
                </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => onFlip('horizontal')}>
                <FlipHorizontal className="h-4 w-4" /> Flip horizontally
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onFlip('vertical')}>
                <FlipVertical className="h-4 w-4" /> Flip vertically
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onReset} disabled={!canReset}>
                <RotateCcw className="h-4 w-4" /> Reset image
            </DropdownMenuItem>
        </>
    );
}

// Every embedded image's download row (canvas, docs, sheets). The host resolves the image's media name
// to its path; none yet (a pending upload, a deleted file) hides the row.
export function DownloadOriginalImageMenuItem({ path }: { path?: DrivePath | null }) {
    if (!path) return null;
    return (
        <DropdownMenuItem onClick={() => downloadDriveFile(path)}>
            <Download className="h-4 w-4" /> Download original image
        </DropdownMenuItem>
    );
}

// Download image, the SVG the browser draws (downloadCanvasImage) of a chart in any app or a canvas selection. A host
// with nothing to draw, a single image among them, passes no callback and the row hides.
export function DownloadImageMenuItem({ onDownload }: { onDownload?: () => void }) {
    if (!onDownload) return null;
    return (
        <DropdownMenuItem onClick={onDownload}>
            <ImageDown className="h-4 w-4" /> Download image
        </DropdownMenuItem>
    );
}
