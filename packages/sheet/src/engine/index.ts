// The sheet engine's entry for the API and the apps, such as the A1 notation, the read handle a book gives through
// bookOf, charts, conditional formats and number formats. Code inside the package imports its modules directly.

export { isError } from '@workspace/formula';
export {
    findSheetByName,
    parseA1Range,
    quoteSheetName,
    rangeToA1,
    rowIndexToLabel,
    sheetFinder,
    sheetNameKey,
    toA1,
    unquoteSheetName,
} from './a1-notation';
export type { Book, Sheet } from './book/handle';
export { bookOf } from './book/old-sheets';
export { createArrayResolver } from './cell-resolver';
export { mapChartRefs, readSheetChart, renderSheetChartSvg, resolveRangeChartData } from './chart-data';
export type {
    CellFormatStyle,
    ComputeMap,
    ConditionalFormatFormulaEvaluator,
    DataBar,
} from './conditional-format';
export {
    createCfFormulaEvaluator,
    evaluateConditionalFormat,
    rangeWithout,
} from './conditional-format';
export { createDefaultSheets, DEFAULT_SHEET_COLUMN_COUNT, DEFAULT_SHEET_ROW_COUNT, decodeOrDefault } from './defaults';
export {
    booleanDisplay,
    cellDisplay,
    cellWrapsText,
    horizontalAlign,
    is_date,
    isValidNumberFormat,
    richText,
    wrapsText,
} from './format';
export { FormulaEngine } from './formula-engine';
export { functionCopy, inlineNames } from './formula-shift';
export { iscelldata } from './formula-utils';
export { recalcSheets } from './recalc';
export { replaySheetsOps, replaySheetsSteps, SkippedRecompute, withMaterializedData } from './replay-ops';
export { normalizeSheetConfig } from './sheet-config';
export { copySheetName, legalSheetNames, renameSheetTexts } from './sheet-name';
export type {
    CellResolver,
    EvaluationResult,
} from './types';
export { valueIsError } from './validation';
