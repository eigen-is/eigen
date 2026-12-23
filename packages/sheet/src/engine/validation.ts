// The checks of what kind of value a cell holds: empty, a number, a number as Excel reads one. They read a raw value of
// any type, so a pasted or imported cell is checked as a typed one.

// White space alone counts as empty.
export function isRealNull(val: unknown): boolean {
    return val == null || String(val).replace(/\s/g, '') === '';
}

// Number() reads a blank as 0 and a boolean as 0 or 1, so both are refused first.
export function isRealNum(val: unknown): boolean {
    return !isRealNull(val) && typeof val !== 'boolean' && !Number.isNaN(Number(val));
}

// Number() also reads "Infinity" and the radix prefixes parseFloat stops at ("0x10" → 0); Excel keeps both as text.
export function isPlainNumber(val: unknown): boolean {
    const parsed = parseFloat(String(val));
    return isRealNum(val) && Number.isFinite(parsed) && parsed === Number(val);
}

// A Chinese resident ID number stays text, however numeric it reads.
export const ID_CARD_NUMBER = /^\d{6}(18|19|20)?\d{2}(0[1-9]|1[12])(0[1-9]|[12]\d|3[01])\d{3}(\d|X)$/i;
