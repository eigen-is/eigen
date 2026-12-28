// A workbook's defined names, written into the formulas that use them while a file's reader reads each formula. The
// engine has no names, so `=SUM(Sales)` is stored as `=SUM(Data!$A$1:$A$9)` and still computes after an edit. The
// reader builds one inliner per workbook and hands it every formula, such as a cell's or a rule's, with the sheet it
// sits on. A name that can't be written into a formula, such as one into another workbook, stays as written and counts.

import { MAX_STORED_LENGTH, parseA1, printStored, sheetNameKey, Token, tokens } from '@workspace/formula/text';
import type { LossCounter } from '../../document/transform/protocol';

// A name a workbook defines and the text it refers to, in A1: a range, a constant or a formula. A local name holds the
// name of the one sheet it is defined on, as the file writes that sheet's name.
export type DefinedName = { name: string; sheet?: string; text: string };

// How many names deep a name may name another. A deeper one stays as written, and so does one that names itself,
// directly or round a circle.
const MAX_NAME_DEPTH = 8;

// Takes a sheet as the workbook writes its name, and gives what writes the names into the text of a formula on it.
type NameInliner = (sheet: string) => (formula: string) => string;

// A defined name, the key of the sheet it is local to, and its text on each sheet it was read on: inlined, or null where
// it can't be. The names inside a local name are read on its sheet, those inside a workbook name on the one that uses it.
type Definition = { name: DefinedName; own: string | undefined; inlined: Map<string, string | null> };

// The walk over a formula's text is charged with `charge`, which throws past the import's budget.
export function nameInliner(
    names: readonly DefinedName[],
    lost: LossCounter['lost'],
    charge: (chars: number) => void,
): NameInliner {
    if (names.length === 0) return () => (formula) => formula;
    // Excel compares names and sheet names without case. The first name of a key wins. A sheet's key is made once and not
    // for each name a formula uses, since a crafted sheet's name may be as long as its file.
    const workbook = new Map<string, Definition>();
    const local = new Map<string, Map<string, Definition>>();
    const spellings = new Set<string>();
    for (const name of names) {
        const own = name.sheet === undefined ? undefined : sheetNameKey(name.sheet);
        const scope = own === undefined ? workbook : (local.get(own) ?? new Map<string, Definition>());
        if (own !== undefined) local.set(own, scope);
        const spelling = name.name.toLowerCase();
        if (!scope.has(spelling)) scope.set(spelling, { name, own, inlined: new Map() });
        spellings.add(spelling);
    }
    // A formula is walked only when one of its tokens is spelled as a name. So a defined name costs a formula that
    // doesn't use it one scan, however many names the workbook holds.
    const usesName = (formula: string) => {
        for (const [token] of formula.matchAll(TOKEN)) if (spellings.has(token.toLowerCase())) return true;
        return false;
    };
    // A bare name is the sheet's own before the workbook's. A name qualified with a sheet is that sheet's only.
    const find = (written: string, qualified: string | undefined, on: string) => {
        const spelling = written.toLowerCase();
        const own = local.get(qualified ?? on)?.get(spelling);
        return own ?? (qualified === undefined ? workbook.get(spelling) : undefined);
    };
    const resolve = ({ name, own, inlined }: Definition, sheet: string, depth: number): string | null => {
        const on = own ?? sheet;
        const known = inlined.get(on);
        if (known !== undefined) return known;
        if (depth > MAX_NAME_DEPTH) return null;
        const source = name.text.trim().replace(/^=/, '');
        charge(source.length);
        let failed = !inlinable(source);
        const text = failed
            ? source
            : inlineNames(source, (written, qualified) => {
                  const inner = find(written, qualified, on);
                  const value = inner ? resolve(inner, qualified ?? on, depth + 1) : undefined;
                  if (value === null) failed = true;
                  return value ?? undefined;
              });
        const result = failed || text.length > MAX_STORED_LENGTH ? null : operand(text);
        inlined.set(on, result);
        return result;
    };
    return (sheet) => {
        const on = sheetNameKey(sheet);
        return (formula) => {
            if (!usesName(formula)) return formula;
            charge(formula.length);
            const used = new Set<DefinedName>();
            const text = inlineNames(formula, (written, qualified) => {
                const definition = find(written, qualified, on);
                if (!definition) return undefined;
                const value = resolve(definition, qualified ?? on, 0);
                if (value === null) lost('names-dropped', definition.name);
                else used.add(definition.name);
                return value ?? undefined;
            });
            if (text.length <= MAX_STORED_LENGTH) return text;
            for (const name of used) lost('names-dropped', name);
            return formula;
        };
    };
}

