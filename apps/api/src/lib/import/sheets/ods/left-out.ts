// The drawings of an ods sheet that Eigen has no place for, counted so the import says what is gone, under the codes the
// xlsx reader counts by. A sheet keeps its drawings beside its rows or inside a cell.

import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import { odfChild, odfElements, odfName } from '../../../odf/odf';

// The drawings inside an element, at any depth. A frame that holds an object, which may be a chart, or a
// picture is handed on and not counted, but for a picture in a group, which the xlsx reader doesn't read either.
export function countCellParts(element: XmlElement, lost: Lost, onObject: (frame: XmlElement) => void): void {
    for (const child of odfElements(element)) {
        const name = odfName(child);
        // An object carries a picture of itself for programs that can't show it.
        if (name === 'draw:frame' && odfChild(child, 'draw:object')) onObject(child);
        else if (name === 'draw:frame' && odfChild(child, 'draw:object-ole')) lost('objects-dropped');
        else if (name === 'draw:frame' && odfChild(child, 'draw:image')) {
            if (odfName(element) === 'draw:g') lost('images-dropped');
            else onObject(child);
        } else countCellParts(child, lost, onObject);
    }
}
