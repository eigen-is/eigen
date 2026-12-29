// The styles conditional formats give a sheet's cells, by `row_column`, as a test names the cells it expects.

import type { CellFormatStyle, ComputeMap } from '../engine/conditional-format';
import { evaluateConditionalFormat } from '../engine/conditional-format';
import { conditionalStyles } from '../state/modules/condition-format';

export function byCell(styles: ComputeMap): Record<string, CellFormatStyle> {
    return Object.fromEntries(
        styles.flatMap((row, r) => (row ?? []).flatMap((style, c) => (style ? [[`${r}_${c}`, style]] : []))),
    );
}

export const stylesOf = (...args: Parameters<typeof evaluateConditionalFormat>) =>
    byCell(evaluateConditionalFormat(...args));

// The same through the modules, which take the rules from the sheets' context.
export const stylesIn = (...args: Parameters<typeof conditionalStyles>) => byCell(conditionalStyles(...args));
