// Tells the grid that a range is being picked while `picking` holds, as a range field or the range picker does: a
// press on the grid then only selects, and the field that picks keeps the focus.

import { useContext, useEffect } from 'react';
import { WorkbookContext } from '../context';

export function usePickingRange(picking: boolean): void {
    const { setContext } = useContext(WorkbookContext);
    useEffect(() => {
        if (!picking) return;
        const set = (pickingRange?: boolean) =>
            setContext((ctx) => {
                ctx.pickingRange = pickingRange;
            });
        set(true);
        return () => set(undefined);
    }, [picking, setContext]);
}
