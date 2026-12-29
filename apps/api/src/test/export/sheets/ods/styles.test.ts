import { describe, expect, test } from 'bun:test';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { styleRegistry } from '../../../../lib/export/sheets/ods/styles';

function stylesOf(use: (styles: ReturnType<typeof styleRegistry>) => void) {
    const lost: string[] = [];
    const styles = styleRegistry((code) => lost.push(code));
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
        [{ un: 1 }, 'style:text-underline-style="solid"'],
        [{ cl: 1 }, 'style:text-line-through-style="solid"'],
        [{ fs: 14 }, 'fo:font-size="14pt"'],
        [{ ff: 'JetBrains Mono' }, 'style:font-name="JetBrains Mono"'],
        [{ tb: '2' }, '<style:table-cell-properties fo:wrap-option="wrap"/>'],
        [{ rt: 45 }, 'style:rotation-angle="45" style:rotation-align="none"'],
        [{ rt: -90 }, 'style:rotation-angle="270"'],
        [{ rt: 'vertical' }, '<style:table-cell-properties style:direction="ttb"/>'],
        [{ bdr: { style: 1, color: '#C00000' } }, 'fo:border-right="0.74pt solid #C00000"'],
        [{ bdt: { style: 7, color: '#C00000' } }, 'fo:border-top="1.76pt double #C00000"'],
        [{ bdt: { style: 7, color: 'red' } }, 'style:border-line-width-top="0.51pt 0.74pt 0.51pt"'],
        [{ bdd: { style: 8, color: '#000000' } }, 'style:diagonal-tl-br="1.76pt solid #000000"'],
    ])('%o is written as %s', (look, xml) => {
        expect(stylesOf((styles) => styles.cell(look)).xml).toContain(xml);
    });

    test('names the fonts the file must declare, each once and the plain one first', () => {
        const styles = styleRegistry(() => {});
        for (const look of [{ ff: 'Excalifont' }, { ff: 'Excalifont', bl: 1 }, { ff: 'Inter' }] satisfies CellAttrs[])
            styles.cell(look);
        expect(styles.fonts()).toEqual(['Inter', 'Excalifont']);
    });

    test('that says nothing the file can hold is the plain one', () => {
        const { xml } = stylesOf((styles) => {
            const looks: CellAttrs[] = [{}, { fa: 'General' }, { rt: 0 }, { tb: '1' }];
            expect(looks.map((look) => styles.cell(look))).toEqual(looks.map(() => 'Default'));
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
