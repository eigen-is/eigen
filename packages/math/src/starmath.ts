// writeStarMath writes an equation in StarMath, LibreOffice's own notation: {a + b} over 2, x ^ {n + 1}, sqrt x.
// The .odt export puts it beside the MathML, because LibreOffice reads it first and draws from it what it can't from
// MathML, such as an arrow over two letters. ONLYOFFICE reads it too, so only words both know are written. Nothing
// reads it back, as the MathML holds the equation.

import { MathError } from './error';
import { LATEX_COMMANDS } from './latex-commands';
import { ACCENTS, LARGE_OPERATORS, MINUS, PRIME, toAlphanumeric } from './notation';
import type { MathNode, MathRow, MathSpace, MathToken } from './tree';
import { casesOf, defaultVariant, hexColor, isCluster, MATH_LIMITS } from './tree';
import { checkedXml } from './xml';

// StarMath's word for the character a LaTeX command draws: `same` lists the commands it shares the name of.
function wordsOf(same: string, others: Readonly<Record<string, string>>): [string, string][] {
    const names = [...same.split(' ').map((name) => [name, name]), ...Object.entries(others)];
    return names.flatMap(([name, word]): [string, string][] => {
        const command = LATEX_COMMANDS.get(name);
        if (command?.kind === 'symbol') return [[command.char, word]];
        if (command?.kind === 'largeOperator') return [[command.operator, word]];
        return command?.kind === 'accent' ? [[command.accent, word]] : [];
    });
}

// What stands between two operands: StarMath draws an error mark where one is missing.
const INFIX: ReadonlyMap<string, string> = new Map([
    ...['+', '=', '/', '*'].map((sign): [string, string] => [sign, sign]),
    [MINUS, '-'],
    ...wordsOf(
        'times cdot div circ setminus oplus ominus otimes odot equiv approx sim simeq prec succ subset supset subseteq supseteq in notin parallel',
        {
            pm: '+-',
            mp: '-+',
            ast: '*',
            cap: 'intersection',
            cup: 'union',
            vee: 'or',
            wedge: 'and',
            lt: '<',
            gt: '>',
            le: '<=',
            ge: '>=',
            ne: '<>',
            ll: '<<',
            gg: '>>',
            propto: 'prop',
            ni: 'owns',
            perp: 'ortho',
            mid: 'divides',
            to: 'toward',
            Rightarrow: 'drarrow',
            Leftarrow: 'dlarrow',
            Leftrightarrow: 'dlrarrow',
        },
    ),
]);

// These also stand before a lone operand.
const SIGNS: ReadonlySet<string> = new Set(['+', '-', '+-', '-+']);

const SYMBOLS: ReadonlyMap<string, string> = new Map([
    ...[...`,;:.!°${PRIME}`].map((char): [string, string] => [char, char]),
    ...[...'()[]'].map((char): [string, string] => [char, `\\${char}`]),
    ...wordsOf('partial nabla forall exists emptyset leftarrow uparrow downarrow', {
        infty: 'infinity',
        ldots: 'dotslow',
        cdots: 'dotsaxis',
        vdots: 'dotsvert',
        ddots: 'dotsdown',
        Gamma: '%GAMMA',
        Delta: '%DELTA',
        Theta: '%THETA',
        Lambda: '%LAMBDA',
        Xi: '%XI',
        Pi: '%PI',
        Sigma: '%SIGMA',
        Upsilon: '%UPSILON',
        Phi: '%PHI',
        Psi: '%PSI',
        Omega: '%OMEGA',
    }),
]);

const NARY: ReadonlyMap<string, string> = new Map(
    wordsOf('sum prod coprod int iint iiint', { oint: 'lint', oiint: 'llint', oiiint: 'lllint' }),
);

const FENCES: ReadonlyMap<string, string> = new Map([
    ...[...'()[]'].map((char): [string, string] => [char, char]),
    ['⟦', 'ldbracket'],
    ['⟧', 'rdbracket'],
    ...wordsOf('lbrace rbrace langle rangle lceil rceil lfloor rfloor', {}),
]);

const ACCENT_WORDS: ReadonlyMap<string, string> = new Map([
    ['\u0304', 'bar'],
    ['\u20DB', 'dddot'],
    ...wordsOf('grave acute hat tilde bar breve dot ddot check vec', {
        mathring: 'circle',
        overrightharpoon: 'harpoon',
    }),
]);

// The accents that also stretch over more than one letter.
const WIDE_ACCENTS: ReadonlyMap<string, string> = new Map([
    ['bar', 'overline'],
    ['hat', 'widehat'],
    ['tilde', 'widetilde'],
    ['vec', 'widevec'],
    ['harpoon', 'wideharpoon'],
]);

