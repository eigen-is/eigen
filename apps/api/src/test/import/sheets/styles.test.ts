import { describe, expect, test } from 'bun:test';
import { bundledFont } from '@workspace/lib/constants/fonts';
import { ApiError } from '../../../lib/core/errors';
import { fontLook, readLooks, themePalette } from '../../../lib/import/sheets/styles';
import { A_NS, parseOoxml } from '../../../lib/ooxml/ooxml';
import { OFFICE_COLORS, SML } from '../../fixtures/xlsx';

// What a cell takes from its xf: one look per xf, resolved once.

const PALETTE = themePalette(
    parseOoxml(
        `<a:theme xmlns:a="${A_NS}"><a:themeElements><a:clrScheme name="Office">${OFFICE_COLORS}</a:clrScheme></a:themeElements></a:theme>`,
    ) ?? undefined,
);

const looks = (inner: string) =>
    readLooks(parseOoxml(`<styleSheet xmlns="${SML}">${inner}</styleSheet>`) ?? undefined, PALETTE);
const xfs = (...xf: string[]) => `<cellXfs>${xf.join('')}</cellXfs>`;
const font = (inner: string) => `<fonts><font/><font>${inner}</font></fonts>`;

describe('the theme palette', () => {
    test("lists SpreadsheetML's order, light before dark, from srgbClr or a system color's last value", () => {
        expect(PALETTE.slice(0, 5)).toEqual(['#FFFFFF', '#000000', '#E7E6E6', '#44546A', '#4472C4']);
        expect(PALETTE).toHaveLength(12);
    });

    test('is empty without a theme, so a theme color resolves to none', () => {
        expect(themePalette(undefined)).toEqual([]);
        expect(
            readLooks(
                parseOoxml(
                    `<styleSheet xmlns="${SML}">${font('<color theme="4"/>')}${xfs('<xf/>', '<xf fontId="1"/>')}</styleSheet>`,
                ) ?? undefined,
                [],
            )[1].attrs.fc,
        ).toBeUndefined();
    });
});

describe('a number format', () => {
    test('a built-in id reads as its code, and a date code is a date', () => {
        const [, date, percent] = looks(xfs('<xf/>', '<xf numFmtId="14"/>', '<xf numFmtId="9"/>'));
        expect(date).toMatchObject({ attrs: { fa: 'MM-dd-yy' }, isDate: true });
        expect(percent).toMatchObject({ attrs: { fa: '0%' }, isDate: false });
    });

    test("a custom code is kept as written, its escapes too, and wins over a built-in id's", () => {
        const [, escaped, hours] = looks(
            `<numFmts><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="2" formatCode="0\\h"/></numFmts>${xfs('<xf/>', '<xf numFmtId="164"/>', '<xf numFmtId="2"/>')}`,
        );
        expect(escaped).toMatchObject({ attrs: { fa: 'yyyy\\-MM\\-dd' }, isDate: true });
        // An escaped letter is a literal, not a date token.
        expect(hours).toMatchObject({ attrs: { fa: '0\\h' }, isDate: false });
    });

    // A long code read once per xf was a 4 KB zip that held the reader for a minute; past 1,000 formats they're refused.
    test('is resolved once however many cell formats name it', () => {
        const code = 'h:mm:ss '.repeat(31);
        const resolved = looks(
            `<numFmts><numFmt numFmtId="164" formatCode="${code}"/></numFmts>${xfs(...Array.from({ length: 2_000 }, () => '<xf numFmtId="164"/>'))}`,
        );
        expect(resolved[1999]).toMatchObject({ attrs: { fa: code }, isDate: true });
    });

    // Each was a 1 MB code, which every display parsed again: 1,000 cells formatted for over two minutes.
    test("a code past Excel's 255 characters is General, and one numfmt can't parse keeps its code but is no date", () => {
        const [, longest, longer, malformed] = looks(
            `<numFmts><numFmt numFmtId="164" formatCode="${'0'.repeat(255)}"/><numFmt numFmtId="165" formatCode="${'0'.repeat(256)}"/><numFmt numFmtId="166" formatCode="0;m00[h"/></numFmts>${xfs('<xf/>', '<xf numFmtId="164"/>', '<xf numFmtId="165"/>', '<xf numFmtId="166"/>')}`,
        );
        expect(longest).toMatchObject({ attrs: { fa: '0'.repeat(255) } });
        expect(longer).toMatchObject({ attrs: {}, isDate: false });
        expect(malformed).toMatchObject({ attrs: { fa: '0;M00[h' }, isDate: false });
    });

    // The lexer is numfmt's: a fill or skip takes the next character, and an unclosed bracket takes the rest. `_"` hides the quote, so the m after it is a month.
    test('a degenerate code is cased as its lexer reads it', () => {
        const codes = ['h_;mm', '[yyyy mm', '[s]_"x;m"'];
        const formats = looks(
            `<numFmts>${codes.map((code, index) => `<numFmt numFmtId="${164 + index}" formatCode="${code.replaceAll('"', '&quot;')}"/>`).join('')}</numFmts>${xfs('<xf/>', ...codes.map((_, index) => `<xf numFmtId="${164 + index}"/>`))}`,
        );
        expect(formats.slice(1).map((look) => look.attrs.fa)).toEqual(['h_;mm', '[yyyy mm', '[s]_"x;M"']);
    });

    test('cell formats naming more than 1,000 formats are too large', () => {
        const ids = Array.from({ length: 1_001 }, (_, index) => 164 + index);
        const many = (count: number) =>
            looks(
                `<numFmts>${ids.map((id) => `<numFmt numFmtId="${id}" formatCode="0.${'0'.repeat(id % 30)}"/>`).join('')}</numFmts>${xfs('<xf numFmtId="164"/>', ...ids.slice(0, count).map((id) => `<xf numFmtId="${id}"/>`))}`,
            );
        expect(many(1_000)).toHaveLength(1_001);
        expect(() => many(1_001)).toThrow(new ApiError(413, 'This spreadsheet is too large to import'));
    });

    test('General, id 0 or an id nothing names is no format', () => {
        for (const look of looks(
            `<numFmts><numFmt numFmtId="165" formatCode="General"/></numFmts>${xfs('<xf numFmtId="0"/>', '<xf numFmtId="165"/>', '<xf numFmtId="999"/>')}`,
        ))
            expect(look.attrs.fa).toBeUndefined();
    });
});

