// What an ods file holds that the reader doesn't read as yet, counted so the import says what is gone, under the codes
// the xlsx reader counts by. A sheet keeps its drawings beside its rows or inside a cell.

import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import { odfChild, odfChildren, odfElements, odfName } from '../../../odf/odf';

// The sheets' rules.
export function countSheetParts(spreadsheet: XmlElement, tables: readonly XmlElement[], lost: Lost): void {
    const validations = odfChild(spreadsheet, 'table:content-validations');
    if (validations) for (const _ of odfChildren(validations, 'table:content-validation')) lost('validations-dropped');
    for (const table of tables) {
        const rules = odfChild(table, 'calcext:conditional-formats');
        // A plain condition is in the styles of its cells too, where every program writes it: odsLooks counts it.
        for (const rule of rules ? odfElements(rules).flatMap(odfElements) : [])
            if (odfName(rule) !== 'calcext:condition') lost('conditional-formats-dropped');
    }
}

// The drawings and links inside an element, at any depth. A frame that holds an object, which may be a chart, or a
// picture is handed on and not counted, but for a picture in a group, which the xlsx reader doesn't read either.
export function countCellParts(element: XmlElement, lost: Lost, onObject: (frame: XmlElement) => void): void {
    for (const child of odfElements(element)) {
        const name = odfName(child);
        if (name === 'text:a') lost('links-dropped');
        // An object carries a picture of itself for programs that can't show it.
        else if (name === 'draw:frame' && odfChild(child, 'draw:object')) onObject(child);
        else if (name === 'draw:frame' && odfChild(child, 'draw:object-ole')) lost('objects-dropped');
        else if (name === 'draw:frame' && odfChild(child, 'draw:image')) {
            if (odfName(element) === 'draw:g') lost('images-dropped');
            else onObject(child);
        } else countCellParts(child, lost, onObject);
    }
}
