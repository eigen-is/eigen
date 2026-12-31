import { describe, expect, test } from 'bun:test';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { numberOf } from '../../../components/charts/chart-data-grid';
import { fromPercent } from '../../../components/charts/percent';

// What numberOf takes when a currency sign stands only right before the digits, in a pattern that is easier to read. It
// is quadratic on a long run of digits that is no number, so only this test uses it, on short texts.
const QUADRATIC_NUMBER_TEXT = /^([-+]?)[$€£¥]?(\d{1,3}(?:,\d{3})+(?:\.\d*)?|\d*\.?\d+(?:e[-+]?\d+)?)(%?)$/i;

function quadraticNumberOf(text: string): number | null {
    const trimmed = text.trim();
    if (trimmed === '') return null;
    const match = QUADRATIC_NUMBER_TEXT.exec(trimmed);
    if (!match) return Number.NaN;
    const [, sign, digits, percent] = match;
    const value = Number(`${sign}${digits.replaceAll(',', '')}`);
    return percent ? fromPercent(value) : value;
}

function* strings(alphabet: string[], length: number): Generator<string> {
    if (length === 0) {
        yield '';
        return;
    }
    for (const shorter of strings(alphabet, length - 1)) {
        for (const char of alphabet) yield shorter + char;
    }
}

describe('numberOf', () => {
    test('without a sign behind the digits or a space after one, reads what the simpler pattern reads', () => {
        const alphabet = ['1', '0', '.', ',', 'e', '-', '+', '$', '%', 'x', ' '];
        const texts = [
            ...Array.from({ length: 6 }, (_, n) => [...strings(alphabet, n)]).flat(),
            '1,000',
            '1,000.',
            '1,000.25',
            '12,345,678',
            '1,23',
            '-€5',
            '£1,234.00',
            '12%',
            '.5e-3',
            '1.e5',
            '1.5E+10',
            '00012',
        ];
        const differ = texts
            .filter((text) => !/\$ |\d.*\$/.test(text))
            .filter((text) => !Object.is(numberOf(text), quadraticNumberOf(text)));
        expect(differ).toEqual([]);
    });

    test.each([
        ['₹5', 5],
        ['-₺1,234.50', -1234.5],
        ['5 €', 5],
        ['5€', 5],
        ['-1,234.00 €', -1234],
        ['$ 5', 5],
        ['5\u00a0€', 5],
        ['€\u202f5', 5],
        ['0.30000000000000004 ₿', 0.30000000000000004],
    ])('a currency sign on either side, with or without a space, reads: %s', (text, value) => {
        expect(numberOf(text)).toBe(value);
    });

    test.each(['$5€', '€5 €', '₹₹5', '5 €€', '(5)', '5 %', '5 €%', '5% €', 'zł5', '5 zł', '₹', '1 000 €'])(
        'is no number: %s',
        (text) => {
            expect(numberOf(text)).toBeNaN();
        },
    );

    // About 1 to 2, and 35 to 100 when a pattern can split the run in two ways.
    const digits = '1'.repeat(100);
    const spaces = ' '.repeat(100);
    test.each([
        ['digits', `${digits}x`, digits],
        ['digits before a currency sign', `${digits} €x`, `${digits} €`],
        ['spaces behind the number', `5${spaces}x`, `5${spaces}€`],
        ['spaces before the number', `€${spaces}x`, `€${spaces}5`],
    ])('a long run of %s that is no number costs what one in a number does', async (_, refused, number) => {
        const read = (text: string) => ({
            run: () => {
                for (let i = 0; i < 160_000; i++) numberOf(text);
            },
        });
        expect(numberOf(refused)).toBeNaN();
        expect(numberOf(number)).toBeGreaterThan(0);
        expect(await costRatio(read(refused), read(number))).toBeLessThan(8);
    });
});
