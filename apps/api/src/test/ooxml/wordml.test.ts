import { describe, expect, test } from 'bun:test';
import { headingLevel, headingStyleName } from '../../lib/ooxml/wordml';

describe('the heading style name', () => {
    test('reads back as its level, in any case', () => {
        expect(headingLevel(headingStyleName(3))).toBe(3);
        expect(headingLevel('Heading 9')).toBe(9);
    });

    test('any other name has no level', () => {
        expect(headingLevel('heading 10')).toBeUndefined();
        expect(headingLevel('heading 0')).toBeUndefined();
        expect(headingLevel('Heading1')).toBeUndefined();
        expect(headingLevel('TOC Heading')).toBeUndefined();
    });
});
