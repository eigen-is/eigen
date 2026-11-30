// The one notice of an edit no writer is built for yet: it names the action on a grid that may edit, and a read-only
// grid shows nothing, as the old writers' guards did.

import { describe, expect, test } from 'bun:test';
import { notYet } from '../../state/not-yet';
import { workbookContextFactory } from './factories/context';

describe('notYet', () => {
    test('names the action on a grid that may edit', () => {
        const ctx = workbookContextFactory({ allowEdit: true });
        notYet(ctx, 'Sorting');
        expect(ctx.warning).toBe('Sorting is not available yet.');
    });

    test('says nothing on a read-only grid', () => {
        const ctx = workbookContextFactory({ allowEdit: false });
        notYet(ctx, 'Sorting');
        expect(ctx.warning).toBeUndefined();
    });
});
