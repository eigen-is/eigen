// The odt writer's entry: a doc's JSON, bands, page and Normal to the bytes of an OpenDocument text, run in the
// transform process. It walks the body and the bands, then packages them with the styles the walk used, the pictures and
// the charts. What the file can't hold is counted through the loss counter the caller passes.

import * as fs from 'node:fs';
import type { JSONContent } from '@tiptap/core';
import { ODT_MIME } from '@workspace/lib/constants/mime';
import type { NormalStyle, PageSetup } from '@workspace/lib/docs/eigendoc';
import { FIRST_PAGE_BAND, pageColumnWidth, pagePx, pageTwips } from '@workspace/lib/docs/eigendoc';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import type { EigendocBands } from '../../../document/doc';
import { CODE_LOOK } from '../../../document/looks';
import { codeHighlighter } from '../../../document/lowlight';
import type { LossCounter } from '../../../document/transform/protocol';
import type { OdfPrefix } from '../../../odf/odf';
import type { OdfPackageFile } from '../../../odf/package';
import { odfRoot, writePackage } from '../../../odf/package';
import { stylePool } from '../../../odf/style-pool';
import { fontFacesXml } from '../../../odf/text';
import type { PackageMedia } from '../../export-image';
import { packageImages } from '../../export-image';
import type { FontSlot } from '../font-files';
import { faceFiles } from '../font-files';
import type { BandContent } from './package';
import { pageStylesXml } from './package';
import type { Context } from './paragraphs';
import { flowXml } from './paragraphs';
import { commonStylesXml } from './styles';

const PREFIXES: OdfPrefix[] = ['draw', 'fo', 'loext', 'office', 'style', 'svg', 'table', 'text', 'xlink'];

// LibreOffice adds up two spacings that meet, where Eigen takes the larger, hangs a border inside the margin, where Word
// hangs it outside, and counts the tabs of an indented line from its indent, where Word counts them from the margin. When
// it saves a file that carries fonts it adds the ones of its own styles, unless told to keep to those in use. The rest is
// what a new document of its own has: once a file states one setting, it lays the file out as its first versions did in
// each the file leaves out.
const SETTINGS = {
    AddParaTableSpacing: false,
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
    TabsRelativeToIndent: false,
    UnxForceZeroExtLeading: false,
    UseFormerLineSpacing: false,
    UseFormerObjectPositioning: false,
    UseFormerTextWrapping: false,
    UseOldNumbering: false,
};

export function writeOdt(
    {
        json,
        bands,
        page,
        style: normal,
    }: { json: JSONContent; bands: EigendocBands; page: PageSetup; style: NormalStyle },
    {
        title,
        media,
        publicOrigin,
        lost,
    }: { title: string; media: PackageMedia[]; publicOrigin?: string; lost: LossCounter['lost'] },
): Uint8Array {
    const images = packageImages(media, 'Pictures');
    const automatic = stylePool();
    const flow: Context = {
        pkg: {
            normal,
            automatic,
            faces: new Map([[normal.font, new Set<FontSlot>(['Regular'])]]),
            ownStyles: new Map(),
            pageBreak: false,
            highlight: codeHighlighter(),
            images,
            charts: [],
            publicOrigin,
            pagelessPaperPx: page.pageless ? pagePx(page).width : undefined,
            lost,
        },
        column: pageColumnWidth(pageTwips(page)),
        indent: 0,
        quotes: 0,
        numbered: 0,
        closing: 0,
        positions: Math.floor(pagePx(page).width),
    };
    const body = flowXml(json.content ?? [], flow);
    // The bands' styles stand beside them in styles.xml. OpenDocument has a header of page 1's own only beside the other
    // pages' one, so with page 1 different each stands for the other as an empty one.
    const bandStyles = stylePool('M');
    const bandFlow: Context = {
        ...flow,
        pkg: { ...flow.pkg, automatic: bandStyles, pagelessPaperPx: undefined },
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
        files: [...images.files, ...flow.pkg.charts, ...embedded],
    });
}
