import { describe, expect, spyOn, test } from 'bun:test';
import { numberDisplay } from '@workspace/formula/format';
import { countCalls } from '@workspace/lib/test/count-calls';
import * as xml from '../../lib/core/xml';
import { parseXml, xmlElements } from '../../lib/core/xml';
import { dataStyle, numberFormat } from '../../lib/odf/data-styles';
import { namespaceDeclarations, odfAttr } from '../../lib/odf/odf';
import { present } from '../wait-test-helpers';

// The code each of the styles gives, with the others to pick from.
function codesOf(styles: string): (string | undefined)[] {
    const root = present(
        parseXml(`<r${namespaceDeclarations(['fo', 'loext', 'number', 'style'])}>${styles}</r>`),
        'xml',
    );
    const elements = xmlElements(root);
    const byName = new Map(elements.map((element) => [odfAttr(element, 'style:name'), element]));
    return elements.map((element) => numberFormat(element, (name) => byName.get(name)));
}

const codeOf = (styles: string) => codesOf(styles).at(-1);

const written = (code: string) => present(dataStyle(code), `a style for ${code}`)('N');
const number = (attributes: string, content = '') =>
    `<number:number-style style:name="N"><number:number ${attributes}/>${content}</number:number-style>`;

describe('a code and its style', () => {
    test.each([
        'General',
        '0',
        '#',
        '0.00',
        '#,##0.00',
        '0.0#',
        '0.0?',
        '??',
        '??.??',
        '?,???',
        '??0',
        '?,??0',
        '00,000',
        '0.00%',
        '0 %',
        '0.00E+00',
        '##0.0E+0',
        '# ?/?',
        '# ??/16',
        '0,,"M"',
        '000-00-0000',
        '(000) 000-0000',
        '0 "m".00',
        '#,##0"k".0#"x"#',
        '0."a"0 0',
        '0"a".0"b"0E+00',
        '$#,##0.00',
        '0.00 €',
        '[$€-407] #,##0',
        '[$USD] 0',
        '"<&>"0',
        '0.00;[Red]-0.00',
        '#,##0;(#,##0);"nil"',
        '0;;',
        ';;;',
        '0;-0;0;"t:"@',
        '0;@',
        '@',
        '[>=100]0;0.0',
        '[>=1000000]0.0,,"M";[>=1000]0.0,"K";0',
        '[<100]0;0.0;@',
        '[<0]"";0%',
        '_(* #,##0_);_(* (#,##0);_(* -??_);_(@_)',
        'yyyy-MM-dd',
        'd MMMM yy',
        'dddd, MMM d',
        'M/d/yyyy h:mm:ss.00 AM/PM',
        '[$-40C]d MMMM yyyy',
        'mm:ss',
        '[h]:mm:ss',
        '[mm]:ss',
        'd-M-yyyy;@',
    ])('%s comes back as it was', (code) => {
        expect(codeOf(written(code))).toBe(code);
    });

    test.each([
        ['a month and a minute by their neighbors', 'mm/dd hh:mm', 'MM/dd hh:mm'],
        ['a language’s tag', '[$-fr-FR]d', '[$-40C]d'],
        ['a condition a code has by itself', '[>0]0;[<0]-0;"x"', '0;-0;"x"'],
        ['a year with an e', 'e', 'yyyy'],
    ])('%s is known', (_name, code, back) => {
        expect(codeOf(written(code))).toBe(back);
    });

    test.each([
        ['413', 'nl', 'NL'],
        ['809', 'en', 'GB'],
        ['807', 'de', 'CH'],
        ['816', 'pt', 'PT'],
        ['416', 'pt', 'BR'],
        ['414', 'nb', 'NO'],
        ['401', 'ar', 'SA'],
    ])('the language %s is %s in %s', (number, language, country) => {
        const code = `[$-${number}]d MMMM`;
        expect(written(code)).toContain(` number:language="${language}" number:country="${country}"`);
        expect(codeOf(written(code))).toBe(code);
    });

    test('a value shows alike whatever the code spells differently', () => {
        const codes = [
            '"a"0\\x',
            '-0',
            '+0;-0;0',
            '### ### ##0',
            '.00',
            '"nr. "0" of "0',
            '0[$€].00',
            'yyyy"年"m"月"d"日"',
            '0*-',
            '0"%"',
        ];
        for (const code of codes)
            for (const value of [45000.25, -3.375, 0, 'text'])
                expect(numberDisplay(value, codeOf(written(code)))).toBe(numberDisplay(value, code));
    });

    test('each section is a style of its own, picked by a condition', () => {
        expect(written('0;[Red]"<"0')).toBe(
            '<number:number-style style:name="NP0"><number:number number:decimal-places="0" number:min-decimal-places="0" number:min-integer-digits="1"></number:number></number:number-style>' +
                '<number:number-style style:name="N"><style:text-properties fo:color="#ff0000"/><number:text>&lt;</number:text><number:number number:decimal-places="0" number:min-decimal-places="0" number:min-integer-digits="1"></number:number><style:map style:condition="value()&gt;=0" style:apply-style-name="NP0"/></number:number-style>',
        );
    });

    test('digits that may all stay blank count none that must show, for a program that knows no blanks', () => {
        expect(written('"-"??')).toContain('number:min-integer-digits="0" loext:max-blank-integer-digits="2"');
        expect(written('??0')).toContain('number:min-integer-digits="3" loext:max-blank-integer-digits="2"');
    });

    test.each(['[DBNum1]0', 'B1yyyy', '0;0;0;0;0', '@;0', '"open', '[Red', '0_).00', 'aaa'])(
        'no style says %p, so there is none',
        (code) => {
            expect(dataStyle(code)).toBeUndefined();
        },
    );
});

