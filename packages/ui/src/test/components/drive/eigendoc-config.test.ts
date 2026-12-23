import { expect, test } from 'bun:test';
import { eigenDocEditorValidateSearch } from '../../../components/drive/eigendoc-config';

test('an editor opened from a search for a number keeps the number as its search term', () => {
    expect(eigenDocEditorValidateSearch({ q: 2026 }).q).toBe('2026');
    expect(eigenDocEditorValidateSearch({}).q).toBeUndefined();
});
