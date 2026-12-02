// The checks of what kind of value a cell holds: empty, a number, a date and time a person typed. They read a raw
// value of any type, so a pasted or imported cell is checked as a typed one.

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

const DATE_TIME_24 = [
    /^(\d{4})-(\d{1,2})-(\d{1,2})(\s(\d{1,2}):(\d{1,2})(:(\d{1,2}))?)?$/,
    /^(\d{4})\/(\d{1,2})\/(\d{1,2})(\s(\d{1,2}):(\d{1,2})(:(\d{1,2}))?)?$/,
];
const DATE_TIME_12 = [
    /^(\d{4})-(\d{1,2})-(\d{1,2})(\s(\d{1,2}):(\d{1,2})(:(\d{1,2}))?(?:\s?(AM|PM))?)?$/,
    /^(\d{4})\/(\d{1,2})\/(\d{1,2})(\s(\d{1,2}):(\d{1,2})(:(\d{1,2}))?(?:\s?(AM|PM))?)?$/,
];

// A year-first date, with `-` or `/`, and an optional time on a 24-hour or a 12-hour clock.
export function isdatetime(s: unknown, format: '12' | '24' = '24'): boolean {
    if (s == null) return false;
    const str = String(s);
    if (str.length < 5) return false;
    const [dashed, slashed] = format === '24' ? DATE_TIME_24 : DATE_TIME_12;
    const match = dashed.exec(str) ?? slashed.exec(str);
    if (!match) return false;

    const [year, month, day, hour, minute, second] = [1, 2, 3, 5, 6, 8].map((group) => Number(match[group] ?? 0));
    if (year < 1900 || month < 1 || month > 12 || day < 1 || minute > 59 || second > 59) return false;
    // A 12-hour clock's AM or PM, only after a time, is the last capture. Day 0 of the next month is the last day of this one.
    return hour <= (match[9] ? 12 : 23) && day <= new Date(year, month, 0).getDate();
}
