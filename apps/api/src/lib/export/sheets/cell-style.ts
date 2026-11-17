// What both writers of a workbook read, the HTML renderer and the xlsx writer: the alignment codes and the test for a
// real rotation. They live apart from the HTML renderer so the xlsx writer, which loads alone, never pulls in the
// sanitizer behind it.

import type { Cell } from '@workspace/lib/sheets';

export const HORIZONTAL_ALIGN: Record<number, 'left' | 'center' | 'right'> = {
    0: 'center',
    1: 'left',
    2: 'right',
};

export const VERTICAL_ALIGN: Record<number, 'top' | 'middle' | 'bottom'> = {
    0: 'middle',
    1: 'top',
    2: 'bottom',
};

// `rt` is schemaless and also carries the non-numeric 'vertical' writing mode, so a real
// rotation is only a number inside Excel's ±90 range.
export function isNumericRotation(v: Cell | null): v is Cell & { rt: number } {
    return !!v && typeof v.rt === 'number' && v.rt !== 0 && v.rt >= -90 && v.rt <= 90;
}
