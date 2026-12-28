// Reads an odt file into an Eigen doc, straight from the OpenDocument XML, with its pictures, its charts and the
// warnings for what it left out. It runs in the transform process, which an odt import or convert hands the file to.
// The page, the Normal style and the headers and footers of the file are not read yet, so the doc takes Eigen's own.

import { ODT_MIME } from '@workspace/lib/constants/mime';
import { DEFAULT_NORMAL_STYLE, DEFAULT_PAGE_SETUP, pageColumnWidth, pagePx } from '@workspace/lib/docs/eigendoc';
import { budget } from '../../../core/budget';
import { ApiError } from '../../../core/errors';
import { xmlElements } from '../../../core/xml';
import { optional } from '../../../core/xml-package';
import { lossCounter } from '../../../document/transform/protocol';
import { odfChild } from '../../../odf/odf';
import { odfCharts } from '../../../odf/odf-chart';
import { openPackage } from '../../../odf/package';
import { odfStyles } from '../../../odf/styles';
import { importMedia } from '../../media';
import { IMPORT_MESSAGES, importError } from '../../messages';
import { LAST_MARK } from '../../upright-jpeg';
import type { ReadDoc, ReadOptions } from '../blocks';
import { checkedDoc, MAX_DOC_TEXT, MAX_DOC_WEIGHT, shownMedia, weighBlocks } from '../blocks';
import { listCounts, readListLevel } from './numbering';
import { readFlow } from './paragraphs';
import { oncePer, styleRole } from './styles';

// A chart element or data point weighs one, so this is some 700 charts of thousands of each.
const MAX_CHART_WORK = 2_000_000;

export function readOdt(buffer: Buffer, options: ReadOptions): ReadDoc {
    try {
        const messages = IMPORT_MESSAGES.odt;
        const pkg = openPackage(buffer, ODT_MIME, messages);
        const content = pkg.part('content.xml');
        const body = content && odfChild(content, 'office:body');
        const text = body && odfChild(body, 'office:text');
        if (!text) throw new ApiError(400, messages.invalid);
        const losses = lossCounter();
        const files = importMedia('odt', pkg.readMedia, options.maxMediaBytes, LAST_MARK.halfTurn);
        const blocks = readFlow(
            {
                zip: pkg.zip,
                styles: odfStyles(
                    content,
                    optional(() => pkg.part('styles.xml')),
                ),
                files,
                counts: listCounts(),
                roleOf: oncePer(styleRole),
                listLevel: oncePer(readListLevel),
                charts: odfCharts(pkg),
                chartWork: budget(MAX_CHART_WORK, messages.tooLarge),
                columnPx: Math.floor(pageColumnWidth(pagePx(DEFAULT_PAGE_SETUP))),
                spaces: budget(MAX_DOC_TEXT, messages.tooLarge),
                repeats: budget(MAX_DOC_WEIGHT, messages.tooLarge),
                publicOrigin: options.publicOrigin,
                lost: losses.lost,
            },
            xmlElements(text),
            { tables: 0, flows: 0, room: undefined },
        );
        weighBlocks(blocks, messages.tooLarge);
        const doc = checkedDoc(blocks, losses.lost);
        return {
            doc,
            bands: {},
            page: DEFAULT_PAGE_SETUP,
            style: DEFAULT_NORMAL_STYLE,
            media: shownMedia([doc], files.media, losses.lost),
            warnings: losses.warnings(),
        };
    } catch (error) {
        throw importError(error, 'odt');
    }
}
