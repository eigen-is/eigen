// A number format both ways. Eigen's is one Excel code, such as 0.00;[Red]-0.00. OpenDocument's is a data style: an
// element for each part of the number, and per section of the code a style of its own, with a condition that picks it.
// Half a format shows a wrong number, so a code or a style with a part the other side lacks, such as native digits or
// a quarter, is no format at all, and the caller counts it.

import type { FormatToken } from '@workspace/formula/format';
import { formatLanguage, formatLanguageNumbers, formatTokens, numberColor } from '@workspace/formula/format';
import { MAX_NUMBER_FORMAT_LENGTH } from '@workspace/lib/sheets/limits';
import { escapeXml, escapeXmlText } from '@workspace/lib/xml';
import type { XmlElement } from '../core/xml';
import type { OdfName } from './odf';
import { odfAttr, odfChild, odfChildren, odfElements, odfName, odfText } from './odf';

// The sections of numbers a code can have, by their count: what each applies to when it states no condition. The last
// needs its condition only when a section for text follows it. One section for all numbers has LibreOffice's.
const ANY_NUMBER = '<=1.7976931348623157E+308';
const CONDITIONS = [[], [ANY_NUMBER], ['>=0', '<0'], ['>0', '<0', '=0']];

// Gives a code's styles under a name: the one a cell names, after a style per other section. None for a code
// OpenDocument can't say.
export function dataStyle(code: string): ((name: string) => string) | undefined {
    const sections = sectionsOf(code);
    const last = sections.length - 1;
    const texts = sections.map((tokens, index) => index === 3 || tokens.some(({ type }) => type === 'TEXT'));
    const styles = sections
        .map((tokens, index) => sectionStyle(tokens, texts[index]))
        .filter((style) => style !== undefined);
    if (last < 0 || last > 3 || texts.slice(0, last).includes(true) || styles.length <= last) return undefined;
    const defaults = CONDITIONS[texts[last] ? last : last + 1] ?? [];
    const stated = sections.map((tokens) => tokens.find(({ type }) => type === 'CONDITION')?.value);
    const conditions = defaults.map((condition, index) => {
        // Past a condition of the code's own, the last section of numbers takes what is left.
        const isRest = index === defaults.length - 1 && stated.some((own) => own !== undefined);
        return stated[index] ?? (isRest ? ANY_NUMBER : condition);
    });
    return (name) => {
        const maps = conditions.slice(0, last).map((condition, index) => {
            const test = escapeXml(`value()${condition?.replace('<>', '!=')}`);
            return `<style:map style:condition="${test}" style:apply-style-name="${name}P${index}"/>`;
        });
        return styles
            .map((style, index) => (index < last ? style(`${name}P${index}`, '') : style(name, maps.join(''))))
            .join('');
    };
}

function sectionsOf(code: string): FormatToken[][] {
    try {
        const sections: FormatToken[][] = [[]];
        for (const token of formatTokens(code))
            if (token.type === 'BREAK') sections.push([]);
            else sections.at(-1)?.push(token);
        return sections;
    } catch {
        return [];
    }
}

// Literal characters, which show as they are.
const LITERALS = new Set([
    ...['STRING', 'ESCAPED', 'SPACE', 'CHAR', 'CURRENCY', 'PAREN', 'MINUS', 'PLUS', 'PERCENT', 'COMMA', 'POINT'],
    'SLASH',
]);

// Collects what one section shows, in order. A style takes one text between two other parts, and a character's blank
// width is a mark on that text.
function partsWriter() {
    const written: string[] = [];
    let text = '';
    let blanks = '';
    const flush = () => {
        const marked = blanks && ` loext:blank-width-char="${escapeXml(blanks)}"`;
        if (text) written.push(`<number:text${marked}>${escapeXmlText(text)}</number:text>`);
        text = '';
        blanks = '';
    };
    const element = (xml: string) => {
        flush();
        written.push(xml);
    };
    return {
        element,
        // False for a token that is no literal, a repeated character or a blank one.
        literal: ({ type, value }: FormatToken): boolean => {
            if (type === 'SKIP') {
                blanks += `${value}${text.length || ''}`;
                text += ' ';
            } else if (type === 'FILL')
                element(`<number:fill-character>${escapeXmlText(value)}</number:fill-character>`);
            else if (LITERALS.has(type)) text += value;
            else return false;
            return true;
        },
        xml: () => {
            flush();
            // A style of no parts shows the bare number, where an empty section shows nothing.
            return written.join('') || '<number:text/>';
        },
    };
}

