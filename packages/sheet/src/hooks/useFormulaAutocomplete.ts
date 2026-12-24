// The keys and the insert of the function-name list under a formula being typed, for both formula editors, such as
// the cell editor and the formula bar. Both read the workbook's function candidates; a pick goes into the
// one being typed in, with a copy in the other, and closes the list. Arrows and Escape go through useSuggestions.

import { useSuggestions } from '@workspace/ui/hooks/use-suggestions';
import type React from 'react';
import { useCallback, useContext } from 'react';
import { useWorkbook, WorkbookContext } from '../context';
import { insertFormulaFunctionDom } from '../state';

type UseFormulaAutocompleteOptions = {
    targetRef: { readonly current: HTMLElement | null };
    // The other editor, which shows the same edit.
    copyToRef: { readonly current: HTMLElement | null };
    enabled: boolean;
};

type UseFormulaAutocompleteResult = {
    selectedIndex: number;
    onItemsChange: (names: readonly string[]) => void;
    insertFormula: (formulaName: string) => void;
    // True when the list took the key, so the editor ignores it.
    handleKeyDown: (e: React.KeyboardEvent) => boolean;
};

export function useFormulaAutocomplete({
    targetRef,
    copyToRef,
    enabled,
}: UseFormulaAutocompleteOptions): UseFormulaAutocompleteResult {
    const { setContext } = useContext(WorkbookContext);
    const candidates = useWorkbook((c) => c.functionCandidates);
    const visible = enabled && candidates.length > 0;

    const insertFormula = useCallback(
        (formulaName: string) => {
            const target = targetRef.current;
            if (!target || !insertFormulaFunctionDom(target, formulaName)) return;
            if (copyToRef.current) copyToRef.current.innerHTML = target.innerHTML;
            setContext((draftCtx) => {
                draftCtx.functionCandidates = [];
                draftCtx.functionHint = formulaName;
            });
        },
        [targetRef, copyToRef, setContext],
    );

    const closeSuggest = useCallback(() => {
        setContext((draftCtx) => {
            draftCtx.functionCandidates = [];
        });
    }, [setContext]);

    const {
        selectedIndex,
        onItemsChange,
        handleKeyDown: suggestKeyDown,
    } = useSuggestions({
        visible,
        onSelect: insertFormula,
        onEscape: closeSuggest,
    });

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent): boolean => {
            // The key stops here, or the workbook's own handler would commit the cell too.
            if ((e.key === 'Enter' || e.key === 'Tab') && visible) {
                const candidate = candidates[selectedIndex];
                if (candidate) {
                    insertFormula(candidate.n);
                    e.preventDefault();
                    e.stopPropagation();
                    return true;
                }
            }
            return suggestKeyDown(e);
        },
        [visible, candidates, selectedIndex, suggestKeyDown, insertFormula],
    );

    return { selectedIndex, onItemsChange, insertFormula, handleKeyDown };
}
