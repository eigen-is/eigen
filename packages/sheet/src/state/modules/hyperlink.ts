// A cell's link: the card that shows it, following it to a web page, a sheet or a range, and the text a person reads
// and types for one. The link card and the grid's mouse handlers call it, for example to find the cell under the
// mouse. A link names a sheet by its id, so it follows a rename, and its text names the sheet as it is called now.

import { findSheetByName } from '@workspace/formula/text';
import type { CellLink, CellLinkType } from '@workspace/lib/sheets';
import { resolveWebLink, webLinkHref } from '@workspace/lib/validation';
import type { Book } from '../../engine/book/handle';
import { sheetNames } from '../../engine/book/handle';
import type { Context } from '../context';
import type { Apply } from '../session';
import type { LinkCardProps } from '../types';
import { selectSheet } from '../writers/layout';
import { mergeBorder, scalarText, shownRange } from './cell';
import { cellRectAt, colLocation, rowLocation, sheetPoint } from './location';
import { LOST_REF, refText, typedRef } from './rule-ranges';
import { normalizeSelection } from './selection';

// The cell under the pointer, or none in the blank margin a scroll to the end shows past the last row or column.
export function getCellRowColumn(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement) {
    const { x, y } = sheetPoint(ctx, e, cellArea);
    if (x > (ctx.visibledatacolumn.at(-1) ?? 0) || y > (ctx.visibledatarow.at(-1) ?? 0)) return undefined;
    let r = rowLocation(y, ctx.visibledatarow)[2];
    let c = colLocation(x, ctx.visibledatacolumn)[2];

    const merged = mergeBorder(ctx, r, c);
    if (merged) {
        [, , r] = merged.row;
        [, , c] = merged.column;
    }

    return { r, c };
}

export function getCellHyperlink(ctx: Pick<Context, 'book' | 'currentSheetId'>, r: number, c: number) {
    return ctx.book.sheet(ctx.currentSheetId)?.content(r, c)?.link;
}

// The card over a cell's link, or with `isEditing` the request that opens the link dialog on the cell.
export function showLinkCard(ctx: Context, r: number, c: number, isEditing = false, isMouseDown = false) {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (sheet == null) return;
    const shown = ctx.linkCard?.sheetId === sheet.id && ctx.linkCard.r === r && ctx.linkCard.c === c;
    if (shown && !isEditing) return;
    const link = sheet.content(r, c)?.link;
    if (
        !isEditing &&
        link == null &&
        (isMouseDown || !ctx.linkCard?.isEditing || ctx.linkCard.sheetId !== ctx.currentSheetId)
    ) {
        ctx.linkCard = undefined;
        return;
    }
    if (
        isEditing ||
        (link != null && (!ctx.linkCard?.isEditing || isMouseDown)) ||
        ctx.linkCard?.sheetId !== ctx.currentSheetId
    ) {
        ctx.linkCard = {
            sheetId: ctx.currentSheetId,
            r,
            c,
            rc: `${r}_${c}`,
            originText: scalarText(sheet, r, c),
            originType: link?.type ?? 'webpage',
            originAddress: link ? linkText(ctx.book, link) : '',
            originLink: link,
            position: cellRectAt(ctx, r, c),
            isEditing,
        };
        if (isEditing) ctx.linkTarget = { sheetId: sheet.id, range: { row: [r, r], column: [c, c] } };
    }
}

export function goToLink(ctx: Context, apply: Apply, r: number, c: number) {
    const link = getCellHyperlink(ctx, r, c);
    if (link == null) return;
    if (link.type === 'webpage') {
        const address = resolveWebLink(link.address);
        if (address != null) window.open(address, '_blank', 'noopener,noreferrer');
    } else if (link.type === 'sheet') {
        if (ctx.book.sheet(link.sheet) && !selectSheet(ctx, apply, link.sheet)) return;
    } else {
        const range = shownRange(ctx.book, link.ref);
        if (range == null) return;
        if (!selectSheet(ctx, apply, range.sheetId)) return;
        const top = range.row[0] === 0 ? 0 : ctx.visibledatarow[range.row[0] - 1];
        const left = range.column[0] === 0 ? 0 : ctx.visibledatacolumn[range.column[0] - 1];
        ctx.scrollRequest = { left, top };
        ctx.selections = normalizeSelection(ctx, [range]);
    }
    ctx.linkCard = undefined;
}

// A web address, a sheet's name or a range with its sheet named.
export function linkText(book: Book, link: CellLink): string {
    if (link.type === 'webpage') return link.address;
    if (link.type === 'sheet') return book.sheet(link.sheet)?.fields.name ?? LOST_REF;
    return refText(book, link.ref);
}

// The stored link while the type and text are as the dialog opened with, since the name read again could find another
// sheet, such as one a peer gave that name since.
export function cardLink(
    book: Book,
    card: Pick<LinkCardProps, 'sheetId' | 'originAddress' | 'originLink'>,
    type: CellLinkType,
    text: string,
): CellLink | undefined {
    const held = card.originLink;
    return held?.type === type && text === card.originAddress ? held : typedLink(book, type, text, card.sheetId);
}

// The link a person typed of `type`, a bare range on `sheetId`, or undefined when the text names no web page, sheet or
// range.
export function typedLink(book: Book, type: CellLinkType, text: string, sheetId: string): CellLink | undefined {
    const typed = text.trim();
    if (type === 'webpage') return webLinkHref(typed) == null ? undefined : { type, address: typed };
    if (type === 'sheet') {
        const sheet = findSheetByName(sheetNames(book), typed)?.id;
        return sheet === undefined ? undefined : { type, sheet };
    }
    const ref = typedRef(book, typed, sheetId);
    return ref && { type, ref };
}