const isLocale = ({ type, value }: FormatToken) => type === 'LOCALE' && value.startsWith('-');

function sectionStyle(tokens: FormatToken[], isText: boolean): ((name: string, maps: string) => string) | undefined {
    const has = (type: string) => tokens.some((token) => token.type === type);
    // A condition, a color and a language are the style's own, not a part of what it shows.
    const shown = tokens.filter((token) => !['CONDITION', 'COLOR'].includes(token.type) && !isLocale(token));
    const isTime = has('DATETIME') || has('DURATION') || has('AMPM');
    const parts = isTime ? timeXml(shown) : numberXml(shown, !has('PERCENT'));
    if (parts === undefined) return undefined;
    let kind = 'number';
    if (isTime) kind = /<number:(?:day|month|year)/.test(parts) ? 'date' : 'time';
    else if (isText) kind = 'text';
    else if (has('PERCENT')) kind = 'percentage';
    else if (parts.includes('<number:currency-symbol')) kind = 'currency';
    const color = tokens.find(({ type }) => type === 'COLOR')?.value;
    const colorXml = color ? `<style:text-properties fo:color="${numberColor(1, `[${color}]0`)}"/>` : '';
    const attributes = `${languageXml(tokens.find(isLocale)?.value.slice(1))}${has('DURATION') ? ' number:truncate-on-overflow="false"' : ''}`;
    return (name, maps) =>
        `<number:${kind}-style style:name="${name}"${attributes}>${colorXml}${parts}${maps}</number:${kind}-style>`;
}

// The languages whose number is another country's than the one Intl takes for the language alone.
const COUNTRIES = new Map([
    ['ar', 'ar-SA'],
    ['bn', 'bn-IN'],
    ['no', 'nb-NO'],
    ['pt', 'pt-PT'],
]);

function languageXml(locale: string | undefined): string {
    const tag = locale && formatLanguage(locale);
    if (!tag) return '';
    // The country is stated too, as Excel takes no language without one.
    const { language, region } = new Intl.Locale(COUNTRIES.get(tag) ?? tag).maximize();
    return ` number:language="${language}" number:country="${region}"`;
}

const TIME_ELEMENTS = new Map([
    ['d', 'day'],
    ['h', 'hours'],
    ['s', 'seconds'],
    ['y', 'year'],
]);

function timeXml(tokens: FormatToken[]): string | undefined {
    const parts = partsWriter();
    const times = tokens.filter(({ type }) => type === 'DATETIME' || type === 'DURATION');
    let decimals = 0;
    for (const [index, token] of tokens.entries()) {
        const at = times.indexOf(token);
        if (decimals > 0) decimals--;
        else if (token.type === 'AMPM') parts.element('<number:am-pm/>');
        else if (at !== -1) {
            if (/^s/i.test(token.value)) decimals = secondDecimals(tokens.slice(index + 1));
            // Beside an hour or before a second, a short m is a minute.
            const isMinute =
                token.type === 'DURATION' || /^h/i.test(times[at - 1]?.value) || /^s/i.test(times[at + 1]?.value);
            const xml = timeElement(token.value.toLowerCase(), isMinute, decimals - 1);
            if (!xml) return undefined;
            parts.element(xml);
        } else if (!parts.literal(token)) return undefined;
    }
    return parts.xml();
}

// The tokens behind a second that are its decimals, their point counted.
function secondDecimals([point, ...digits]: FormatToken[]): number {
    const count = digits.findIndex(({ type }) => type !== 'ZERO');
    return point?.type === 'POINT' && count !== 0 && digits.length > 0 ? 1 + (count === -1 ? digits.length : count) : 0;
}

