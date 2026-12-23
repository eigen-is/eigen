import { describe, expect, test } from 'bun:test';
import { searchKeys } from '../../../../core/search/hooks/keys';
import { isSearchQueryEnabled } from '../../../../core/search/hooks/use-search';

const base = { ownerId: 'owner-1', q: '' };

describe('isSearchQueryEnabled', () => {
    test.each([
        { from: 'alice@test.eigen.is' },
        { to: 'bob@test.eigen.is' },
        // Midnight on 1 January 1970 in UTC.
        { after: 0 },
        { before: 0 },
        { hasAttachment: true },
    ])('the filter %j is a query on its own', (filter) => {
        expect(isSearchQueryEnabled({ ...base, ...filter })).toBe(true);
    });

    test('typed text runs from its second letter', () => {
        expect(isSearchQueryEnabled({ ...base, q: 'in' })).toBe(true);
        expect(isSearchQueryEnabled({ ...base, q: 'i' })).toBe(false);
        expect(isSearchQueryEnabled(base)).toBe(false);
    });

    test('the caller can still switch the query off, and an unresolved owner blocks it', () => {
        expect(isSearchQueryEnabled({ ...base, from: 'alice@test.eigen.is', enabled: false })).toBe(false);
        expect(isSearchQueryEnabled({ ...base, ownerId: '', q: 'invoice' })).toBe(false);
    });
});

test('searches that differ in one filter are cached apart', () => {
    const searches = [
        base,
        { ...base, from: 'a' },
        { ...base, to: 'a' },
        { ...base, after: 1 },
        { ...base, before: 1 },
        { ...base, hasAttachment: true },
    ];
    expect(new Set(searches.map((search) => JSON.stringify(searchKeys.query(search)))).size).toBe(searches.length);
});