describe('a font', () => {
    test('maps weight, slant, underline, strike, size, a bundled family and a color', () => {
        const [, look] = looks(
            `${font('<b/><i/><u/><strike/><sz val="14"/><name val="Arial"/><color rgb="FF112233"/>')}${xfs('<xf/>', '<xf fontId="1"/>')}`,
        );
        expect(look.attrs).toEqual({ bl: 1, it: 1, un: 1, cl: 1, fs: 14, ff: bundledFont('Arial'), fc: '#112233' });
    });

    test("an off value is off, and a 'none' underline no underline", () => {
        const [, look] = looks(
            `${font('<b val="0"/><i val="false"/><u val="none"/><strike val="0"/>')}${xfs('<xf/>', '<xf fontId="1"/>')}`,
        );
        expect(look.attrs).toEqual({});
    });

    test('a theme color takes its tint; a family Eigen has no font for sets none', () => {
        const [, look] = looks(
            `${font('<color theme="4" tint="0.5"/><name val="Wingdings Fancy"/><sz val="10.5"/>')}${xfs('<xf/>', '<xf fontId="1"/>')}`,
        );
        expect(look.attrs).toEqual({ fc: '#A2B9E2', fs: 10.5 });
    });

    // ECMA-376 applies a tint to a color of any kind, and LibreOffice reads it so. Accent 1 is #4472C4.
    test('an rgb color takes its tint as a theme color does', () => {
        const [, look] = looks(`${font('<color rgb="FF4472C4" tint="0.5"/>')}${xfs('<xf/>', '<xf fontId="1"/>')}`);
        expect(look.attrs).toEqual({ fc: '#A2B9E2' });
    });

    // ECMA-376 shifts the color's HLS luminance by the tint. Excel's swatches for the Office theme work that out in
    // whole steps of 1/240, so a channel can land up to two steps from the spec's: Text 2, Lighter 40% is exact. The
    // RGB blend this replaced was up to 17 steps off on a dark color lightened.
    test("a tint shifts the theme color's luminance, within two steps of Excel's palette", () => {
        const tints = [
            ['3', '0.39997558519241921', '#8497B0'],
            ['3', '0.79998168889431442', '#D6DCE4'],
            ['3', '-0.249977111117893', '#333F4F'],
            ['4', '0.79998168889431442', '#D9E1F2'],
            ['4', '0.59999389629810485', '#B4C6E7'],
            ['4', '-0.249977111117893', '#305496'],
            ['2', '-0.249977111117893', '#AEAAAA'],
            ['2', '-0.499984740745262', '#757171'],
        ];
        const fonts = tints.map(([theme, tint]) => `<font><color theme="${theme}" tint="${tint}"/></font>`).join('');
        const resolved = looks(
            `<fonts><font/>${fonts}</fonts>${xfs('<xf/>', ...tints.map((_, index) => `<xf fontId="${index + 1}"/>`))}`,
        ).slice(1);
        const channels = (hex: string | undefined) =>
            [1, 3, 5].map((at) => Number.parseInt(hex?.slice(at, at + 2) ?? '', 16));
        expect(resolved[0].attrs.fc).toBe('#8497B0');
        for (const [index, [, , excel]] of tints.entries()) {
            const steps = channels(resolved[index].attrs.fc).map((channel, at) =>
                Math.abs(channel - channels(excel)[at]),
            );
            expect(Math.max(...steps)).toBeLessThanOrEqual(2);
        }
    });

    // No Excel writes either; the book's guard would refuse the workbook over one.
    test('an rgb that is no hex color is no color, and a size of none is no size', () => {
        const [, look] = looks(`${font('<color rgb="FFnot-a"/><sz val="0"/>')}${xfs('<xf/>', '<xf fontId="1"/>')}`);
        expect(look.attrs).toEqual({});
    });

    test("a run's properties read as a font, its face named by rFont", () => {
        const rPr =
            parseOoxml(`<rPr xmlns="${SML}"><b/><rFont val="Courier New"/><color theme="1"/></rPr>`) ?? undefined;
        expect(fontLook(rPr, PALETTE)).toEqual({ bl: 1, ff: bundledFont('Courier New'), fc: '#000000' });
    });
});

