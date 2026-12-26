// The count, sum, average, max and min of the selected cells at the right end of the sheet tab strip. It reads the
// selection and the book itself, so a moved selection renders only this and not the tabs beside it.

import { Fragment } from 'react';
import { useWorkbook } from '../../context';
import { calcSelectionInfo } from '../../state';

export function SelectionStats() {
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const selections = useWorkbook((c) => c.selections);
    const { count, numberCount, sum, average, max, min } = calcSelectionInfo({ book, currentSheetId, selections });
    if (count === 0) return null;

    const stats = [`Count: ${count}`];
    if (numberCount > 0) stats.push(`Sum: ${sum}`, `Average: ${average}`, `Max: ${max}`, `Min: ${min}`);

    return (
        <div className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap pl-2">
            {stats.map((s, i) => (
                <Fragment key={s}>
                    {i > 0 && (
                        <span aria-hidden="true" className="text-muted-foreground/40">
                            ·
                        </span>
                    )}
                    <span>{s}</span>
                </Fragment>
            ))}
        </div>
    );
}
