// A cell's link: the card that shows it, and following it to a web page, a sheet or a range. The link card and the
// grid's mouse handlers call it, for example to find the cell under the mouse. A link to a sheet names that sheet, and
// following it finds the sheet by name.

import type { CellLinkType } from '@workspace/lib/sheets';
import { resolveWebLink, webLinkHref } from '@workspace/lib/validation';
import { cloneDeep } from 'es-toolkit/compat';
import { findSheetByName } from '../../engine/a1-notation';
import { sheetNames } from '../../engine/book/handle';
import { iscelldata } from '../../engine/formula-utils';
import type { Context } from '../context';
import { changeSheet } from '../view';
import { mergeBorder, referenceRange, scalarText } from './cell';
import { cellRectAt, colLocation, rowLocation, sheetPoint } from './location';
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

export function getCellHyperlink(ctx: Context, r: number, c: number) {
    return ctx.book.sheet(ctx.currentSheetId)?.content(r, c)?.link;
}

export function showLinkCard(ctx: Context, r: number, c: number, isEditing = false, isMouseDown = false) {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (sheet == null || `${r}_${c}` === ctx.linkCard?.rc) return;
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
            originAddress: link?.address ?? '',
            position: cellRectAt(ctx, r, c),
            isEditing,
        };
    }
}

export function goToLink(ctx: Context, r: number, c: number) {
    const link = getCellHyperlink(ctx, r, c);
    if (link == null) return;
    if (link.type === 'webpage') {
        const address = resolveWebLink(link.address);
        if (address != null) window.open(address, '_blank', 'noopener,noreferrer');
    } else if (link.type === 'sheet') {
        const sheetId = findSheetByName(sheetNames(ctx.book), link.address)?.id;
        if (sheetId != null) changeSheet(ctx, sheetId);
    } else {
        const range = cloneDeep(referenceRange(ctx, link.address));
        if (range == null) return;
        const sheetId = range.sheetId || ctx.currentSheetId;
        changeSheet(ctx, sheetId);
        if (ctx.currentSheetId !== sheetId) return;
        const top = range.row[0] === 0 ? 0 : ctx.visibledatarow[range.row[0] - 1];
        const left = range.column[0] === 0 ? 0 : ctx.visibledatacolumn[range.column[0] - 1];
        ctx.scrollRequest = { left, top };
        ctx.selections = normalizeSelection(ctx, [range]);
    }
    ctx.linkCard = undefined;
}

export function isLinkValid(linkType: CellLinkType, linkAddress: string) {
    if (!linkAddress) return { isValid: false, tooltip: '' };
    if (linkType === 'webpage' && webLinkHref(linkAddress) == null) return { isValid: false, tooltip: '' };
    if (linkType === 'cellrange' && !iscelldata(linkAddress)) {
        return { isValid: false, tooltip: 'Please enter a valid cell range, such as Sheet1!A1:C8' };
    }
    return { isValid: true, tooltip: '' };
}
