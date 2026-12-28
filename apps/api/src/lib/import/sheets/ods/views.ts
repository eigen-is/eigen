// How an ods file shows a sheet, which it keeps in settings.xml and not beside the sheet: its frozen rows and columns,
// and whether it draws the grid. Excel writes none of it. A file holds a view for each window it was open in, and the
// first one counts, as an xlsx's does.

import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { SheetFields } from '@workspace/lib/sheets/ops';
import type { XmlElement } from '../../../core/xml';
import type { OdfName } from '../../../odf/odf';
import { odfAttr, odfChild, odfChildren, odfText, readCount } from '../../../odf/odf';

export type SheetView = Pick<SheetFields, 'grid' | 'frozenRows' | 'frozenColumns'>;

// LibreOffice's mode of a frozen pane; 1 is one that scrolls on both sides.
const FROZEN = '2';

// The views by the names the file gives its sheets.
export function sheetViews(settings: XmlElement | undefined): ReadonlyMap<string, SheetView> {
    const sets = settings && odfChild(settings, 'office:settings');
    const set = sets && named(sets, 'config:config-item-set', 'ooo:view-settings');
    const views = set && named(set, 'config:config-item-map-indexed', 'Views');
    const view = views && odfChild(views, 'config:config-item-map-entry');
    const sheets = view && named(view, 'config:config-item-map-named', 'Tables');
    return new Map(
        (sheets ? odfChildren(sheets, 'config:config-item-map-entry') : []).map((sheet) => [
            odfAttr(sheet, 'config:name') ?? '',
            viewOf(sheet),
        ]),
    );
}

function viewOf(sheet: XmlElement): SheetView {
    const items = new Map(
        odfChildren(sheet, 'config:config-item').map((item) => [odfAttr(item, 'config:name'), odfText(item)]),
    );
    const frozen = (axis: string, most: number) =>
        items.get(`${axis}SplitMode`) === FROZEN && Number(items.get(`${axis}SplitPosition`)) > 0
            ? readCount(items.get(`${axis}SplitPosition`), most)
            : 0;
    const frozenRows = frozen('Vertical', REFERENCE_ROW_COUNT);
    const frozenColumns = frozen('Horizontal', REFERENCE_COLUMN_COUNT);
    return {
        ...(items.get('ShowGrid') === 'false' && { grid: 0 }),
        ...(frozenRows > 0 && { frozenRows }),
        ...(frozenColumns > 0 && { frozenColumns }),
    };
}

function named(parent: XmlElement, type: OdfName, name: string): XmlElement | undefined {
    return odfChildren(parent, type).find((child) => odfAttr(child, 'config:name') === name);
}
