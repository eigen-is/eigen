// Outlines a rule's ranges on the grid while its row in the rule list is pointed at or its editor is open. It takes the
// ranges as text, such as a range field holds them, and text that names no cells, or none, outlines nothing.

import { useContext, useEffect } from 'react';
import { WorkbookContext } from '../context';
import { ruleRanges } from '../state';

export function useRuleOutline(sheetId: string, text: string | undefined): void {
    const { setContext } = useContext(WorkbookContext);
    useEffect(() => {
        const ranges = text === undefined ? undefined : ruleRanges(text);
        if (!ranges) return;
        const outline = { sheetId, ranges };
        setContext((ctx) => {
            ctx.ruleOutline = outline;
        });
        return () =>
            setContext((ctx) => {
                // Another row may have put its own in place already.
                if (ctx.ruleOutline === outline) ctx.ruleOutline = undefined;
            });
    }, [sheetId, text, setContext]);
}
