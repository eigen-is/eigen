// Text patterns as criteria, exact lookups and SEARCH read them: * stands for any run of characters, ? for one, and
// a ~ makes the character after it stand for itself, so ~* is a star and ~b a plain b. A pattern is read once and
// then matched against the upper-cased form of each text, so case never matters. It never becomes a regular
// expression. A mismatch can walk the text again from a later place, so that work is spent from the running
// formula's budget, which bounds it and lets a halt stop it.

const ANY_RUN = -1;
const ANY_ONE = -2;

const TILDE = 126;
const STAR = 42;
const QUESTION = 63;

// What a match spends its walks again from: the running formula's work.
export type Budget = { spend(units: number): void };

export type Pattern = {
    // The character codes to match, with the two wildcards as negative numbers.
    readonly codes: readonly number[];
    // The text the pattern stands for when it holds no wildcard, and null when it holds one.
    readonly literal: string | null;
};

// Takes the key of a text, its upper-cased form.
export function patternOf(key: string): Pattern {
    const codes: number[] = [];
    let literal = '';
    let wild = false;
    for (let at = 0; at < key.length; at += 1) {
        let code = key.charCodeAt(at);
        if (code === STAR || code === QUESTION) {
            codes.push(code === STAR ? ANY_RUN : ANY_ONE);
            wild = true;
            continue;
        }
        if (code === TILDE && at + 1 < key.length) {
            at += 1;
            code = key.charCodeAt(at);
        }
        codes.push(code);
        literal += key.charAt(at);
    }
    return { codes, literal: wild ? null : literal };
}

// Whether the pattern covers the whole key. A mismatch goes back to the last *, which then takes one more character.
// What a mismatch walks again is spent once it passes the length of the key and the pattern together.
export function patternMatches(pattern: Pattern, key: string, budget: Budget): boolean {
    const { codes } = pattern;
    let at = 0;
    let p = 0;
    let star = -1;
    let resume = 0;
    let free = key.length + codes.length;
    while (at < key.length) {
        const code = p < codes.length ? codes[p] : 0;
        if (code === ANY_RUN) {
            star = p;
            resume = at;
            p += 1;
        } else if (p < codes.length && (code === ANY_ONE || code === key.charCodeAt(at))) {
            p += 1;
            at += 1;
        } else if (star >= 0) {
            free = spent(free, at - resume, key.length, budget);
            p = star + 1;
            resume += 1;
            at = resume;
        } else return false;
    }
    while (p < codes.length && codes[p] === ANY_RUN) p += 1;
    return p === codes.length;
}

// Where the pattern `sought` first starts in the key at or after `from`, or -1. A ~ that ends the pattern stands
// for nothing. Each run between two * is taken at the first place it fits, so a text is walked once per start, and
// what a run matched before it failed is spent as patternMatches spends.
export function patternStart(sought: string, key: string, from: number, budget: Budget): number {
    let tildes = 0;
    while (sought.charCodeAt(sought.length - 1 - tildes) === TILDE) tildes += 1;
    const pattern = patternOf(tildes % 2 === 1 ? sought.slice(0, -1) : sought);
    if (pattern.literal !== null) return key.indexOf(pattern.literal, from);
    // What follows the pattern does not matter, which is a * at its end.
    const codes = [...pattern.codes, ANY_RUN];
    const first = codes.indexOf(ANY_RUN);
    let free = key.length + codes.length;
    const fits = (p: number, end: number, at: number) => {
        const matched = fitting(codes, p, end, key, at);
        if (matched === end - p) return true;
        free = spent(free, matched, key.length, budget);
        return false;
    };
    for (let start = from; start + first <= key.length; start += 1) {
        if (!fits(0, first, start)) continue;
        let at = start + first;
        let p = first;
        while (p < codes.length) {
            const next = codes.indexOf(ANY_RUN, p + 1);
            const end = next < 0 ? codes.length : next;
            while (!fits(p + 1, end, at)) {
                at += 1;
                if (at > key.length) return -1;
            }
            at += end - p - 1;
            p = end;
        }
        return start;
    }
    return -1;
}

// What is free to walk again after `walked` more: past the free walk, the overrun and a key's length more are spent.
function spent(free: number, walked: number, length: number, budget: Budget): number {
    const left = free - walked;
    if (left >= 0) return left;
    budget.spend(length - left);
    return length;
}

// How many of the codes from `p` up to `end`, which hold no *, match the key from `at` on, up to the first that does
// not or the end of the key.
function fitting(codes: readonly number[], p: number, end: number, key: string, at: number): number {
    let i = p;
    while (i < end && at + i - p < key.length && (codes[i] === ANY_ONE || codes[i] === key.charCodeAt(at + i - p))) {
        i += 1;
    }
    return i - p;
}
