import { describe, expect, test } from 'bun:test';
import { parseSearchFilters } from '../../../core/search/parse-search-filters';

// The start of a day where the test runs, in Unix seconds.
const dayStart = (year: number, month: number, day: number) => new Date(year, month - 1, day).getTime() / 1000;

describe('parseSearchFilters', () => {
    test('words alone stay as typed, with their spaces tidied', () => {
        expect(parseSearchFilters('  q3   budget ')).toEqual({ q: 'q3 budget' });
        expect(parseSearchFilters('   ')).toEqual({ q: '' });
    });

    test('from: and to: take the name or address after them', () => {
        expect(parseSearchFilters('from:alice@example.com to:bob q3')).toEqual({
            from: 'alice@example.com',
            to: 'bob',
            q: 'q3',
        });
    });

    test('a day starts at midnight where the reader is', () => {
        const zone = process.env['TZ'];
        try {
            process.env['TZ'] = 'America/New_York';
            expect(parseSearchFilters('after:2026-12-01').after).toBe(Date.UTC(2026, 11, 1, 5) / 1000);
            process.env['TZ'] = 'Pacific/Auckland';
            expect(parseSearchFilters('after:2026-12-01').after).toBe(Date.UTC(2026, 10, 30, 11) / 1000);
        } finally {
            // bun test runs in UTC with TZ unset, and deleting TZ doesn't bring UTC back.
            process.env['TZ'] = zone ?? 'UTC';
        }
    });

    test('after: and before: read a day, year first, as its start where the reader is', () => {
        const december = { after: dayStart(2026, 12, 1), before: dayStart(2027, 1, 1), q: '' };
        expect(parseSearchFilters('after:2026-12-01 before:2027-01-01')).toEqual(december);
        expect(parseSearchFilters('after:2026/12/01 before:2027/01/01')).toEqual(december);
    });

    test('has:attachment is a filter on its own and beside the others, in any case', () => {
        expect(parseSearchFilters('has:attachment')).toEqual({ hasAttachment: true, q: '' });
        expect(parseSearchFilters('invoice Has:Attachment FROM:anna After:2026-12-01')).toEqual({
            hasAttachment: true,
            from: 'anna',
            after: dayStart(2026, 12, 1),
            q: 'invoice',
        });
    });

    test.each([
        'after:2026-13-40',
        'before:2026-02-30',
        'after:2026-12',
        'after:2026-12-1',
        'after:01/12/2026',
        'after:2026-12/01',
        'after:yesterday',
        'has:image',
        '-has:attachment',
        'not-from:anna',
        'from:',
        'from: q3',
    ])('%s is no filter and stays a word', (typed) => {
        expect(parseSearchFilters(typed)).toEqual({ q: typed });
    });
});