describe('a fill', () => {
    test('a pattern other than none paints its foreground', () => {
        const fills =
            '<fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor theme="5"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="none"><fgColor rgb="FF00FF00"/></patternFill></fill></fills>';
        const [, none, gray, solid, noneColored] = looks(
            `${fills}${xfs('<xf/>', '<xf fillId="0"/>', '<xf fillId="1"/>', '<xf fillId="2"/>', '<xf fillId="3"/>')}`,
        );
        expect([none.attrs, gray.attrs, solid.attrs, noneColored.attrs]).toEqual([{}, {}, { bg: '#ED7D31' }, {}]);
    });
});

describe('an alignment', () => {
    test('maps horizontal, vertical, wrap and rotation', () => {
        const [, a, b, c, d] = looks(
            xfs(
                '<xf/>',
                '<xf><alignment horizontal="center" vertical="center" wrapText="1" textRotation="45"/></xf>',
                '<xf><alignment horizontal="right" vertical="top" textRotation="135"/></xf>',
                '<xf><alignment textRotation="255"/></xf>',
                '<xf><alignment horizontal="general" vertical="bottom"/></xf>',
            ),
        );
        expect(a).toMatchObject({ attrs: { ht: 0, vt: 0, tb: '2', rt: 45 } });
        expect(b).toMatchObject({ attrs: { ht: 2, vt: 1, rt: -45 } });
        expect(c).toMatchObject({ attrs: { rt: 'vertical' } });
        // General is no alignment: Eigen aligns by type, a number right, as Excel does.
        expect(d.attrs).toEqual({ vt: 2 });
    });
});

describe('a border', () => {
    test('maps each side to its style and color, black by default, and diagonalDown to the slash', () => {
        const borders = `<borders><border/><border diagonalDown="1" diagonalUp="1"><left style="thin"><color rgb="FFFF0000"/></left><right style="medium"/><top style="nonsense"/><bottom/><diagonal style="dashed"><color theme="4"/></diagonal></border><border diagonalUp="1"><diagonal style="thin"/></border></borders>`;
        const [, none, sides, up] = looks(
            `${borders}${xfs('<xf/>', '<xf borderId="0"/>', '<xf borderId="1"/>', '<xf borderId="2"/>')}`,
        );
        expect(none.attrs).toEqual({});
        expect(sides.attrs).toEqual({
            bdl: { style: 1, color: '#FF0000' },
            bdr: { style: 8, color: '#000000' },
            bdd: { style: 4, color: '#4472C4' },
        });
        // Eigen's slash runs top-left to bottom-right only.
        expect(up.attrs).toEqual({});
    });
});

describe('the cell formats', () => {
    test('xf 0, the Normal style, keeps only what differs from the look Eigen draws a plain cell with', () => {
        const [first] = looks(
            `${font('<b/><sz val="10"/><name val="Inter"/>')}<fills><fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/></patternFill></fill></fills>${xfs('<xf fontId="1" fillId="0" numFmtId="9"/>')}`,
        );
        expect(first.attrs).toEqual({ bl: 1, bg: '#00FF00', fa: '0%' });
        const [calibri] = looks(
            `${font('<sz val="11"/><color theme="1"/><name val="Calibri"/>')}${xfs('<xf fontId="1"/>')}`,
        );
        expect(calibri.attrs).toEqual({ fs: 11 });
        const [plain] = looks(
            `${font('<sz val="10"/><color rgb="FF000000"/><name val="Inter"/>')}${xfs('<xf fontId="1"/>')}`,
        );
        // Its font stays whole, which the default row height fits.
        expect(plain).toEqual({ attrs: {}, font: { fs: 10, ff: 'Inter', fc: '#000000' }, isDate: false });
    });

    test('an index past its list takes nothing from it', () => {
        const [, look] = looks(xfs('<xf/>', '<xf fontId="7" fillId="7" borderId="7"/>'));
        expect(look).toEqual({ attrs: {}, font: {}, isDate: false });
    });

    test('no styles part is no looks', () => {
        expect(readLooks(undefined, PALETTE)).toEqual([]);
    });
});