describe('a style as other programs write it', () => {
    test('a number with no decimals named is General', () => {
        expect(codeOf(number('number:min-integer-digits="1"'))).toBe('General');
    });

    test.each([
        ['before the point', 2, 0, '0a.00'],
        ['behind a number without one', 0, 0, '0a'],
        ['before the second decimal', 2, -2, '0.0a0'],
    ])('a text stands %s by its place', (_name, decimals, place, code) => {
        const text = `<number:embedded-text number:position="${place}">a</number:embedded-text>`;
        const digits = `number:decimal-places="${decimals}" number:min-integer-digits="1"`;
        const style = `<number:number-style style:name="N"><number:number ${digits}>${text}</number:number></number:number-style>`;
        expect(numberDisplay(1.25, codeOf(style))).toBe(numberDisplay(1.25, code.replace('a', '"a"')));
    });

    test.each([
        [0, 2, '??'],
        [1, 2, '??'],
        [2, 2, '??'],
        [3, 2, '??0'],
    ])('at least %d digits and at most %d blanks are %s, as LibreOffice reads them', (least, blanks, code) => {
        const digits = `number:decimal-places="0" number:min-integer-digits="${least}"`;
        expect(codeOf(number(`${digits} loext:max-blank-integer-digits="${blanks}"`))).toBe(code);
    });

    test('decimals that are left open need no least count', () => {
        expect(codeOf(number('number:decimal-places="2" number:decimal-replacement=""'))).toBe('#.##');
    });

    test('the zero of an Excel accounting format is a dash, not a dash and two zeros', () => {
        const dash =
            '<number:text>-</number:text><number:number number:decimal-places="0" number:min-integer-digits="2"/>';
        const part = (name: string, body: string) =>
            `<number:number-style style:name="${name}">${body}</number:number-style>`;
        const map = (condition: string, name: string) =>
            `<style:map style:condition="value()${condition}" style:apply-style-name="${name}"/>`;
        const styles = part('A', '<number:number number:decimal-places="0"/>') + part('B', dash);
        const codeWith = (zero: string) =>
            codeOf(
                `${styles}${part('Z', zero)}${part('N', dash + map('&gt;0', 'A') + map('&lt;0', 'B') + map('=0', 'Z'))}`,
            );
        expect(codeOf(`${styles}${part('N', dash + map('&gt;0', 'A') + map('&lt;0', 'B'))}`)).toBe('#;-00;-??');
        // As Excel writes it, and with a decimal, which shows digits of the number.
        const zero = (places: number) =>
            `<number:text> -</number:text><number:number number:decimal-places="${places}" number:min-integer-digits="2"><number:embedded-text number:position="0"> </number:embedded-text></number:number>`;
        expect(codeWith(zero(0))).toBe('#;-00; -?? ');
        expect(codeWith(zero(1))).toBe('#;-00; -00 .0');
    });

    test('Excel’s third section without a digit is a style for text, whose conditions all count', () => {
        const part = (name: string, body: string) =>
            `<number:number-style style:name="${name}">${body}</number:number-style>`;
        const styles =
            part('A', '<number:number number:min-integer-digits="1" number:decimal-places="0"/>') +
            part('B', '<number:number number:min-integer-digits="1" number:decimal-places="1"/>');
        const maps = ['&gt;0.5', '&lt;-0.5'].map(
            (condition, index) =>
                `<style:map style:condition="value()${condition}" style:apply-style-name="${'AB'[index]}"/>`,
        );
        const text = `<number:text-style style:name="N"><number:text>-</number:text>${maps.join('')}</number:text-style>`;
        expect(codeOf(`${styles}${text}`)).toBe('[>0.5]0;[<-0.5]0.0;-');
    });

    test('a currency that names the language of the format names it once', () => {
        const euro = (language: string) =>
            `<number:currency-style style:name="N" number:language="nl" number:country="NL"><number:currency-symbol ${language}>€</number:currency-symbol><number:text> </number:text><number:number number:decimal-places="2" number:min-decimal-places="2" number:min-integer-digits="1"/></number:currency-style>`;
        expect(codeOf(euro('number:language="nl" number:country="NL"'))).toBe('[$€-413] 0.00');
    });

    test('a language no format can name is left out', () => {
        const inLanguage = (language: string, country: string) =>
            codeOf(
                `<number:date-style style:name="N" number:language="${language}" number:country="${country}"><number:day/></number:date-style>`,
            );
        expect(inLanguage('fr', 'FR')).toBe('[$-40C]d');
        expect(inLanguage('en', 'US')).toBe('d');
        expect(inLanguage('ga', 'IE')).toBe('d');
    });

    test('a style that hides its number is no empty code', () => {
        expect(codeOf('<number:number-style style:name="N"><number:text/></number:number-style>')).toBe('""');
    });

    test.each([
        ['a quarter', '<number:date-style style:name="N"><number:quarter/></number:date-style>'],
        [
            'another calendar',
            '<number:date-style style:name="N"><number:year number:calendar="hijri"/></number:date-style>',
        ],
        ['an element nobody knows', '<number:number-style style:name="N"><number:roman/></number:number-style>'],
    ])('%s has no code', (_name, style) => {
        expect(codeOf(style)).toBeUndefined();
    });

    test('a style that picks itself, or one that is not there, still ends', () => {
        const map = (name: string) => `<style:map style:condition="value()&gt;=0" style:apply-style-name="${name}"/>`;
        expect(codeOf(number('number:decimal-places="1"', map('N') + map('gone')))).toBe('#.0;#.0');
    });

    test('a count past any number makes no long code', () => {
        const huge = number(
            'number:decimal-places="999999999" number:min-integer-digits="999999999" number:grouping="true"',
        );
        expect(present(codeOf(huge), 'a code').length).toBeLessThan(300);
    });

    test('a style many others pick is read no further than a code may go', async () => {
        const texts = (name: string, count: number) =>
            `<number:number-style style:name="${name}">${'<number:text>a</number:text>'.repeat(count)}</number:number-style>`;
        const picking = (target: string) =>
            number('', `<style:map style:condition="value()&gt;0" style:apply-style-name="${target}"/>`).repeat(100);
        const styles = texts('Short', 50) + texts('Long', 5000) + picking('Short') + picking('Long');
        let codes: (string | undefined)[] = [];
        // About 50 texts of the short one and 86 of the long one, for each style that picks it, and 500,000 read whole.
        const read = await countCalls(
            15_000,
            (count) => count(spyOn(xml, 'xmlText')),
            () => {
                codes = codesOf(styles);
            },
        );
        expect(read).toBeLessThanOrEqual(15_000);
        expect(codes.slice(1, 3)).toEqual([undefined, `[>0]${'"a"'.repeat(50)};General`]);
        expect(codes.at(-1)).toBeUndefined();
    });
});
