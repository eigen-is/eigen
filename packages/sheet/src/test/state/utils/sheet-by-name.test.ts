import { describe, expect, test } from 'bun:test';
import { getSheetIdByName } from '../../../state/utils';
import { workbookContextFactory } from '../factories/context';

// Two names that differ only in case are refused, so a name finds its sheet in any case.
describe('getSheetIdByName', () => {
    const ctx = workbookContextFactory({
        sheets: [
            { id: 'data', name: 'Data', order: 0 },
            { id: 'other', name: 'Other', order: 1 },
        ],
    });

    test('a name finds its own sheet in any case, and a name no sheet has finds none', () => {
        expect(['Data', 'DATA', 'other', 'Gone'].map((name) => getSheetIdByName(ctx, name))).toEqual([
            'data',
            'data',
            'other',
            null,
        ]);
    });
});