const SPACES: Readonly<Record<MathSpace, string>> = {
    thin: '`',
    medium: '`',
    thick: '~',
    normal: '~',
    quad: '~~',
    qquad: '~~~~',
};

// No text leaves its quotes: a " is the closing quote TeX draws for it, and a last backslash would escape the end.
const quoted = (text: string) => `"${text.replaceAll('"', '”').replace(/\\$/, '\\ ')}"`;

function colored(word: string, color: string | undefined): string {
    const hex = hexColor(color);
    if (!hex) return word;
    const channels = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
    return `color rgb ${channels.join(' ')} ${word}`;
}

const isFunctionName = ({ kind, text, variant }: MathToken) =>
    kind === 'identifier' && !variant && LATEX_COMMANDS.get(text)?.kind === 'function';

// A letter is a variable, drawn italic. A bare word may be a command, so any other is quoted, which draws it upright.
function writeToken(node: MathToken): string {
    const { kind, text, variant, color } = node;
    const isItalic = (variant ?? defaultVariant(kind, text)) === 'italic';
    const isBare = kind === 'number' ? /^[0-9.]+$/.test(text) : isItalic && /^\p{L}\p{M}*$/u.test(text);
    const word = isBare ? text : quoted(text);
    if (!variant) return colored(isFunctionName(node) ? `func ${text}` : (SYMBOLS.get(text) ?? word), color);
    if (variant === 'normal') return colored(word, color);
    if (variant === 'italic') return colored(`ital ${word}`, color);
    // Of bold, ONLYOFFICE draws only Unicode's own letters.
    return colored(quoted([...text].map((char) => toAlphanumeric(char, variant) ?? char).join('')), color);
}

// A color or a variant makes an operator a term of its own.
const infixOf = (node: MathNode | undefined) =>
    node?.kind === 'operator' && !node.variant && !node.color ? INFIX.get(node.text) : undefined;

function writeInfix(word: string, before: MathNode | undefined, after: MathNode | undefined): string {
    const next = infixOf(after);
    const hasLeft = before && !infixOf(before);
    const hasRight = after && (!next || SIGNS.has(next));
    return `${hasLeft || SIGNS.has(word) ? '' : '{} '}${word}${hasRight ? '' : ' {}'}`;
}

function writeRow(row: MathRow): string {
    return row
        .map((node, index) => {
            const infix = infixOf(node);
            return infix ? writeInfix(infix, row[index - 1], row[index + 1]) : writeNode(node);
        })
        .join(' ');
}

// These write braces of their own, as what stands next to them would join them.
const BRACED: ReadonlySet<MathNode['kind']> = new Set(['fraction', 'nary', 'function', 'brace']);

