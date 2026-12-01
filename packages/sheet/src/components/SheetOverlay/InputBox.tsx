// The in-cell editor: a contenteditable over the cell being edited. openCellEditor fills it, the grid's
// keyboard handlers commit it, and it empties itself as it closes. While it is open on text, ⌘B, ⌘I and ⌘U
// format its selected characters, a format on a bare caret styles the text typed there next, text typed over a
// selection takes the style of its first character, and a paste inserts plain text. It holds the grid's focus but
// takes no text on a read-only grid, and it waits off-screen while the range picker is open, so a press there picks.

import { matchesKeyboardEvent } from '@tanstack/react-hotkeys';
import type React from 'react';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { WorkbookContext } from '../../context';
import { useDialog } from '../../hooks/useDialog';
import { useFormulaAutocomplete } from '../../hooks/useFormulaAutocomplete';
import {
    cancelNormalSelected,
    caretTakesRange,
    editedCellLook,
    forgetEditorSelection,
    getStyleByCell,
    handleFormulaInput,
    imeOwnsKey,
    isSelectionOnHiddenRowCol,
    loadCellFont,
    moveHighlightCell,
    rememberEditorSelection,
    SHEET_HOTKEYS,
    typeStyledText,
    typesIntoEditor,
} from '../../state';
import { toggleLook } from '../../state/writers/looks';
import { ContentEditable } from './ContentEditable';
import { FormulaHint } from './FormulaHint';
import { FormulaSearch } from './FormulaSearch';
import { cycleReferenceInEditor } from './reference-cycle';

const FORMAT_SHORTCUTS = [
    [SHEET_HOTKEYS.bold, 'bl'],
    [SHEET_HOTKEYS.italic, 'it'],
    [SHEET_HOTKEYS.underline, 'un'],
] as const;

