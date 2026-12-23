// The frozen panes of the open sheet, for the parts laid out by them, such as the overlay, its headers and the
// selection. Each number is a read of its own, so a version that moved no pane, such as an edited cell's, renders none
// of them.

import { useWorkbook } from '../context';
import type { Freeze } from '../state';
import { freezeOf } from '../state';

export function useFreeze(): Freeze | undefined {
    const rows = useWorkbook((c) => freezeOf(c)?.rows?.boundary);
    const rowsPos = useWorkbook((c) => freezeOf(c)?.rows?.pos);
    const columns = useWorkbook((c) => freezeOf(c)?.columns?.boundary);
    const columnsPos = useWorkbook((c) => freezeOf(c)?.columns?.pos);
    if (rows === undefined && columns === undefined) return undefined;
    return {
        rows: rows === undefined || rowsPos === undefined ? undefined : { boundary: rows, pos: rowsPos },
        columns: columns === undefined || columnsPos === undefined ? undefined : { boundary: columns, pos: columnsPos },
    };
}
