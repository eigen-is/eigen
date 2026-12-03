// F4 in the formula editor: the reference the caret is inside or touches cycles its `$` flags as Excel and Google
// Sheets do, A1 → $A$1 → A$1 → $A1 → A1. It reads plain text and a caret, no context and no DOM, and the formula
// grammar's tokens tell a reference, sheet prefix and all, from any other word.

import { Token, tokens } from '@workspace/formula/text';

type ReferenceCycleResult = {
    text: string;
    selectionStart: number;
    selectionEnd: number;
};

export function cycleReferenceAtCaret(text: string, caretStart: number, caretEnd: number): ReferenceCycleResult | null {
    if (text[0] !== '=') return null;

    const collapsed = caretStart === caretEnd;
    // A caret touches a reference at either edge, but a selection must overlap it, so one that only takes the operator
    // before a reference does not cycle it.
    const span = tokens(text).find(
        ({ kind, start, end }) =>
            kind === Token.Reference &&
            (collapsed ? start <= caretStart && caretStart <= end : start < caretEnd && caretStart < end),
    );
    if (!span) return null;

    const cycled = cycleRef(text.slice(span.start, span.end));
    return {
        text: text.slice(0, span.start) + cycled + text.slice(span.end),
        selectionStart: span.start,
        selectionEnd: span.start + cycled.length,
    };
}

// The `$` flags in press order, as [column, row]: A1, $A$1, A$1, $A1.
const CYCLE_STATES: ReadonlyArray<readonly [boolean, boolean]> = [
    [false, false],
    [true, true],
    [false, true],
    [true, false],
];

// The first leg's state picks the next, which every leg takes, as Excel cycles a mixed range.
function cycleRef(ref: string): string {
    const bang = ref.lastIndexOf('!');
    const prefix = bang >= 0 ? ref.slice(0, bang + 1) : '';
    const body = bang >= 0 ? ref.slice(bang + 1) : ref;

    const legs = body.split(':');
    // A missing axis is found at 0, before which there is no `$`.
    const rowAbsolute = legs[0].charAt(legs[0].indexOf(legs[0].replace(/[^0-9]/g, '')) - 1) === '$';
    const columnAbsolute = legs[0].charAt(legs[0].indexOf(legs[0].replace(/[^A-Za-z]/g, '')) - 1) === '$';
    const at = CYCLE_STATES.findIndex(([column, row]) => column === columnAbsolute && row === rowAbsolute);
    const [nextColumnAbsolute, nextRowAbsolute] = CYCLE_STATES[(at + 1) % 4];

    return prefix + legs.map((leg) => formatLeg(leg, nextColumnAbsolute, nextRowAbsolute)).join(':');
}

// A flag on a missing axis is dropped, so a whole column or row (A:C, 1:3) cycles through two states.
function formatLeg(leg: string, columnAbsolute: boolean, rowAbsolute: boolean): string {
    const letters = leg.replace(/[^A-Za-z]/g, '');
    const digits = leg.replace(/[^0-9]/g, '');
    const column = letters ? (columnAbsolute ? `$${letters}` : letters) : '';
    const row = digits ? (rowAbsolute ? `$${digits}` : digits) : '';
    return column + row;
}
