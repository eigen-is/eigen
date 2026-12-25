// The writers of a cell's link, each one batch: saveLink stores what the link dialog holds, with the look a link wears,
// and removeLink takes the link off the cell its card is over. The dialog's cell is ctx.linkTarget, which moves along
// with inserted and deleted rows and columns, so a dialog left open still writes the cell it was opened on.

import type { CellLinkType } from '@workspace/lib/sheets';
import type { Op } from '@workspace/lib/sheets/ops';
import type { Context } from '../context';
import { scalarText } from '../modules/cell';
import { cardLink } from '../modules/hyperlink';
import type { Apply } from '../session';
import type { LinkCardProps } from '../types';

const LINK_COLOR = '#0000ff';
const LINK_CELL_GONE = 'The cell of this link is gone. Copy your text, then close this dialog.';

// Saves the link dialog's link on its cell, blue and underlined, and says whether it landed. Text that differs from
// what the cell holds replaces its value, its formula and a rich cell's runs, as in Excel.
export function saveLink(
    ctx: Context,
    apply: Apply,
    card: Pick<LinkCardProps, 'sheetId' | 'originAddress' | 'originLink'>,
    text: string,
    type: CellLinkType,
    address: string,
): boolean {
    if (!ctx.allowEdit) return false;
    const { linkTarget } = ctx;
    const sheet = linkTarget && ctx.book.sheet(linkTarget.sheetId);
    if (!sheet) {
        ctx.warning = LINK_CELL_GONE;
        return false;
    }
    const link = cardLink(ctx.book, card, type, address);
    if (!link) return false;
    const [r] = linkTarget.range.row;
    const [c] = linkTarget.range.column;
    const shown = text || address.trim();
    const look = { fc: LINK_COLOR, un: 1 } as const;
    const retyped = shown !== scalarText(sheet, r, c);
    const ops: Op[] = [
        { kind: 'format', sheet: sheet.id, ranges: [[r, c, r, c]], set: retyped ? look : { ...look, link } },
    ];
    if (retyped) ops.push({ kind: 'input', sheet: sheet.id, cells: [[r, c, { v: shown, link }]] });
    if (!apply(ops)) return false;
    ctx.linkCard = undefined;
    return true;
}

// Takes the link off the link card's cell, with the blue and the underline it wore.
export function removeLink(ctx: Context, apply: Apply): void {
    if (!ctx.allowEdit || !ctx.linkCard) return;
    const { sheetId, r, c } = ctx.linkCard;
    if (apply([{ kind: 'format', sheet: sheetId, ranges: [[r, c, r, c]], clear: ['link', 'fc', 'un'] }])) {
        ctx.linkCard = undefined;
    }
}
