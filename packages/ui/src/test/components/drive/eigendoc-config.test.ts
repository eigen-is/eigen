import { expect, test } from 'bun:test';
import { EIGEN_DOC_TYPES } from '@workspace/lib/types/drive';
import { getCreateMenuItems } from '../../../components/drive/create-menu';
import { EIGEN_DOC_APP_CONFIGS, eigenDocEditorValidateSearch } from '../../../components/drive/eigendoc-config';

test('an editor opened from a search for a number keeps the number as its search term', () => {
    expect(eigenDocEditorValidateSearch({ q: 2026 }).q).toBe('2026');
    expect(eigenDocEditorValidateSearch({}).q).toBeUndefined();
});

test("Drive's New menu and the apps' own buttons name a new document alike, a presentation New slides", () => {
    const names = {
        doc: 'New doc',
        stickies: 'New stickies',
        slides: 'New slides',
        sheets: 'New sheet',
        chat: 'New chat',
        vector: 'New vector',
    };
    const onCreateEigenDoc = Object.fromEntries(EIGEN_DOC_TYPES.map((type) => [type, () => {}]));
    const menu = getCreateMenuItems({ onCreateEigenDoc });
    expect(Object.fromEntries(menu.map(({ kind, label }) => [kind, label]))).toEqual(names);
    expect(Object.fromEntries(EIGEN_DOC_APP_CONFIGS.map(({ type, newLabel }) => [type, newLabel]))).toEqual(names);
});
