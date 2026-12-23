// The canvas's keys, such as the tools, nudges, Delete, ⌘A and ⌘D, Enter and undo. The canvas mounts it and turns it
// off while a text editor, a dialog or a menu owns the keys. Escape stays in the canvas, because it cancels the live
// gesture. The bindings sit on the document, so they work while focus is off the canvas, and skip text inputs.

import { useHotkeys } from '@tanstack/react-hotkeys';
import { useYjsUndoHotkeys } from '@workspace/lib/collab';
import { DUPLICATE_HOTKEY, SELECT_ALL_HOTKEY } from '@workspace/lib/constants/hotkeys';
import type { VectorElement, VectorElementPatch, ZOp } from '@workspace/lib/vector';
import { NUDGE_STEP, NUDGE_STEP_LARGE } from '@workspace/lib/vector';
import { holdCapture } from '@workspace/ui/components/properties-panel';
import type { RefObject } from 'react';
import { useEffect, useMemo } from 'react';
import type * as Y from 'yjs';
import { useZOrderHotkeys } from '../../properties-panel/z-order';
import { applyZOrder, deleteSelection, duplicateSelection, selectAllElements } from './selection-ops';
import type { VectorTool } from './use-tool';
import { VECTOR_TOOLS } from './use-tool';

type CanvasKeyboardParams = {
    enabled: boolean;
    // An open menu owns the arrows, Delete, letters and Escape. The Edit menu lists ⌘Z and ⇧⌘Z, so undo stays on.
    menuOpen: boolean;
    elements: readonly VectorElement[];
    selectedIds: string[];
    setTool: (t: VectorTool) => void;
    toolLocked: boolean;
    setToolLocked: (locked: boolean) => void;
    setSelection: (ids: string[]) => void;
    undoManager: Y.UndoManager | null;
    deleteElements: (ids: string[]) => void;
    updateElements: (patches: { id: string; fields: VectorElementPatch }[]) => void;
    reorderElements: (ids: string[], selectedIds: string[], op: ZOp) => void;
    duplicateElements: (ids: string[], dx: number, dy: number) => string[];
    onInsertImage?: () => void;
    // The canvas element: Enter edits only when focus is on it or on the page itself.
    containerRef: RefObject<HTMLElement | null>;
    // What a double-click on the sole selected element does, and whether it did anything.
    onEdit: (el: VectorElement) => boolean;
    // In crop mode an arrow key moves the picture under its frame: the fields that writes. Absent outside it.
    nudgeCrop?: (dx: number, dy: number) => VectorElementPatch;
};

// Excalidraw's keys for its image tool and its tool lock; the toolbar shows them beside their rows.
export const INSERT_IMAGE_KEY = '9';
export const TOOL_LOCK_KEY = 'Q';

