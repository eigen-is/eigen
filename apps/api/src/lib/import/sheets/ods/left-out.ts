// What an ods file holds that the reader doesn't read as yet, counted so the import says what is gone, under the codes
// the xlsx reader counts by. A sheet keeps its drawings beside its rows or inside a cell.

import type { XmlElement } from '../../../core/xml';
import { xmlElements } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import { odfChild, odfChildren, odfName } from '../../../odf/odf';

// The sheets' rules and the drawings that belong to no cell.
export function countSheetParts(spreadsheet: XmlElement, tables: readonly XmlElement[], lost: Lost): void {
    const validations = odfChild(spreadsheet, 'table:content-validations');
    if (validations) for (const _ of odfChildren(validations, 'table:content-validation')) lost('validations-dropped');
    for (const table of tables) {
        const shapes = odfChild(table, 'table:shapes');
        if (shapes) countCellParts(shapes, lost);
        const rules = odfChild(table, 'calcext:conditional-formats');
        // A plain condition is in the styles of its cells too, where every program writes it: odsLooks counts it.
        for (const rule of rules ? xmlElements(rules).flatMap(xmlElements) : [])
            if (odfName(rule) !== 'calcext:condition') lost('conditional-formats-dropped');
    }
}

// The drawings and links inside an element, at any depth.
export function countCellParts(element: XmlElement, lost: Lost): void {
    for (const child of xmlElements(element)) {
        const name = odfName(child);
        if (name === 'text:a') lost('links-dropped');
        // A chart carries a picture of itself for programs that draw no charts.
        else if (name === 'draw:frame' && odfChild(child, 'draw:object')) lost('charts-dropped');
        else if (name === 'draw:frame' && odfChild(child, 'draw:object-ole')) lost('objects-dropped');
        else if (name === 'draw:frame' && odfChild(child, 'draw:image')) lost('images-dropped');
        else countCellParts(child, lost);
    }
}
