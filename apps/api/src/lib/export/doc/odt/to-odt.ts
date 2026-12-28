// The odt writer's entry: a doc's JSON and Normal to the bytes of an OpenDocument text, run in the transform process.
// It walks the body, then packages it with the styles the walk used, the pictures and the charts. The page setup, the
// headers and the footers are not written yet, so the file has Eigen's own page. What the file can't hold is counted
// through the loss counter the caller passes.

import type { JSONContent } from '@tiptap/core';
import { ODT_MIME } from '@workspace/lib/constants/mime';
import type { NormalStyle } from '@workspace/lib/docs/eigendoc';
import { DEFAULT_PAGE_SETUP, pageColumnWidth, pageTwips } from '@workspace/lib/docs/eigendoc';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import { CODE_LOOK } from '../../../document/looks';
import { codeHighlighter } from '../../../document/lowlight';
import type { LossCounter } from '../../../document/transform/protocol';
import type { OdfPrefix } from '../../../odf/odf';
import { odfRoot, writePackage } from '../../../odf/package';
import { stylePool } from '../../../odf/style-pool';
import { fontFacesXml } from '../../../odf/text';
import type { PackageMedia } from '../../export-image';
import { packageImages } from '../../export-image';
import type { Context } from './paragraphs';
import { flowXml } from './paragraphs';
import { commonStylesXml, pageLayoutXml } from './styles';

const PREFIXES: OdfPrefix[] = ['draw', 'fo', 'loext', 'office', 'style', 'svg', 'table', 'text', 'xlink'];

// LibreOffice adds up two spacings that meet, where Eigen takes the larger, and hangs a border inside the margin, where
// Word hangs it outside. The rest is what a new document of its own has: once a file states one setting, it lays the
// file out as its first versions did in each the file leaves out.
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
    UnxForceZeroExtLeading: false,
    UseFormerLineSpacing: false,
    UseFormerObjectPositioning: false,
    UseFormerTextWrapping: false,
    UseOldNumbering: false,
};

export function writeOdt(
    { json, style: normal }: { json: JSONContent; style: NormalStyle },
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
            fonts: new Set(),
            ownStyles: new Map(),
            pageBreak: false,
            highlight: codeHighlighter(),
            images,
            charts: [],
            publicOrigin,
            lost,
        },
        column: pageColumnWidth(pageTwips(DEFAULT_PAGE_SETUP)),
        indent: 0,
        quotes: 0,
        numbered: 0,
        closing: 0,
    };
    const body = flowXml(json.content ?? [], flow);
    const fonts = fontFacesXml([...new Set([normal.font, CODE_LOOK.font, ...flow.pkg.fonts])]);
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
            `${fonts}<office:styles>${commonStylesXml(normal, flow.pkg.ownStyles)}</office:styles>${pageLayoutXml(DEFAULT_PAGE_SETUP)}`,
        ),
        settings: SETTINGS,
        files: [...images.files, ...flow.pkg.charts],
    });
}