export function useCanvasKeyboard(params: CanvasKeyboardParams) {
    const { elements, selectedIds, setTool, setSelection, undoManager } = params;
    const enabled = params.enabled && !params.menuOpen;
    const enabledOnSelection = enabled && selectedIds.length > 0;

    useYjsUndoHotkeys(undoManager, params.enabled);

    // The listeners sit in the capture phase, ahead of the hotkey handlers, so the op that ends a run is sealed off
    // from it by the time it writes.
    const burst = useMemo(() => createNudgeBurst(undoManager), [undoManager]);
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (endsNudgeBurst(e.key)) burst.end();
        };
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('pointerdown', burst.end, true);
        window.addEventListener('blur', burst.end);
        return () => {
            document.removeEventListener('keydown', onKeyDown, true);
            document.removeEventListener('pointerdown', burst.end, true);
            window.removeEventListener('blur', burst.end);
            burst.end();
        };
    }, [burst]);

    const deleteSelected = () => deleteSelection(selectedIds, params.deleteElements, setSelection, undoManager);

    const edit = (e: KeyboardEvent) => {
        if (e.target !== document.body && e.target !== params.containerRef.current) return;
        const el = selectedIds.length === 1 && elements.find((candidate) => candidate.id === selectedIds[0]);
        if (el && params.onEdit(el)) e.preventDefault();
    };

    const nudge = (dx: number, dy: number) => {
        const byId = new Map(elements.map((el) => [el.id, el]));
        const patches = selectedIds.flatMap((id) => {
            const el = byId.get(id);
            return el ? [{ id, fields: params.nudgeCrop?.(dx, dy) ?? { x: el.x + dx, y: el.y + dy } }] : [];
        });
        if (!patches.length) return;
        burst.begin();
        params.updateElements(patches);
    };

    useHotkeys(
        [
            ...VECTOR_TOOLS.flatMap(({ tool, shortcut, digit }) => {
                if (!shortcut || !digit) return [];
                const callback = () => setTool(tool);
                return [
                    { hotkey: shortcut, callback },
                    { hotkey: digit, callback },
                ];
            }),
            { hotkey: TOOL_LOCK_KEY, callback: () => params.setToolLocked(!params.toolLocked) },
            {
                hotkey: INSERT_IMAGE_KEY,
                callback: () => params.onInsertImage?.(),
                options: { enabled: enabled && !!params.onInsertImage },
            },
            { hotkey: 'Delete', callback: deleteSelected, options: { enabled: enabledOnSelection } },
            { hotkey: 'Backspace', callback: deleteSelected, options: { enabled: enabledOnSelection } },
            // A Mod key skips no input by default, so these two opt in: ⌘A in a field selects the field's text.
            {
                hotkey: SELECT_ALL_HOTKEY,
                callback: () => selectAllElements(elements, setSelection),
                options: { enabled: enabled && elements.length > 0, ignoreInputs: true },
            },
            {
                hotkey: DUPLICATE_HOTKEY,
                callback: () => duplicateSelection(selectedIds, params.duplicateElements, setSelection, undoManager),
                options: { enabled: enabledOnSelection, ignoreInputs: true },
            },
            // The library would take every Enter it matches. Enter that opens nothing, such as with two elements
            // selected, keeps its default, so `edit` takes the key itself.
            {
                hotkey: 'Enter',
                callback: edit,
                options: { enabled: enabledOnSelection, preventDefault: false, stopPropagation: false },
            },
            ...NUDGES.map(([hotkey, dx, dy]) => ({
                hotkey,
                callback: () => nudge(dx, dy),
                options: { enabled: enabledOnSelection },
            })),
        ],
        { enabled },
    );

    useZOrderHotkeys(enabledOnSelection, (op) =>
        applyZOrder(op, elements, selectedIds, params.reorderElements, undoManager),
    );
}

const NUDGES = [
    ['ArrowLeft', -NUDGE_STEP, 0],
    ['ArrowRight', NUDGE_STEP, 0],
    ['ArrowUp', 0, -NUDGE_STEP],
    ['ArrowDown', 0, NUDGE_STEP],
    ['Shift+ArrowLeft', -NUDGE_STEP_LARGE, 0],
    ['Shift+ArrowRight', NUDGE_STEP_LARGE, 0],
    ['Shift+ArrowUp', 0, -NUDGE_STEP_LARGE],
    ['Shift+ArrowDown', 0, NUDGE_STEP_LARGE],
] as const;

const BURST_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Shift', 'Meta', 'Control', 'Alt']);

export const endsNudgeBurst = (key: string): boolean => !BURST_KEYS.has(key);

// A run of nudges is one undo step. Two taps often land further apart than the undo manager's 500 ms window, so the
// run holds the window open as a gesture does.
export function createNudgeBurst(undoManager: Y.UndoManager | null): { begin: () => void; end: () => void } {
    let release: (() => void) | null = null;
    return {
        begin: () => {
            release ??= holdCapture(undoManager);
        },
        end: () => {
            release?.();
            release = null;
        },
    };
}
