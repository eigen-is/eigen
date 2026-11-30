// The chip that says the workbook is still loading or computing, so a value on screen may yet change. It shows only
// once that has lasted a second, as most loads and recalcs end before anyone could read it. Its status region stays
// in the page, so a screen reader announces the text as it appears.

import { EigenLoader } from '@workspace/ui/components/braket';
import { useContext, useEffect, useState } from 'react';
import { WorkbookContext } from '../../context';

const SHOW_AFTER_MS = 1000;

export function ComputingChip() {
    const { computing } = useContext(WorkbookContext).context;
    const [shown, setShown] = useState(false);
    useEffect(() => {
        if (!computing) return;
        const timer = setTimeout(() => setShown(true), SHOW_AFTER_MS);
        return () => {
            clearTimeout(timer);
            setShown(false);
        };
    }, [computing]);
    return (
        <div role="status" className="pointer-events-none absolute right-4 bottom-10">
            {shown && (
                <div className="flex items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-xs text-muted-foreground shadow-sm">
                    <EigenLoader />
                    <span>Calculating…</span>
                </div>
            )}
        </div>
    );
}