// A token ends wherever the lexer ends a name, so every name the walk would inline is one. A word in a string is one
// too, which costs only a walk that inlines nothing.
const TOKEN = /[^\s"'(),&!:=<>+\-*/%^]+/gu;

// Each name the engine's lexer reads replaced with what `resolve` gives for it and the key of its sheet. A name before a
// `!` or a `[` is a sheet's or a table's, and one behind another workbook's `[1]` is that workbook's, so they stay.
function inlineNames(text: string, resolve: (name: string, sheet: string | undefined) => string | undefined): string {
    const list = tokens(text);
    let result = '';
    let copied = 0;
    for (let at = 0; at < list.length; at++) {
        const { kind, start, end } = list[at];
        const next = list[at + 1]?.kind;
        if (kind !== Token.Name || next === Token.Bang || next === Token.Bracket) continue;
        let from = start;
        let sheet: string | undefined;
        if (list[at - 1]?.kind === Token.Bang) {
            const prefix = list[at - 2];
            if (prefix?.kind !== Token.Name && prefix?.kind !== Token.Quote) continue;
            if (list[at - 3]?.kind === Token.Bracket) continue;
            const written = text.slice(prefix.start, prefix.end);
            sheet = sheetNameKey(prefix.kind === Token.Quote ? written.slice(1, -1).replaceAll("''", "'") : written);
            from = prefix.start;
        }
        const value = resolve(text.slice(start, end), sheet);
        if (value === undefined) continue;
        result += text.slice(copied, from) + value;
        copied = end;
    }
    return result + text.slice(copied);
}

const REF_ERROR = /^(?:.+!)?#REF!$/;
const LITERAL = /^(?:\d+(?:\.\d+)?(?:E[+-]?\d+)?|"(?:[^"]|"")*")$/i;

// A ref, a number or a string stands in a formula as it is, and any other formula in parentheses. Excel shows #REF! for
// a name whose range was deleted, and so does a formula that uses it.
function operand(text: string): string {
    if (REF_ERROR.test(text)) return '#REF!';
    return isReferenceText(text) || LITERAL.test(text) ? text : `(${text})`;
}

// Whether a text is one reference, such as Data!$A:$A, as the engine's lexer reads it. A word shaped like a cell past
// Excel's grid, such as UkRegion2, is a name.
function isReferenceText(text: string): boolean {
    const [only, more] = tokens(text);
    return only?.kind === Token.Reference && more === undefined;
}

// A name into another workbook (`[1]Prices!$A$1`), over several areas, or relative to the cell that uses it can't be
// written into a formula as text.
function inlinable(text: string): boolean {
    if (text === '' || /\[\d+\]/.test(text)) return false;
    // A relative reference is stored as an offset from its cell, so the text stores differently at two cells.
    const stored = (cell: number) => {
        const tree = parseA1(text, cell, cell, () => undefined);
        return 'reason' in tree ? '' : printStored(tree);
    };
    if (stored(0) !== stored(1)) return false;
    let depth = 0;
    let quote = '';
    for (const char of text) {
        if (quote) {
            if (char === quote) quote = '';
        } else if (char === '"' || char === "'") quote = char;
        else if (char === '(' || char === '{') depth++;
        else if (char === ')' || char === '}') depth--;
        else if (char === ',' && depth === 0) return false;
    }
    return true;
}
