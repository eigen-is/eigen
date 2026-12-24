// The list of function names under a formula being typed, such as SUM and SUMIF for "=SU", in the cell editor and the
// formula bar. It shows the workbook's function candidates, the highlighted one with its description, and reports the
// names it shows, so useFormulaAutocomplete can commit one from the keyboard.

import { useScrollToIndex } from '@workspace/ui/hooks/use-scroll-to-index';
import { cn } from '@workspace/ui/lib/utils';
import { useEffect, useMemo, useRef } from 'react';
import { useWorkbook } from '../../../context';
import { FormulaPopup } from '../FormulaPopup';

type FormulaSearchProps = {
    anchorRef: { readonly current: HTMLElement | null };
    open: boolean;
    selectedIndex: number;
    onSelect: (formulaName: string) => void;
    onItemsChange: (names: readonly string[]) => void;
};

export function FormulaSearch({ anchorRef, open, selectedIndex, onSelect, onItemsChange }: FormulaSearchProps) {
    const listRef = useRef<HTMLUListElement>(null);
    useScrollToIndex(listRef, selectedIndex);

    const items = useWorkbook((c) => c.functionCandidates);
    const names = useMemo(() => items.map((fn) => fn.n), [items]);

    useEffect(() => {
        onItemsChange(names);
    }, [names, onItemsChange]);

    return (
        <FormulaPopup anchorRef={anchorRef} open={open && items.length > 0}>
            <ul ref={listRef} tabIndex={-1}>
                {items.map((fn, index) => {
                    const isActive = index === selectedIndex;
                    return (
                        <li
                            key={fn.n}
                            className={cn('px-2.5 py-1.5 eigen-list-item', isActive && 'eigen-list-item-active')}
                            onMouseDown={() => onSelect(fn.n)}
                        >
                            <div className="text-sm">{fn.n}</div>
                            {isActive && fn.d && <div className="text-xs text-muted-foreground">{fn.d}</div>}
                        </li>
                    );
                })}
            </ul>
        </FormulaPopup>
    );
}
