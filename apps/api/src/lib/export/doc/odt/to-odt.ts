// The odt writer's entry: a doc's JSON, bands, page and Normal to the bytes of an OpenDocument text, run in the
// transform process. It walks the body and the bands, then packages them with the styles the walk used, the pictures and
// the charts. What the file can't hold is counted through the loss counter the caller passes.

import * as fs from 'node:fs';
import type { JSONContent } from '@tiptap/core';
import { ODT_MIME } from '@workspace/lib/constants/mime';
import { FIRST_PAGE_BAND, pageColumnWidth, pagePx, pageTwips } from '@workspace/lib/docs/eigendoc';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import type { DocContent } from '../../../document/doc';
import { CODE_LOOK } from '../../../document/looks';
import { codeHighlighter } from '../../../document/lowlight';
import type { OdfPrefix } from '../../../odf/odf';
import type { OdfPackageFile } from '../../../odf/package';
import { odfRoot, writePackage } from '../../../odf/package';
import { stylePool } from '../../../odf/style-pool';
import { fontFacesXml } from '../../../odf/text';
import type { WriteOptions } from '../../export-image';
import { packageImages } from '../../export-image';
import type { FontSlot } from '../font-files';
import { faceFiles } from '../font-files';
import { bodyOutline } from '../outline';
import type { BandContent, Context } from './package';
import { pageStylesXml } from './package';
import { flowXml } from './paragraphs';
import { commonStylesXml } from './styles';

const PREFIXES: OdfPrefix[] = ['draw', 'fo', 'loext', 'office', 'style', 'svg', 'table', 'text', 'xlink'];

// Those without a comment are what a new document of LibreOffice's own has. Once a file states one setting, each it leaves
// out is as in LibreOffice's first versions.
const SETTINGS = {
    // Of two spacings that meet the larger counts, as in Eigen, not their sum.
    AddParaTableSpacing: false,
    // A border hangs outside the margin, as in Word.
    InvertBorderSpacing: true,
    AddExternalLeading: true,
    AddParaLineSpacingToTableCells: true,
    AddParaSpacingToTableCells: true,
    AutoFirstLineIndentDisregardLineSpace: true,
    ClipAsCharacterAnchoredWriterFlyFrames: false,
    CollapseEmptyCellPara: true,
    DoNotJustifyLinesWithManualBreak: false,
    DoNotResetParaAttrsForNumFont: false,
    DropCapPunctuation: true,
    // Without it LibreOffice adds the fonts of its own styles to a file it saves again.
    EmbedOnlyUsedFonts: true,
    EmptyDbFieldHidesPara: true,
    FootnoteInColumnToPageEnd: true,
    HyphenateURLs: false,
    IgnoreFirstLineIndentInNumbering: false,
    IgnoreHiddenCharsForLineCalculation: true,
    MathBaselineAlignment: true,
    PrinterIndependentLayout: 'high-resolution',
    PropLineSpacingShrinksFirstLine: true,
    SmallCapsPercentage66: false,
    SubtractFlysAnchoredAtFlys: false,
    TabOverflow: true,
    // An indented line counts its tabs from the margin, as in Word.
    TabsRelativeToIndent: false,
    UnxForceZeroExtLeading: false,
    UseFormerLineSpacing: false,
    UseFormerObjectPositioning: false,
    UseFormerTextWrapping: false,
    UseOldNumbering: false,
};

export function writeOdt(
    { json, bands, page, style: normal }: DocContent,
    { title, media, publicOrigin, lost }: WriteOptions & { publicOrigin?: string },
): Uint8Array {
    const images = packageImages(media, 'Pictures');
    const automatic = stylePool();
    const column = pageColumnWidth(pageTwips(page));
    const flow: Context = {
        pkg: {
            normal,
            automatic,
            faces: new Map([[normal.font, new Set<FontSlot>(['Regular'])]]),
            ownStyles: new Map(),
            pageBreak: false,
            highlight: codeHighlighter(),
            images,
            objects: [],
            outline: bodyOutline(json),
            notes: 0,
            column,
            publicOrigin,
            pageless: page.pageless,
            lost,
        },
        column,
        indent: 0,
        quotes: 0,
        orderedListsAround: 0,
        closing: 0,
        positions: pagePx(page).width,
    };
    const body = flowXml(json.content ?? [], flow);
    // The bands' styles stand beside them in styles.xml. OpenDocument has a header of page 1's own only beside the other
    // pages' one, so with page 1 different each stands for the other as an empty one.
    const bandStyles = stylePool('M');
    const bandFlow: Context = {
        ...flow,
        pkg: { ...flow.pkg, automatic: bandStyles },
        ends: true,
        positions: undefined,
    };
    const bandContent: BandContent = {};
    for (const edge of ['header', 'footer'] as const) {
        const own = bands[edge];
        const pageOne = page.differentFirstPage ? bands[FIRST_PAGE_BAND[edge]] : undefined;
        if (!own && !pageOne) continue;
        const written = (band: JSONContent | undefined) =>
            (band && flowXml(band.content ?? [], bandFlow)) || '<text:p/>';
        bandContent[edge] = written(own);
        if (page.differentFirstPage) bandContent[`${edge}-first`] = written(pageOne);
    }
    const fontFiles = new Map<string, string[]>();
    const embedded = faceFiles(flow.pkg.faces).map(({ family, slot, file }): OdfPackageFile => {
        const name = `Fonts/${family.replaceAll(' ', '')}-${slot}.ttf`;
        fontFiles.set(family, [...(fontFiles.get(family) ?? []), name]);
        return { name, data: () => [new Uint8Array(fs.readFileSync(file))], type: 'application/x-font-ttf' };
    });
    const fonts = fontFacesXml([...new Set([normal.font, CODE_LOOK.font, ...flow.pkg.faces.keys()])], fontFiles);
    return writePackage({
        mimetype: ODT_MIME,
        title: stripEigenExtension(title),
        content: odfRoot(
            'document-content',
            PREFIXES,
            `${fonts}<office:automatic-styles>${automatic.xml()}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body>`,
        ),
        styles: odfRoot(
            'document-styles',
            PREFIXES,
            `${fonts}<office:styles>${commonStylesXml(normal, flow.pkg.ownStyles)}</office:styles>${pageStylesXml(page, bandContent, bandStyles.xml())}`,
        ),
        settings: SETTINGS,
        view: page.pageless ? { InBrowseMode: true } : {},
        files: [...images.files, ...flow.pkg.objects, ...embedded],
    });
}
