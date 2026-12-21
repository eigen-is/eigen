// The formula bar above the grid: the name box and the fx box. The fx box shows the focus cell's formula as
// colored references, its rich text or its value, and editing in it edits that cell: Enter ends the edit, Escape
// cancels, F4 cycles the reference at the caret, and a typed key reruns handleFormulaInput so the cell
// editor and the reference highlights follow.

import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useFormulaAutocomplete } from '../../hooks/useFormulaAutocomplete';
import {
    cancelNormalSelected,
    cellTextHtml,
    editedCellLook,
    handleFormulaInput,
    handleGlobalEnter,
    imeOwnsKey,
    isSelectionOnHiddenRowCol,
    loadCellFont,
    moveHighlightCell,
    openCellEditor,
    typesIntoEditor,
    updateFunctionHint,
} from '../../state';
import { ContentEditable } from '../SheetOverlay/ContentEditable';
import { FormulaHint } from '../SheetOverlay/FormulaHint';
import { FormulaSearch } from '../SheetOverlay/FormulaSearch';
import { cycleReferenceInEditor } from '../SheetOverlay/reference-cycle';
import { NameBox } from './NameBox';

export function FxEditor() {
    const { getContext, setContext, refs } = useContext(WorkbookContext);
    const { fxInput: fxInputRef, cellInput: cellInputRef } = refs;
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const selections = useWorkbook((c) => c.selections);
    const editingCellPosition = useWorkbook((c) => c.editingCellPosition);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const [focused, setFocused] = useState(false);
    const lastKeyDownEventRef = useRef<KeyboardEvent>(null);
    const recentText = useRef('');

    useEffect(() => {
        // An open edit owns the box: the text in it is the user's, and a collaborative update
        // landing mid-keystroke must not overwrite it with the cell's stored content.
        if (editingCellPosition.length > 0) return;
        const fxInput = fxInputRef.current;
        const sheet = book.sheet(currentSheetId);
        if (!fxInput || !sheet) return;
        const selection = selections?.at(-1);
        const r = selection?.row_focus;
        const c = selection?.column_focus;
        if (selection && (r == null || c == null)) return;
        // Markup cellTextHtml built or escaped: render, do not escape again.
        fxInput.innerHTML = r == null || c == null ? '' : cellTextHtml(sheet, r, c);
    }, [book, currentSheetId, selections, editingCellPosition, fxInputRef]);

    const onFocus = useCallback(() => {
        const { allowEdit, selections, cellSelectMoving } = getContext();
        if (!allowEdit) return;
        if ((selections?.length ?? 0) > 0 && !cellSelectMoving) {
            setFocused(true);
            setContext((draftCtx) => {
                const last = draftCtx.selections?.at(-1);
                if (last?.row_focus == null || last.column_focus == null) return;
                openCellEditor(draftCtx, last.row_focus, last.column_focus);
            });
        }
    }, [getContext, setContext]);

    const formulaAutocomplete = useFormulaAutocomplete({ targetRef: fxInputRef, enabled: focused });
    const { handleKeyDown: autocompleteKeyDown } = formulaAutocomplete;

    const onKeyDown = useCallback(
        (e: React.KeyboardEvent<HTMLDivElement>) => {
            const ctx = getContext();
            // An edit open as the grid stops editing, as while the document loads again, still closes on Escape.
            if (!ctx.allowEdit && e.key !== 'Escape') return;
            const editing = ctx.editingCellPosition.length > 0;
            lastKeyDownEventRef.current = new KeyboardEvent(e.type, e.nativeEvent);
            const { key } = e;
            // The key arrives on the fx box itself, so its ref is unset only once the box unmounts.
            const fxInput = fxInputRef.current;
            if (!fxInput) return;
            recentText.current = fxInput.innerText;
            if (imeOwnsKey(e.nativeEvent, editing)) return;
            if (key === 'ArrowLeft' || key === 'ArrowRight') {
                e.stopPropagation();
            }

            if (autocompleteKeyDown(e)) return;

            if (key === 'F4' && editing) {
                // The browser's default stays suppressed even when the caret isn't on a reference.
                e.preventDefault();
                cycleReferenceInEditor(fxInput, cellInputRef.current, setContext);
                return;
            }

            setContext((draftCtx, apply) => {
                if (draftCtx.editingCellPosition.length > 0) {
                    switch (key) {
                        case 'Enter': {
                            handleGlobalEnter(draftCtx, apply, e.nativeEvent);
                            e.stopPropagation();
                            break;
                        }
                        case 'Escape': {
                            cancelNormalSelected(draftCtx);
                            moveHighlightCell(draftCtx, 'down', 0);
                            e.preventDefault();
                            e.stopPropagation();
                            break;
                        }
                        case 'ArrowLeft':
                        case 'ArrowRight': {
                            updateFunctionHint(draftCtx, fxInput);
                            break;
                        }
                    }
                }
            });
        },
        [getContext, autocompleteKeyDown, cellInputRef, fxInputRef, setContext],
    );

    const onChange = useCallback(() => {
        if (fxInputRef.current) loadCellFont(editedCellLook(getContext()), fxInputRef.current.innerText);
        const e = lastKeyDownEventRef.current;
        if (!e?.keyCode || !typesIntoEditor(e)) return;

        setContext((draftCtx) => {
            const fxInput = fxInputRef.current;
            if (!fxInput) return;
            handleFormulaInput(draftCtx, cellInputRef.current, fxInput, e.keyCode, recentText.current);
        });
    }, [getContext, cellInputRef, fxInputRef, setContext]);

    const editable = allowEdit && !isSelectionOnHiddenRowCol({ book, currentSheetId, selections });

    return (
        // eigen-paper: the formula bar reads like the grid, light in dark mode too.
        <aside className="eigen-paper">
            <div className="flex flex-row h-7 border-b border-border bg-muted">
                <NameBox />
                <div className="overflow-visible p-0 flex-1 flex items-center relative">
                    <ContentEditable
                        innerRef={(e) => {
                            fxInputRef.current = e;
                        }}
                        className="flex-1 max-h-full overflow-y-auto pl-0.5 text-xs m-0 outline-none cursor-text whitespace-pre-wrap break-words box-border text-foreground text-left"
                        role="textbox"
                        id="sheet-functionbox-cell"
                        aria-label="Current cell input"
                        onFocus={onFocus}
                        onKeyDown={onKeyDown}
                        onChange={onChange}
                        onBlur={() => setFocused(false)}
                        allowEdit={editable}
                    />
                    <FormulaSearch
                        anchorRef={fxInputRef}
                        open={focused}
                        selectedIndex={formulaAutocomplete.selectedIndex}
                        onSelect={formulaAutocomplete.insertFormula}
                        onItemsChange={formulaAutocomplete.onItemsChange}
                    />
                    <FormulaHint anchorRef={fxInputRef} open={focused} />
                </div>
            </div>
        </aside>
    );
}
