// The keys and the insert of the function-name list under a formula being typed, for both formula editors, such as
// the cell editor and the formula bar. Both read the workbook's function candidates; only the element the name goes
// into differs. Arrows and Escape go through useSuggestions, and a pick inserts the name and closes the list.

import { useSuggestions } from '@workspace/ui/hooks/use-suggestions';
import type React from 'react';
import { useCallback, useContext } from 'react';
import { WorkbookContext } from '../context';
import { insertFormulaFunctionDom } from '../state';

type UseFormulaAutocompleteOptions = {
    targetRef: { readonly current: HTMLElement | null };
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
    enabled,
}: UseFormulaAutocompleteOptions): UseFormulaAutocompleteResult {
    const { context, setContext } = useContext(WorkbookContext);
    const candidates = context.functionCandidates;
    const visible = enabled && candidates.length > 0;

    const insertFormula = useCallback(
        (formulaName: string) => {
            const target = targetRef.current;
            if (!target || !insertFormulaFunctionDom(target, formulaName)) return;
            setContext((draftCtx) => {
                draftCtx.functionCandidates = [];
                draftCtx.functionHint = formulaName;
            });
        },
        [targetRef, setContext],
    );

    const closeSuggest = useCallback(() => {
        setContext((draftCtx) => {
            draftCtx.functionCandidates = [];
        });
    }, [setContext]);

    const suggest = useSuggestions({
        visible,
        onSelect: insertFormula,
        onEscape: closeSuggest,
    });

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent): boolean => {
            // Enter/Tab commits the highlighted candidate. Read items synchronously from context
            // to avoid the effect-driven count race in useSuggestions.
            if ((e.key === 'Enter' || e.key === 'Tab') && visible) {
                const candidate = candidates[suggest.selectedIndex];
                if (candidate) {
                    insertFormula(candidate.n);
                    e.preventDefault();
                    e.stopPropagation();
                    return true;
                }
            }
            return suggest.handleKeyDown(e);
        },
        [visible, candidates, suggest.selectedIndex, suggest.handleKeyDown, insertFormula],
    );

    return {
        selectedIndex: suggest.selectedIndex,
        onItemsChange: suggest.onItemsChange,
        insertFormula,
        handleKeyDown,
    };
}
