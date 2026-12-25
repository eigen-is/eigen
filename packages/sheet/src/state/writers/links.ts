// The writers of a cell's link, each one batch: saveLink stores what the link dialog holds, with the look a link wears,
// and removeLink takes the link off the cell its card is over. The dialog's cell is ctx.linkTarget, which moves along
// with inserted and deleted rows and columns, so a dialog left open still writes the cell it was opened on.

import type { CellLinkType } from '@workspace/lib/sheets';
import type { Op } from '@workspace/lib/sheets/ops';
import type { Context } from '../context';
import { scalarText } from '../modules/cell';
import { cardLink } from '../modules/hyperlink';
import type { Apply } from '../session';
import type { LinkOrigin } from '../types';

const LINK_COLOR = '#0000ff';
const LINK_CELL_GONE = 'The cell of this link is gone. Copy your text, then close this dialog.';

// Saves the link dialog's link on its cell, blue and underlined, and says whether it landed. New text replaces the
// cell's value, its formula and a rich cell's runs, as in Excel. A text or link left as the dialog opened with it stays
// as the cell holds it now, such as after a peer's edit.
export function saveLink(
    ctx: Context,
    apply: Apply,
    opened: LinkOrigin,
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
    const typed = cardLink(ctx.book, opened, type, address, sheet.id);
    if (!typed) return false;
    const [r] = linkTarget.range.row;
    const [c] = linkTarget.range.column;
    const link = typed === opened.originLink ? (sheet.content(r, c)?.link ?? typed) : typed;
    const shown = text || address.trim();
    const look = { fc: LINK_COLOR, un: 1 } as const;
    const held = scalarText(sheet, r, c);
    // An empty cell shows no link, so it takes the text also when that is not new.
    const retyped = shown !== held && (text !== opened.originText || held === '');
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
