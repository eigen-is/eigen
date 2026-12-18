// Outlines a rule's ranges on the grid while its row in the rule list is pointed at or its editor is open. It takes the
// ranges as text, such as a range field holds them, and text that names no cells, or none, outlines nothing.

import { useContext, useEffect } from 'react';
import { WorkbookContext } from '../context';
import type { Context } from '../state';
import { onSheet, ruleRanges } from '../state';

export function useRuleOutline(sheetId: string, text: string | undefined): void {
    const { setContext } = useContext(WorkbookContext);
    useEffect(() => {
        if (text === undefined) return;
        let outline: Context['ruleOutline'];
        setContext((ctx) => {
            const ranges = ruleRanges(onSheet(ctx, sheetId), text);
            outline = ranges && { sheetId, ranges };
            ctx.ruleOutline = outline;
        });
        return () =>
            setContext((ctx) => {
                // Another row may have put its own in place already.
                if (ctx.ruleOutline === outline) ctx.ruleOutline = undefined;
            });
    }, [sheetId, text, setContext]);
}
