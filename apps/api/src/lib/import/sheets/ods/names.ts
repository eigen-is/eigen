// The names an ods file defines, as the inliner of a workbook's names takes them: named ranges and expressions, of the
// workbook or of one sheet, and the database ranges, which a formula may name too. Each is OpenFormula text and becomes
// A1 here. A name nothing uses costs nothing more, as most are a print area some program wrote by itself.

import { openFormulaText, quoteSheetName } from '@workspace/formula/text';
import type { XmlElement } from '../../../core/xml';
import { odfAttr, odfChild, odfChildren, odfElements, odfWork } from '../../../odf/odf';
import type { DefinedName } from '../names';

// The first of two alike counts, so a name comes before a database range, as in LibreOffice.
export function definedNames(spreadsheet: XmlElement, tables: readonly XmlElement[]): DefinedName[] {
    const local = tables.flatMap((table) => {
        const sheet = odfAttr(table, 'table:name') ?? '';
        const names = namesIn(table);
        odfWork.charge(names.length * sheet.length);
        return names.flatMap((name) => [{ ...name, sheet }, ...fromElsewhere(name, sheet)]);
    });
    const databases = odfChild(spreadsheet, 'table:database-ranges');
    const ranges = databases ? odfChildren(databases, 'table:database-range') : [];
    return [
        ...local,
        ...namesIn(spreadsheet),
        ...ranges.map((range) => {
            const address = odfAttr(range, 'table:target-range-address') ?? '';
            // It is written as if it moved with the formula, and doesn't.
            return { name: odfAttr(range, 'table:name') ?? '', text: rangeText(address.replace(CELL, '.$$$1$$$2')) };
        }),
    ];
}

const CELL = /\.([A-Z]+)(\d+)(?=:|$)/g;
const BARE_WORD = /^[\p{L}_][\p{L}\p{N}_]*$/u;

// LibreOffice writes another sheet's own name as Sheet.name, which reads as one word, unless the sheet needs quotes.
function fromElsewhere({ name }: DefinedName, sheet: string): DefinedName[] {
    if (!BARE_WORD.test(sheet)) return [];
    return [{ name: `${sheet}.${name}`, text: `${quoteSheetName(sheet)}!${name}` }];
}

function namesIn(scope: XmlElement): DefinedName[] {
    const list = odfChild(scope, 'table:named-expressions');
    return (list ? odfElements(list) : []).map((element) => {
        const formula = odfAttr(element, 'table:expression');
        const address = odfAttr(element, 'table:cell-range-address') ?? '';
        return {
            name: odfAttr(element, 'table:name') ?? '',
            text: formula === undefined ? rangeText(address) : textOf(formula),
        };
    });
}

function rangeText(address: string): string {
    return textOf(`[${address}]`);
}

// Empty for one no A1 text says, such as a range in another file: a name of nothing is left where it stands and counted.
function textOf(formula: string): string {
    return openFormulaText(formula) ?? '';
}
