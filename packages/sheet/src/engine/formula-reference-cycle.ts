// F4 in the formula editor: the reference the caret is inside or touches cycles its `$` flags as Excel and Google
// Sheets do, A1 → $A$1 → A$1 → $A1 → A1. It reads plain text and a caret, no context and no DOM, and `iscelldata`
// tells a reference from any other word.

import { iscelldata } from './formula-utils';

export type ReferenceCycleResult = {
    text: string;
    selectionStart: number;
    selectionEnd: number;
};

type RefSpan = { start: number; end: number; value: string };

export function cycleReferenceAtCaret(text: string, caretStart: number, caretEnd: number): ReferenceCycleResult | null {
    if (text[0] !== '=') return null;

    const span = findRefAtCaret(text, caretStart, caretEnd);
    if (!span) return null;

    const newRef = cycleRef(span.value);
    return {
        text: text.slice(0, span.start) + newRef + text.slice(span.end),
        selectionStart: span.start,
        selectionEnd: span.start + newRef.length,
    };
}

// The characters of a reference outside a quoted sheet name, which is read on its own so its spaces stay in it.
const REF_WORD = /[A-Za-z0-9$:!]/;

// The `$` flags in press order, as [column, row]: A1, $A$1, A$1, $A1.
const CYCLE_STATES: ReadonlyArray<readonly [boolean, boolean]> = [
    [false, false],
    [true, true],
    [false, true],
    [true, false],
];

// A flag on a missing axis is dropped, so a whole column or row (A:C, 1:3) cycles through two states.
function formatLeg(leg: string, colAbs: boolean, rowAbs: boolean): string {
    const letters = leg.replace(/[^A-Za-z]/g, '');
    const digits = leg.replace(/[^0-9]/g, '');
    const col = letters ? (colAbs ? `$${letters}` : letters) : '';
    const row = digits ? (rowAbs ? `$${digits}` : digits) : '';
    return col + row;
}

// The first leg's state picks the next, which every leg takes, as Excel cycles a mixed range.
function cycleRef(ref: string): string {
    const bang = ref.lastIndexOf('!');
    const prefix = bang >= 0 ? ref.slice(0, bang + 1) : '';
    const body = bang >= 0 ? ref.slice(bang + 1) : ref;

    const legs = body.split(':');
    // A missing axis is found at 0, before which there is no `$`.
    const rowAbs = legs[0].charAt(legs[0].indexOf(legs[0].replace(/[^0-9]/g, '')) - 1) === '$';
    const colAbs = legs[0].charAt(legs[0].indexOf(legs[0].replace(/[^A-Za-z]/g, '')) - 1) === '$';
    const at = CYCLE_STATES.findIndex(([column, row]) => column === colAbs && row === rowAbs);
    const [nextColAbs, nextRowAbs] = CYCLE_STATES[(at + 1) % 4];

    return prefix + legs.map((leg) => formatLeg(leg, nextColAbs, nextRowAbs)).join(':');
}

// The longest runs that may be a reference, with their offsets. A function name or a number is a run too, which the
// caret test then rejects.
function findRefSpans(text: string): RefSpan[] {
    const spans: RefSpan[] = [];
    const n = text.length;
    let i = 0;

    while (i < n) {
        const c = text[i];
        if (c !== "'" && !REF_WORD.test(c)) {
            i += 1;
            continue;
        }
        const start = i;
        while (i < n) {
            if (text[i] === "'") {
                i += 1;
                while (i < n) {
                    if (text[i] === "'") {
                        if (text[i + 1] === "'") {
                            i += 2; // doubled '' is an escaped quote inside the name
                            continue;
                        }
                        i += 1;
                        break;
                    }
                    i += 1;
                }
            } else if (REF_WORD.test(text[i])) {
                i += 1;
            } else {
                break;
            }
        }
        spans.push({ start, end: i, value: text.slice(start, i) });
    }

    return spans;
}

function findRefAtCaret(text: string, caretStart: number, caretEnd: number): RefSpan | null {
    const collapsed = caretStart === caretEnd;
    for (const span of findRefSpans(text)) {
        // A run before a bracket is a call, though LOG10 and ATAN2 are shaped like cells.
        if (text[span.end] === '(') continue;
        // A caret touches a run at either edge, but a selection must overlap it, so one that only takes the operator
        // before a reference does not cycle it.
        const touches = collapsed
            ? span.start <= caretStart && caretStart <= span.end
            : span.start < caretEnd && caretStart < span.end;
        if (touches && iscelldata(span.value)) return span;
    }
    return null;
}