function timeElement(code: string, isMinute: boolean, decimals: number): string | undefined {
    const size = code.length;
    const written = (name: string, isLong: boolean, more = '') =>
        `<number:${name}${isLong ? ' number:style="long"' : ''}${more}/>`;
    if (code.startsWith('m') && size > 2) return written('month', size === 4, ' number:textual="true"');
    if (code.startsWith('m')) return written(isMinute ? 'minutes' : 'month', size === 2);
    if (code.startsWith('d') && size > 2) return written('day-of-week', size > 3);
    if (code === 'e') return written('year', true);
    const name = TIME_ELEMENTS.get(code.charAt(0));
    const isLong = size > (name === 'year' ? 2 : 1);
    return name && written(name, isLong, decimals > 0 ? ` number:decimal-places="${decimals}"` : '');
}

// A letter for each token of a number's digits, whose order alone says what they mean. Text among them is an x.
const SHAPES = new Map([
    ['ZERO', '0'],
    ['HASH', '#'],
    ['QMARK', '?'],
    ['POINT', '.'],
    ['GROUP', ','],
    ['SCALE', 's'],
    ['EXP', 'E'],
    ['SLASH', '/'],
    ['DIGIT', '1'],
    ['GENERAL', 'G'],
]);

function numberXml(tokens: FormatToken[], isPlain: boolean): string | undefined {
    const parts = partsWriter();
    const shape = tokens.map(({ type }) => SHAPES.get(type) ?? 'x').join('');
    // From the first digit to the last, with the point of .00 before them and the scale of 0,, behind.
    const match = shape.match(/G|\.?[#0?](?:.*[#0?1])?s*/);
    const start = match?.index ?? -1;
    const digits = match?.[0] ?? '';
    const digitsXml = digits && digitsOf(digits, tokens.slice(start, start + digits.length));
    if (digitsXml === undefined) return undefined;
    // A style holds one currency symbol, beside a plain number.
    let takesSymbol = isPlain && /^$|^<number:number /.test(digitsXml);
    for (const [index, token] of tokens.entries()) {
        if (index === start) parts.element(digitsXml);
        if (index >= start && index < start + digits.length) continue;
        if (token.type === 'TEXT') parts.element('<number:text-content/>');
        else if (token.type === 'LOCALE') {
            const [symbol = '', ...locale] = token.value.split('-');
            const xml = `<number:currency-symbol${languageXml(locale.join('-'))}>${escapeXmlText(symbol)}</number:currency-symbol>`;
            if (takesSymbol) parts.element(xml);
            else parts.literal({ ...token, type: 'STRING', value: symbol });
            takesSymbol = false;
        } else if (!parts.literal(token)) return undefined;
    }
    return parts.xml();
}

// The least digits that show, which is all from the first that isn't a #.
const leastDigits = (digits: string) => digits.replace(/^#+/, '').length;

function digitsOf(shape: string, tokens: FormatToken[]): string | undefined {
    if (shape === 'G') return '<number:number number:min-integer-digits="1"/>';
    const fraction = shape.match(/^(?:([#0?]+)x)?([#0?]+)\/(?:([#0?]+)|[01]+)$/);
    if (fraction) {
        const [, whole, numerator = '', denominator] = fraction;
        const value = tokens.slice(shape.indexOf('/') + 1).map((token) => token.value);
        const integer = whole === undefined ? '' : ` number:min-integer-digits="${leastDigits(whole)}"`;
        const below = denominator
            ? `number:min-denominator-digits="${denominator.length}" number:max-denominator-value="${10 ** denominator.length - 1}"`
            : `number:denominator-value="${value.join('')}"`;
        return `<number:fraction${integer} number:min-numerator-digits="${numerator.length}" ${below}/>`;
    }
    const [match, whole = '', decimals = '', scale = '', exponent] =
        shape.match(/^([#0?,x]*)(?:\.([#0?x]*))?(s*)(?:E([#0?]+))?$/) ?? [];
    if (match === undefined) return undefined;
    const integer = whole.replace(/[,x]/g, '');
    const places = decimals.replaceAll('x', '');
    const least = places.lastIndexOf('0') + 1;
    const attributes = [
        `number:decimal-places="${places.length}" number:min-decimal-places="${least}"`,
        places.length > least && `number:decimal-replacement="${places.endsWith('?') ? ' ' : ''}"`,
        // Digits that may all be blank are none a number must show, which is all that other programs than LibreOffice read.
        `number:min-integer-digits="${integer.includes('0') ? leastDigits(integer) : 0}"`,
        integer.includes('?') &&
            `loext:max-blank-integer-digits="${integer.lastIndexOf('?') - integer.indexOf('?') + 1}"`,
        whole.includes(',') && 'number:grouping="true"',
    ];
    // A text among the digits stands at their place from the point: 1 is before the last whole digit, 0 before the point
    // and -1 before the first decimal.
    let place = integer.length;
    let texts = '';
    for (const [at, letter] of [...`${whole}.${decimals}`].entries()) {
        if (letter === 'x') {
            const { type, value } = tokens[at];
            if (type !== 'LOCALE' && !LITERALS.has(type)) return undefined;
            const text = type === 'LOCALE' ? value.split('-')[0] : value;
            texts += `<number:embedded-text number:position="${place}">${escapeXmlText(text)}</number:embedded-text>`;
        } else if (letter !== ',') place--;
    }
    if (exponent !== undefined) {
        // A group or a scale among a scientific number's digits has no place in its element.
        if (whole.includes(',') || scale) return undefined;
        const exponentXml = `number:min-exponent-digits="${exponent.length}" number:exponent-interval="${Math.max(1, integer.length)}" number:forced-exponent-sign="true"`;
        return `<number:scientific-number ${attributes.filter(Boolean).join(' ')} ${exponentXml}>${texts}</number:scientific-number>`;
    }
    if (scale)
        attributes.push(
            `number:display-factor="${
                1000 **
                tokens
                    .filter(({ type }) => type === 'SCALE')
                    .map(({ raw }) => raw)
                    .join('').length
            }"`,
        );
    return `<number:number ${attributes.filter(Boolean).join(' ')}>${texts}</number:number>`;
}

// The code of a data style. `named` finds the styles its conditions pick. None for a style with a part no code has, or
// longer than a code may be.
export function numberFormat(
    style: XmlElement,
    named: (name: string | undefined) => XmlElement | undefined,
): string | undefined {
    const picked = odfChildren(style, 'style:map').flatMap((map) => {
        const test = odfAttr(map, 'style:condition');
        const [, operator, value] = test?.match(MAP_CONDITION) ?? [];
        const target = named(odfAttr(map, 'style:apply-style-name'));
        return operator && target ? [{ condition: `${operator.replace('!=', '<>')}${value}`, section: target }] : [];
    });
    const isText = odfName(style) === 'number:text-style';
    // A code has three sections for numbers.
    const numbers = [...picked, ...(isText ? [] : [{ condition: '', section: style }])].slice(0, 3);
    const defaults = CONDITIONS[numbers.length] ?? [];
    const isDefault = numbers.every(({ condition }, index) => condition === '' || condition === defaults[index]);
    const sections = numbers.map(({ condition, section }, index) => {
        const read = sectionCode(section);
        // Excel writes the zero of its accounting formats, "-"??, as two digits that always show.
        const code =
            index === 2
                ? read?.replace(/-(00+)(?! *[.0#?])/, (_, zeros: string) => `-${'?'.repeat(zeros.length)}`)
                : read;
        // The section that takes what the others leave states no condition. An empty one hides its numbers only once
        // it is quoted.
        const isStated = !isDefault && condition !== '' && condition !== ANY_NUMBER;
        return isStated && code !== undefined ? `[${condition}]${code || '""'}` : code;
    });
    if (isText) sections.push(sectionCode(style));
    if (sections.includes(undefined)) return undefined;
    // A style of one empty section hides the number, which an empty code would not.
    const code = sections.join(';') || '""';
    return code.length > MAX_NUMBER_FORMAT_LENGTH ? undefined : code;
}

const MAP_CONDITION = /^\s*value\(\)\s*(<=|>=|!=|<|>|=)\s*(-?[\d.]{1,20}(?:[eE][+-]?\d{1,3})?)\s*$/;

const COLOR_NAMES = new Map(
    ['Black', 'Blue', 'Cyan', 'Green', 'Magenta', 'Red', 'White', 'Yellow'].map((name) => [
        numberColor(1, `[${name}]0`),
        name,
    ]),
);

// A count of digits or decimals, cut off far above what a number shows, so a hostile one makes no long code.
function digitCount(element: XmlElement, attribute: OdfName): number | undefined {
    const value = odfAttr(element, attribute) ?? '';
    return /^\d+$/.test(value) ? Math.min(Number(value), 100) : undefined;
}

function sectionCode(style: XmlElement): string | undefined {
    const kind = odfName(style);
    const isTime = kind === 'number:date-style' || kind === 'number:time-style';
    const properties = odfChild(style, 'style:text-properties');
    const color = COLOR_NAMES.get(properties && odfAttr(properties, 'fo:color')?.toLowerCase());
    const locale = localeOf(style);
    let code = '';
    let isElapsed = odfAttr(style, 'number:truncate-on-overflow') === 'false';
    for (const part of odfElements(style)) {
        const name = odfName(part);
        if (name === 'style:text-properties' || name === 'style:map') continue;
        if (name === 'number:text') code += textCode(part, kind);
        else if (name === 'number:fill-character') code += `*${odfText(part).charAt(0) || ' '}`;
        else if (name === 'number:text-content') code += '@';
        else if (name === 'number:currency-symbol') code += currencyCode(part);
        else {
            const shown = isTime ? timeCode(part, name) : digitsCode(part, name);
            if (shown === undefined) return undefined;
            // Only the first of the hours, minutes and seconds counts past its own end.
            const isCounted = isElapsed && /^[hms]/.test(shown);
            code += isCounted ? shown.replace(/^[hms]+/, '[$&]') : shown;
            isElapsed &&= !isCounted;
        }
        if (code.length > MAX_NUMBER_FORMAT_LENGTH) return undefined;
    }
    // A currency's own language already says how its number shows.
    const isLocal = locale !== undefined && locale !== AMERICAN && !/\[\$[^\]]+-/.test(code);
    return `${color ? `[${color}]` : ''}${isLocal ? `[$-${locale}]` : ''}${code}`;
}

// The number of American English, which a format without a language shows.
const AMERICAN = '409';

// The same for every file, so found once.
let languageNumber: ReturnType<typeof formatLanguageNumbers> | undefined;

// The language an element states, as the number a code names it by.
function localeOf(element: XmlElement): string | undefined {
    const language = odfAttr(element, 'number:language') ?? '';
    const country = odfAttr(element, 'number:country') ?? '';
    if (!/^[A-Za-z]{2,3}$/.test(language)) return undefined;
    languageNumber ??= formatLanguageNumbers();
    return languageNumber(/^[A-Za-z]{2}$/.test(country) ? `${language}-${country}` : language);
}

// The short and the long code of each part of a date or a time. Eigen writes a month with M and a minute with m.
const TIME_CODES = new Map([
    ['number:day', ['d', 'dd']],
    ['number:day-of-week', ['ddd', 'dddd']],
    ['number:month', ['M', 'MM']],
    ['number:year', ['yy', 'yyyy']],
    ['number:hours', ['h', 'hh']],
    ['number:minutes', ['m', 'mm']],
    ['number:seconds', ['s', 'ss']],
    ['number:am-pm', ['AM/PM', 'AM/PM']],
]);

function timeCode(part: XmlElement, name: string | undefined): string | undefined {
    const [short, long] = TIME_CODES.get(name ?? '') ?? [];
    const code = odfAttr(part, 'number:style') === 'long' ? long : short;
    if (code === undefined || (odfAttr(part, 'number:calendar') ?? 'gregorian') !== 'gregorian') return undefined;
    if (name === 'number:month' && odfAttr(part, 'number:textual') === 'true') return `MM${code}`;
    const decimals = digitCount(part, 'number:decimal-places');
    return decimals ? `${code}.${'0'.repeat(decimals)}` : code;
}

// Quotes what a code would read as more than itself. In a date its separators stand bare too.
function literalCode(text: string, isTime = false): string {
    return text.replace(isTime ? /[^ :/,-]+/g : /[^ ()+$€£¥-]+/g, (run) =>
        run
            .split('"')
            .map((quoted) => quoted && `"${quoted}"`)
            .join('\\"'),
    );
}

function textCode(part: XmlElement, kind: string | undefined): string {
    // A longer one makes no code, and quoting it costs more than reading it.
    const text = odfText(part).slice(0, MAX_NUMBER_FORMAT_LENGTH + 1);
    const isTime = kind === 'number:date-style' || kind === 'number:time-style';
    const literal = (from: number, to: number) =>
        kind === 'number:percentage-style'
            ? text
                  .slice(from, to)
                  .split('%')
                  .map((piece) => literalCode(piece))
                  .join('%')
            : literalCode(text.slice(from, to), isTime);
    let code = '';
    let from = 0;
    // Each character whose width is left blank, with its place in the text unless that is the first.
    for (const [, blank, place] of (odfAttr(part, 'loext:blank-width-char') ?? '').matchAll(/(\D)(\d*)/g)) {
        const at = Number(place);
        if (at < from || at >= text.length) continue;
        code += `${literal(from, at)}_${blank}`;
        from = at + 1;
    }
    return code + literal(from, text.length);
}

function currencyCode(part: XmlElement): string {
    // LibreOffice leaves out the symbol of the file's own language.
    const symbol = odfText(part).replace(/[-\]]/g, '') || '$';
    const locale = localeOf(part);
    if (!locale && /^[$€£¥]$/.test(symbol)) return symbol;
    return `[$${symbol}${locale ? `-${locale}` : ''}]`;
}

function digitsCode(part: XmlElement, name: string | undefined): string | undefined {
    if (name === 'number:boolean') return 'General';
    if (name === 'number:fraction') return fractionCode(part);
    if (name !== 'number:number' && name !== 'number:scientific-number') return undefined;
    const places = digitCount(part, 'number:decimal-places');
    const blanks = digitCount(part, 'loext:max-blank-integer-digits') ?? 0;
    const least = Math.max(digitCount(part, 'number:min-integer-digits') ?? 0, blanks);
    const isGrouped = odfAttr(part, 'number:grouping') === 'true';
    // The texts by their place from the point. A writer may state several for one place, which stand in order.
    const texts = new Map<number, string>();
    for (const text of odfChildren(part, 'number:embedded-text')) {
        const position = Number(odfAttr(text, 'number:position')?.match(/^-?\d{1,2}$/)?.[0] ?? 0);
        texts.set(position, (texts.get(position) ?? '') + literalCode(odfText(text)));
    }
    if (name === 'number:number' && places === undefined && least <= 1 && !isGrouped && texts.size === 0)
        return 'General';
    const interval = digitCount(part, 'number:exponent-interval') ?? 1;
    const size = Math.max(least, isGrouped ? 4 : interval, ...[...texts.keys()].map((position) => position + 1));
    const shown = least - blanks;
    let code = '';
    for (let left = size; left > 0; left--) {
        if (left < size) code += texts.get(left) ?? '';
        if (left > least) code += '#';
        else code += left > shown ? '?' : '0';
        if (isGrouped && left > 1 && left % 3 === 1) code += ',';
    }
    if (places) {
        const open = odfAttr(part, 'number:decimal-replacement');
        const isOpen = open === '' || open === ' ';
        const kept = Math.min(digitCount(part, 'number:min-decimal-places') ?? (isOpen ? 0 : places), places);
        code += `${texts.get(0) ?? ''}.`;
        for (let at = 1; at <= places; at++)
            code += (texts.get(-at) ?? '') + (at <= kept ? '0' : open === ' ' ? '?' : '#');
    }
    const thousands = Math.round(Math.log10(Number(odfAttr(part, 'number:display-factor') ?? 1)) / 3);
    if (thousands > 0 && thousands < 10) code += ','.repeat(thousands);
    code += texts.get(places ? -places - 1 : 0) ?? '';
    if (name === 'number:number') return code;
    const sign = odfAttr(part, 'number:forced-exponent-sign') === 'false' ? '-' : '+';
    return `${code}E${sign}${'0'.repeat(digitCount(part, 'number:min-exponent-digits') ?? 1)}`;
}

function fractionCode(part: XmlElement): string {
    const least = digitCount(part, 'number:min-integer-digits');
    const whole = least === undefined ? '' : `${'0'.repeat(least) || '#'} `;
    const value = odfAttr(part, 'number:denominator-value') ?? '';
    const denominator = /^\d{1,9}$/.test(value)
        ? value
        : '?'.repeat(digitCount(part, 'number:min-denominator-digits') || 1);
    return `${whole}${'?'.repeat(digitCount(part, 'number:min-numerator-digits') || 1)}/${denominator}`;
}
