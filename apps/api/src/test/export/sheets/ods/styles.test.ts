import { describe, expect, test } from 'bun:test';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { odsStyles } from '../../../../lib/export/sheets/ods/styles';

function stylesOf(use: (styles: ReturnType<typeof odsStyles>) => void) {
    const lost: string[] = [];
    const styles = odsStyles((code) => lost.push(code));
    use(styles);
    return { xml: styles.xml(), lost };
}

describe('the look of a cell', () => {
    test('is one style, however many objects say it', () => {
        const names: string[] = [];
        const { xml } = stylesOf((styles) => {
            for (const look of [{ bl: 1 }, { bl: 1 }, { it: 1 }] satisfies CellAttrs[]) names.push(styles.cell(look));
        });
        expect(names).toEqual(['ce1', 'ce1', 'ce2']);
        expect(xml.match(/<style:style /g)).toHaveLength(2);
    });

    test.each<[CellAttrs, string]>([
        [{ bg: '#ff0000' }, '<style:table-cell-properties fo:background-color="#FF0000"/>'],
        [{ bg: 'rgb(0, 128, 0)' }, 'fo:background-color="#008000"'],
        [{ ht: 0 }, '<style:paragraph-properties fo:text-align="center"/>'],
        [{ ht: 2 }, '<style:paragraph-properties fo:text-align="end"/>'],
        [{ vt: 0 }, 'style:vertical-align="middle"'],
        [{ bl: 1, it: 1, fc: '#112233' }, 'fo:font-weight="bold"'],
    ])('%o is written as %s', (look, xml) => {
        expect(stylesOf((styles) => styles.cell(look)).xml).toContain(xml);
    });

    test('that says nothing the file can hold is the plain one', () => {
        const { xml } = stylesOf((styles) => {
            expect([{}, { fa: 'General' }].map((look) => styles.cell(look))).toEqual(['Default', 'Default']);
        });
        expect(xml).toBe('');
    });
});

test('a number format is written once, before any style that wears it, and one the file can’t say is counted once', () => {
    const { xml, lost } = stylesOf((styles) => {
        for (const look of [
            { fa: '0.00' },
            { fa: '0.00', bl: 1 },
            { fa: '[DBNum1]0' },
            { fa: '[DBNum1]0', bl: 1 },
        ] satisfies CellAttrs[])
            styles.cell(look);
    });
    expect(xml.match(/<number:number-style /g)).toHaveLength(1);
    expect(xml.indexOf('<number:number-style ')).toBeLessThan(xml.indexOf('style:data-style-name="N1"'));
    expect(lost).toEqual(['number-formats-dropped']);
});
