// The numbers of a custom shape's enhanced geometry: its formulas, which name each other, the shape's modifiers and
// measures such as its width. The path reader asks for each value its commands name, as a number, a ?name or a $index.

// Of parentheses, functions and formulas that name formulas. The deepest of 9,660 real shapes is far below it.
const MAX_DEPTH = 256;

const FUNCTIONS: Record<string, (...values: number[]) => number> = {
    abs: Math.abs,
    atan: Math.atan,
    atan2: Math.atan2,
    cos: Math.cos,
    if: (condition, positive, other) => (condition > 0 ? positive : other),
    max: Math.max,
    min: Math.min,
    sin: Math.sin,
    sqrt: Math.sqrt,
    tan: Math.tan,
};

const FORMULA_TOKEN = /\?\w+|\$\d+|(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|[A-Za-z]\w*|[-+*/(),]/g;

// Each formula is worked out once, the first time something names it. One that names itself, one too deep, an unknown
// name and what is no number all read as 0.
export function formulaValues(
    formulas: ReadonlyMap<string, string>,
    modifiers: number[],
    measures: ReadonlyMap<string, number>,
): (token: string) => number {
    const values = new Map<string, number>();
    let depth = 0;
    const evaluate = (formula: string): number => {
        const tokens = formula.match(FORMULA_TOKEN) ?? [];
        let at = 0;
        const sum = (): number => {
            let value = product();
            while (tokens[at] === '+' || tokens[at] === '-') value += tokens[at++] === '+' ? product() : -product();
            return value;
        };
        const product = (): number => {
            let value = operand();
            while (tokens[at] === '*' || tokens[at] === '/')
                value = tokens[at++] === '*' ? value * operand() : value / operand();
            return value;
        };
        const operand = (): number => {
            const token = tokens[at++];
            if (token === undefined || depth >= MAX_DEPTH) return 0;
            depth++;
            let value: number;
            if (token === '-') value = -operand();
            else if (token === '+') value = operand();
            else if (token === '(') {
                value = sum();
                at++;
            } else if (tokens[at] === '(' && Object.hasOwn(FUNCTIONS, token)) {
                const given: number[] = [];
                do {
                    at++;
                    given.push(sum());
                } while (tokens[at] === ',');
                at++;
                value = FUNCTIONS[token](...given);
            } else value = valueFor(token);
            depth--;
            return value;
        };
        const value = sum();
        return Number.isFinite(value) ? value : 0;
    };
    const valueFor = (token: string): number => {
        if (token.startsWith('$')) return modifiers[Number(token.slice(1))] ?? 0;
        if (!token.startsWith('?')) return measures.get(token) ?? (Number(token) || 0);
        const name = token.slice(1);
        const known = values.get(name);
        if (known !== undefined) return known;
        values.set(name, 0);
        const value = evaluate(formulas.get(name) ?? '');
        values.set(name, value);
        return value;
    };
    return valueFor;
}