export const InputBox: React.FC = () => {
    const { context, setContext, refs } = useContext(WorkbookContext);
    const { pickerOpen } = useDialog();
    const inputRef = useRef<HTMLDivElement>(null);
    const lastKeyDownEventRef = useRef<KeyboardEvent>(null);
    // The editor opens on the last selected range, so its box and style follow that one.
    const selection = context.selections?.at(-1);
    const focusRow = selection?.row_focus;
    const focusColumn = selection?.column_focus;
    const preText = useRef('');
    const editing = context.editingCellPosition.length > 0;

    // biome-ignore lint/correctness/useExhaustiveDependencies: cell-style memo keyed on the book and the open cell; reads helpers off `context` directly
    const inputBoxStyle = useMemo(() => {
        if (focusRow != null && focusColumn != null && editing) {
            return getStyleByCell(context, focusRow, focusColumn);
        }
        return {};
    }, [context.book, context.currentSheetId, context.editingCellPosition, selection]);

    // Here and not in cancelNormalSelected, because a peer's batch that fails rolls its close back, and the typed text
    // must survive that. A layout effect, so it can't run after the write of the next opener.
    useLayoutEffect(() => {
        const input = inputRef.current;
        if (context.editingCellPosition.length === 0 && input) {
            input.innerHTML = '';
            forgetEditorSelection(input);
        }
    }, [context.editingCellPosition]);

    // The selection is kept for a toolbar control that takes the focus, such as the size box.
    useEffect(() => {
        const input = inputRef.current;
        if (!input) return;
        const remember = () => rememberEditorSelection(input);
        input.ownerDocument.addEventListener('selectionchange', remember);
        return () => input.ownerDocument.removeEventListener('selectionchange', remember);
    }, []);

    // Text typed where a format left a pending style, or over a styled selection, is inserted in its style,
    // so the browser's own insert is replaced by one that goes through the same input event.
    const editingLook = editedCellLook(context);
    useEffect(() => {
        const input = inputRef.current;
        if (!input) return;
        const typeStyled = (e: InputEvent) => {
            if (e.inputType !== 'insertText' || !e.data || !typeStyledText(input, editingLook, e.data)) return;
            e.preventDefault();
            input.dispatchEvent(new Event('input', { bubbles: true }));
        };
        input.addEventListener('beforeinput', typeStyled);
        return () => input.removeEventListener('beforeinput', typeStyled);
    }, [editingLook]);

    const [inputFocused, setInputFocused] = useState(false);
    const formulaAutocomplete = useFormulaAutocomplete({ targetRef: inputRef, enabled: inputFocused });

    const onKeyDown = useCallback(
        (e: React.KeyboardEvent<HTMLDivElement>) => {
            const input = inputRef.current;
            if (!input) return;
            lastKeyDownEventRef.current = new KeyboardEvent(e.type, e.nativeEvent);
            preText.current = input.innerText;
            if (imeOwnsKey(e.nativeEvent, editing)) return;

            // Alt or Meta with Enter inserts a newline, whether or not the suggestions show. The trailing space forces
            // the line break, and the delete after it takes the space out again.
            if (e.key === 'Enter' && (e.altKey || e.metaKey) && editing) {
                document.execCommand('insertHTML', false, '\n ');
                document.execCommand('delete', false);
                e.stopPropagation();
                return;
            }

            const formatShortcut = FORMAT_SHORTCUTS.find(([hotkey]) => matchesKeyboardEvent(e.nativeEvent, hotkey));
            if (formatShortcut && editing) {
                const [, key] = formatShortcut;
                e.preventDefault();
                setContext((draftCtx, apply) => toggleLook(draftCtx, apply, key));
                return;
            }

            if (formulaAutocomplete.handleKeyDown(e)) return;

            if (e.key === 'Escape' && editing) {
                setContext((draftCtx) => {
                    cancelNormalSelected(draftCtx);
                    moveHighlightCell(draftCtx, 'down', 0, 'rangeOfSelect');
                });
                e.preventDefault();
            } else if (e.key === 'F4' && editing) {
                // The browser's default stays suppressed even when the caret isn't on a reference.
                e.preventDefault();
                cycleReferenceInEditor(input, refs.fxInput.current, setContext);
            } else if (editing && (e.key === 'Tab' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                e.preventDefault();
            }
        },
        [editing, formulaAutocomplete.handleKeyDown, refs.fxInput, setContext],
    );

    const onChange = useCallback(
        (isBlur: boolean) => {
            if (inputRef.current) loadCellFont(editingLook, inputRef.current.innerText);
            const e = lastKeyDownEventRef.current;
            if (!e?.keyCode || !typesIntoEditor(e)) return;

            setContext((draftCtx) => {
                if (
                    (draftCtx.picker.rangestart ||
                        draftCtx.picker.rangedrag_column_start ||
                        draftCtx.picker.rangedrag_row_start ||
                        caretTakesRange(draftCtx)) &&
                    isBlur
                )
                    return;
                const input = refs.cellInput.current;
                if (!input) return;
                handleFormulaInput(draftCtx, refs.fxInput.current, input, e.keyCode, preText.current);
            });
        },
        [editingLook, refs.cellInput, refs.fxInput, setContext],
    );

    // A paste into the open editor is its plain text, as in Google Sheets: it types as typed text would,
    // and the browser's undo keeps it. The grid pastes a closed cell.
    const onPaste = useCallback(
        (e: React.ClipboardEvent<HTMLDivElement>) => {
            e.preventDefault();
            const input = inputRef.current;
            if (!editing || !input) return;
            const text = e.clipboardData.getData('text/plain');
            if (typeStyledText(input, editingLook, text)) input.dispatchEvent(new Event('input', { bubbles: true }));
            else document.execCommand('insertText', false, text);
        },
        [editing, editingLook],
    );

    return (
        <div
            className="sheet-input-box"
            style={
                selection && !pickerOpen
                    ? {
                          left: selection.left,
                          top: selection.top,
                          zIndex: editing ? 19 : -1,
                          // A closed editor stays focusable at its cell, as focus off-screen scrolls the grid.
                          // It takes no clicks, or its stopPropagation would swallow them. Open needs an explicit auto.
                          opacity: editing ? 1 : 0,
                          pointerEvents: editing ? 'auto' : 'none',
                          display: 'block',
                      }
                    : { left: -10000, top: -10000, display: 'block' }
            }
            onMouseDown={(e) => e.stopPropagation()}
            onMouseUp={(e) => e.stopPropagation()}
        >
            <div
                className="sheet-input-box-inner"
                style={
                    selection
                        ? {
                              minWidth: selection.width || 0,
                              minHeight: selection.height || 0,
                              ...inputBoxStyle,
                          }
                        : {}
                }
            >
                <ContentEditable
                    innerRef={(e) => {
                        inputRef.current = e;
                        refs.cellInput.current = e;
                    }}
                    className="sheet-cell-input"
                    id="sheet-rich-text-editor"
                    onChange={onChange}
                    onKeyDown={onKeyDown}
                    onPaste={onPaste}
                    onFocus={() => setInputFocused(true)}
                    onBlur={() => setInputFocused(false)}
                    allowEdit={context.allowEdit && !isSelectionOnHiddenRowCol(context)}
                />
            </div>
            <FormulaSearch
                anchorRef={inputRef}
                open={inputFocused}
                selectedIndex={formulaAutocomplete.selectedIndex}
                onSelect={formulaAutocomplete.insertFormula}
                onItemsChange={formulaAutocomplete.onItemsChange}
            />
            <FormulaHint anchorRef={inputRef} open={inputFocused} />
        </div>
    );
};
