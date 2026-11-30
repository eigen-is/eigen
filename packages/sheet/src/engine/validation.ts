// The checks of what kind of value a cell holds: an error's text, empty, a number, a date and time a person typed.

// The text a cell shows for each error it can hold.
export const error = {
    v: '#VALUE!', // Wrong argument or operator
    n: '#NAME?', // Formula name error
    na: '#N/A', // No value available in a function or formula
    r: '#REF!', // A cell referenced by other formulas was deleted
    d: '#DIV/0!', // Divisor is 0 or an empty cell
    nm: '#NUM!', // A number in a formula or function is invalid
    nl: '#NULL!', // The intersection operator (space) is used incorrectly
    sp: '#SPILL!', // Array range contains other values
};

export const ERROR_TEXTS: readonly string[] = [...Object.values(error), '#ERROR!', '#CALC!'];

export function valueIsError(value: string): boolean {
    return ERROR_TEXTS.includes(value);
}

// Whether the value is empty
export function isRealNull(val: unknown): boolean {
    return val == null || String(val).replace(/\s/g, '') === '';
}

// Whether the value is a pure number
export function isRealNum(val: unknown): boolean {
    if (val == null || String(val).replace(/\s/g, '') === '') {
        return false;
    }

    if (typeof val === 'boolean') {
        return false;
    }

    return !Number.isNaN(Number(val));
}

// Number() also reads "Infinity" and the radix prefixes parseFloat stops at ("0x10" → 0); Excel keeps both as text.
export function isPlainNumber(val: unknown): boolean {
    const parsed = parseFloat(String(val));
    return isRealNum(val) && Number.isFinite(parsed) && parsed === Number(val);
}

// A Chinese resident ID number stays text, however numeric it reads.
export const ID_CARD_NUMBER = /^\d{6}(18|19|20)?\d{2}(0[1-9]|1[12])(0[1-9]|[12]\d|3[01])\d{3}(\d|X)$/i;

function checkDateTime(str: string, format: '12' | '24'): boolean {
    const reg1 =
        format === '24'
            ? /^(\d{4})-(\d{1,2})-(\d{1,2})(\s(\d{1,2}):(\d{1,2})(:(\d{1,2}))?)?$/
            : /^(\d{4})-(\d{1,2})-(\d{1,2})(\s(\d{1,2}):(\d{1,2})(:(\d{1,2}))?)?\s?(AM|PM)?$/;
    const reg2 =
        format === '24'
            ? /^(\d{4})\/(\d{1,2})\/(\d{1,2})(\s(\d{1,2}):(\d{1,2})(:(\d{1,2}))?)?$/
            : /^(\d{4})\/(\d{1,2})\/(\d{1,2})(\s(\d{1,2}):(\d{1,2})(:(\d{1,2}))?)?\s?(AM|PM)?$/;

    const match = reg1.exec(str) ?? reg2.exec(str);
    if (!match) {
        return false;
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);

    if (year < 1900) {
        return false;
    }

    if (month > 12) {
        return false;
    }

    if (day > 31) {
        return false;
    }

    if (month === 2) {
        if (new Date(year, 1, 29).getDate() === 29 && day > 29) {
            return false;
        }
        if (new Date(year, 1, 29).getDate() !== 29 && day > 28) {
            return false;
        }
    }
    return true;
}

export function isdatetime(s: unknown, format: '12' | '24' = '24'): boolean {
    if (s == null) {
        return false;
    }
    const str = String(s);
    if (str.length < 5) {
        return false;
    }
    return checkDateTime(str, format);
}
