import { describe, expect, test } from 'bun:test';
import { SHEET_DEFAULT_DIGIT_WIDTH } from '@workspace/lib/sheets';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { openZip } from '../../../../lib/core/zip';
import type { CountedWarningCode } from '../../../../lib/document/transform/protocol';
import { styleRegistry } from '../../../../lib/export/sheets/xlsx/styles';
import { defaultFontDigitWidth, readLooks } from '../../../../lib/import/sheets/xlsx/styles';
import { parseOoxml } from '../../../../lib/ooxml/ooxml';
import { bookOf } from '../../../fixtures/sheets-book';
import { exportXlsx } from '../../../fixtures/xlsx';
import { present } from '../../../wait-test-helpers';

function registryOf() {
    const lost: CountedWarningCode[] = [];
    return { styles: styleRegistry((code) => lost.push(code)), lost };
}

function styleSheet(xml: string) {
    return present(parseOoxml(xml), 'the styleSheet');
}

describe('the style registry', () => {
    // The canvas draws a legacy string size as its number and holds every size to Excel's 1 to 409 points, so the
    // file says the size the canvas drew.
    test('a font size is read as the canvas reads it, and one that is no number is the default', () => {
        const { styles } = registryOf();
        for (const fs of [1e308, -5, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 409, 11.5]) styles.xf({ fs });
        styles.xf(JSON.parse('{"fs":"14"}'));
        const sizes = [...styles.xml().matchAll(/<sz val="([^"]*)"\/>/g)].map((match) => match[1]);
        expect(sizes).toEqual(['10', '409', '1', '11.5', '14']);
    });

    test('a size Excel holds, its largest or one between half points, is written whole', () => {
        const bytes = exportXlsx(
            bookOf({
                cells: { A1: 'big', A2: 'quarter' },
                looks: [
                    ['A1', { fs: 409 }],
                    ['A2', { fs: 10.25 }],
                ],
            }),
        );
        const xml = new TextDecoder().decode(openZip(bytes).read('xl/styles.xml'));
        const sizes = [...xml.matchAll(/<sz val="([^"]*)"\/>/g)].map((match) => match[1]);
        expect(sizes).toEqual(['10', '409', '10.25']);
    });

    test("Inter at the sheet's default size is the first font, so a column width counts its digit", () => {
        const { styles } = registryOf();
        const xml = styles.xml();
        expect(xml.match(/<fonts\b[^>]*>(<font>.*?<\/font>)/)?.[1]).toBe(
            '<font><sz val="10"/><name val="Inter"/><family val="2"/></font>',
        );
        expect(xml).toContain(
            '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>',
        );
        expect(defaultFontDigitWidth(styleSheet(xml))).toBe(SHEET_DEFAULT_DIGIT_WIDTH);
    });

    test('a cell without a look of its own is the default format; one look is one format however many cells hold it', () => {
        const { styles } = registryOf();
        expect(styles.xf({})).toBe(0);
        expect(styles.xf({ fa: 'General' })).toBe(0);
        const bold: CellAttrs = { bl: 1 };
        expect(styles.xf(bold)).toBe(1);
        expect(styles.xf({ bl: 1 })).toBe(1);
        expect(styles.xf({ bl: 1, bdl: { style: 1, color: '#000000' } })).toBe(2);
        expect(styles.xml()).toContain('<cellXfs count="3">');
    });

    test('each look reads back as written: font, fill, alignment, rotation, borders and the diagonal', () => {
        const { styles } = registryOf();
        const cells: CellAttrs[] = [
            { bl: 1, it: 1, un: 1, cl: 1, fs: 14, ff: 'Georgia', fc: '#FF0000' },
            { bg: 'rgb(0, 128, 255)', ht: 0, vt: 0, tb: '2' },
            { rt: 45, ht: 2, vt: 1 },
            { rt: -45 },
            { rt: 'vertical' },
        ];
        const ids = cells.map((cell) => styles.xf(cell));
        const bordered = styles.xf({
            bdl: { style: 8, color: '#FF0000' },
            bdt: { style: 1, color: '#000' },
            bdd: { style: 2, color: '#00FF00' },
        });
        const looks = readLooks(styleSheet(styles.xml()), []);
        // The import gives every cell of a format its font whole.
        const font = { fs: 10, ff: 'Inter' };
        expect(looks[ids[0]].attrs).toEqual({
            bl: 1,
            it: 1,
            un: 1,
            cl: 1,
            fs: 14,
            fc: '#FF0000',
            ff: 'Source Serif 4',
        });
        expect(looks[ids[1]].attrs).toEqual({ ...font, bg: '#0080FF', ht: 0, vt: 0, tb: '2' });
        expect(looks[ids[2]].attrs).toEqual({ ...font, rt: 45, ht: 2, vt: 1 });
        expect(looks[ids[3]].attrs).toEqual({ ...font, rt: -45 });
        expect(looks[ids[4]].attrs).toEqual({ ...font, rt: 'vertical' });
        expect(looks[bordered].attrs).toMatchObject({
            bdl: { style: 8, color: '#FF0000' },
            bdt: { style: 1, color: '#000000' },
            bdd: { style: 2, color: '#00FF00' },
        });
    });

    test("a color Office can't hold paints nothing", () => {
        const { styles } = registryOf();
        expect(styles.xf({ fc: 'red', bg: 'rgba(0, 0, 0, 0)' })).toBe(0);
    });

    test("number formats: General is the default, Excel's locale-free built-ins by id, the rest from 164 in Excel's case", () => {
        const { styles } = registryOf();
        const format = (fa: string) => styles.xf({ fa });
        const ids = [
            format('General'),
            format('0.00%'),
            format('#,##0.00'),
            format('@'),
            format('M/d/yyyy'),
            format('yyyy-MM-dd hh:mm:ss'),
            format('[$€]#,##0.00'),
            format('h:mm AM/PM "Mon" \\M [Magenta]0'),
            format('mm-dd-yy'),
        ];
        const xml = styles.xml();
        expect(xml).toContain('<numFmt numFmtId="164" formatCode="m/d/yyyy"/>');
        expect(xml).toContain('<numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/>');
        expect(xml).toContain('<numFmt numFmtId="166" formatCode="[$€]#,##0.00"/>');
        expect(xml).toContain('<numFmt numFmtId="167" formatCode="h:mm AM/PM &quot;Mon&quot; \\M [Magenta]0"/>');
        // A short date's built-in id shows in the reader's locale, so it is written as a code of its own.
        expect(xml).toContain('<numFmt numFmtId="168" formatCode="mm-dd-yy"/>');
        const looks = readLooks(styleSheet(xml), []);
        expect(ids[0]).toBe(0);
        // Each comes back in Eigen's convention, month as M; one numfmt can't parse is kept, drawn as General.
        expect(ids.slice(1).map((id) => looks[id].attrs.fa)).toEqual([
            '0.00%',
            '#,##0.00',
            '@',
            'M/d/yyyy',
            'yyyy-MM-dd hh:mm:ss',
            '[$€]#,##0.00',
            'h:mm AM/PM "Mon" \\M [Magenta]0',
            'MM-dd-yy',
        ]);
        expect(looks[ids[7]].isDate).toBe(false);
        expect(xml).toMatch(/<xf numFmtId="10" /);
        expect(xml).toMatch(/<xf numFmtId="4" /);
        expect(xml).toMatch(/<xf numFmtId="49" /);
    });

    test("past Excel's 255 characters a format is General, counted", () => {
        const { styles, lost } = registryOf();
        expect(styles.xf({ fa: `0.${'0'.repeat(300)}` })).toBe(0);
        expect(lost).toEqual(['number-formats-dropped']);
    });

    test("past Excel's 64,000 cell formats a cell keeps the default, counted", () => {
        const { styles, lost } = registryOf();
        const hex = (index: number) => `#${index.toString(16).padStart(6, '0')}`;
        for (let index = 0; index < 64_002; index++) styles.xf({ bg: hex(index) });
        expect(styles.xf({ bg: hex(1) })).toBe(2);
        expect(styles.xf({ bg: hex(64_100) })).toBe(0);
        expect(lost).toEqual(Array(4).fill('cell-formats-dropped'));
        expect(styles.xml()).toContain('<cellXfs count="64000">');
    });

    test("a conditional format's look is a dxf, interned: its font's b, i, strike, u and color, and its fill", () => {
        const { styles } = registryOf();
        expect(styles.dxf({ fc: '#AA0000', bg: '#00FF00' })).toBe(0);
        expect(styles.dxf({ bg: '#00FF00' })).toBe(1);
        expect(styles.dxf({ fc: 'rgb(170, 0, 0)', bg: '#0f0' })).toBe(0);
        expect(styles.dxf({ bl: 1, it: 1, un: 1, cl: 1 })).toBe(2);
        const fill = (rgb: string) =>
            `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor rgb="${rgb}"/></patternFill></fill>`;
        expect(styles.xml().match(/<dxfs .*<\/dxfs>/)?.[0]).toBe(
            '<dxfs count="3">' +
                `<dxf><font><color rgb="FFAA0000"/></font>${fill('FF00FF00')}</dxf>` +
                `<dxf>${fill('FF00FF00')}</dxf>` +
                '<dxf><font><b/><i/><strike/><u/></font></dxf>' +
                '</dxfs>',
        );
    });

    test('the parts come in the order CT_Stylesheet sets', () => {
        const { styles } = registryOf();
        styles.xf({ fa: '0.0000' });
        const names = [
            ...styles.xml().matchAll(/<(numFmts|fonts|fills|borders|cellStyleXfs|cellXfs|cellStyles|dxfs)\b/g),
        ];
        expect(names.map(([, name]) => name)).toEqual([
            'numFmts',
            'fonts',
            'fills',
            'borders',
            'cellStyleXfs',
            'cellXfs',
            'cellStyles',
            'dxfs',
        ]);
    });
});