// One word needs no braces, but for a space, which is no operand. ONLYOFFICE crashes on some of \( with a script.
function group(row: MathRow): string {
    const text = writeRow(row);
    if (row.length !== 1) return `{${text}}`;
    if (text === '\\(' || text === '\\[') return quoted(text.slice(1));
    return BRACED.has(row[0].kind) || /^[^\s~`]+$/.test(text) ? text : `{${text}}`;
}

function scripts(node: { sub?: MathRow; sup?: MathRow }, sub: string, sup: string): string {
    return `${node.sub ? ` ${sub} ${group(node.sub)}` : ''}${node.sup ? ` ${sup} ${group(node.sup)}` : ''}`;
}

function fenceWord(char: string, side: 'l' | 'r'): string | undefined {
    if (char === '') return 'none';
    if (char === '|') return `${side}line`;
    return char === '‖' ? `${side}dline` : FENCES.get(char);
}

function writeFenced(node: Extract<MathNode, { kind: 'fenced' }>): string {
    const cases = casesOf(node);
    const separator = node.separator === '|' ? 'mline' : (SYMBOLS.get(node.separator) ?? quoted(node.separator));
    const parts = cases
        ? writeTable(cases, ['alignl '])
        : node.parts.map(group).join(node.separator ? ` ${separator} ` : ' ');
    const open = fenceWord(node.open, 'l');
    const close = fenceWord(node.close, 'r');
    // A fence without a word stands as its character, at the size of the text.
    return open && close
        ? `left ${open} ${parts} right ${close}`
        : [node.open && quoted(node.open), parts, node.close && quoted(node.close)].filter(Boolean).join(' ');
}

function writeBrace({ char, position, body }: Extract<MathNode, { kind: 'brace' }>, label: MathRow): string {
    if (char === (position === 'over' ? '⏞' : '⏟')) return `{${group(body)} ${position}brace ${group(label)}}`;
    const side = position === 'over' ? 'csup' : 'csub';
    const braced = `{${group(body)} ${side} ${quoted(char)}}`;
    return label.length > 0 ? `{${braced} ${side} ${group(label)}}` : braced;
}

// A line on each side is a fence of lines. StarMath's one stroke through is level, and stands for the slanted ones.
function writeEnclose({ notation, body }: Extract<MathNode, { kind: 'enclose' }>): string {
    const struck = `${notation.some((line) => line.endsWith('strike')) ? 'overstrike ' : ''}${group(body)}`;
    const [left, right] = [notation.includes('left'), notation.includes('right')];
    const fenced =
        left || right ? `left ${left ? 'lline' : 'none'} ${struck} right ${right ? 'rline' : 'none'}` : struck;
    const lines = `${notation.includes('top') ? 'overline ' : ''}${notation.includes('bottom') ? 'underline ' : ''}`;
    return lines + fenced;
}

// The alignments repeat over the columns. StarMath takes as many cells in every row, so a short table with one long row
// writes far more cells than its tree holds.
function writeTable({ rows }: Extract<MathNode, { kind: 'table' }>, alignments: readonly string[]): string {
    const columns = Math.max(1, ...rows.map((cells) => cells.length));
    if (rows.length * columns > MATH_LIMITS.size)
        throw new MathError(`A table in StarMath holds at most ${MATH_LIMITS.size} cells`);
    const written = rows.map((cells) =>
        Array.from(
            { length: columns },
            (_, column) => alignments[column % alignments.length] + group(cells[column] ?? []),
        ).join(' # '),
    );
    return `matrix {${written.join(' ## ')}}`;
}

function writeNode(node: MathNode): string {
    switch (node.kind) {
        case 'identifier':
        case 'number':
        case 'operator':
            return writeToken(node);
        case 'text':
            return colored(quoted(node.text), node.color);
        case 'space':
            return SPACES[node.width];
        case 'fraction': {
            const [numerator, denominator] = [group(node.numerator), group(node.denominator)];
            if (node.line === 'none') return `{binom ${numerator} ${denominator}}`;
            return `{${numerator} ${node.line === 'bar' ? 'over' : 'wideslash'} ${denominator}}`;
        }
        case 'scripts':
            return group(node.base) + (node.pre ? scripts(node, 'lsub', 'lsup') : scripts(node, '_', '^'));
        case 'radical':
            return node.degree ? `nroot ${group(node.degree)} ${group(node.body)}` : `sqrt ${group(node.body)}`;
        case 'nary': {
            const { operator, limits, body } = node;
            const name = LARGE_OPERATORS.has(operator) ? operator : quoted(operator);
            const [sub, sup] = limits === 'under' ? ['from', 'to'] : ['_', '^'];
            return `{${NARY.get(operator) ?? `oper ${name}`}${scripts(node, sub, sup)} ${group(body)}}`;
        }
        case 'fenced':
            return writeFenced(node);
        case 'function':
            return `{${group(node.name)} ${group(node.body)}}`;
        case 'accent': {
            const word = ACCENT_WORDS.get(node.accent);
            if (!word) return `${group(node.body)} csup ${quoted(ACCENTS.get(node.accent) ?? node.accent)}`;
            const [body] = node.body;
            const isLetter = node.body.length === 1 && 'text' in body && isCluster(body.text);
            return `${isLetter ? word : (WIDE_ACCENTS.get(word) ?? word)} ${group(node.body)}`;
        }
        case 'line':
            return `${node.position}line ${group(node.body)}`;
        case 'brace':
            return writeBrace(node, []);
        case 'limit': {
            const [base] = node.base;
            // The label of a brace stands beyond it.
            if (node.base.length === 1 && base.kind === 'brace' && base.position === node.position)
                return writeBrace(base, node.limit);
            return `${group(node.base)} ${node.position === 'over' ? 'csup' : 'csub'} ${group(node.limit)}`;
        }
        case 'enclose':
            return writeEnclose(node);
        case 'table':
            // Equations align as Word's & marks do: right of the first mark, left of the next, by turns.
            return writeTable(node, node.layout === 'matrix' ? [''] : ['alignr ', 'alignl ']);
    }
}

// As every writer, it refuses a character XML can't hold rather than pass it on, and a table too large once filled.
export function writeStarMath(row: MathRow): string {
    return checkedXml(writeRow(row));
}
