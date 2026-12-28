// Following someone in a deck goes to their slide. A hidden tab shares its slide for the cursors and sends no view, so it
// can't lead.

import { describe, expect, test } from 'bun:test';
import type { VectorFrame } from '@workspace/lib/vector';
import { slideView } from '../../../components/slides/slide-view';

const frame = (id: string): VectorFrame => ({
    id,
    index: 'a0',
    name: '',
    width: 1,
    height: 1,
    background: '',
    notes: '',
});

describe('slideView', () => {
    let shown = 'one';
    const view = slideView([frame('one'), frame('two')], 'one', (id) => {
        shown = id;
    });
    const placeOf = (state: Record<string, unknown>) => {
        const slide = view.parse(state);
        return slide === null ? null : view.resolve(slide);
    };

    test('goes to the slide someone is on', () => {
        const place = placeOf({ view: 'two' });
        expect(place).toEqual({ page: 'two', at: {} });
        expect(place && view.show(place)).toBe(true);
        expect(shown).toBe('two');
        expect(view.read('mouse')).toBe('one');
    });

    test.each([
        ['a slide that is gone', { view: 'three' }],
        ['a tab that shares its slide and no view', { frameId: 'two', view: null }],
        ['a broken state', { view: 7 }],
    ])('%s is no place', (_, state) => {
        expect(placeOf(state)).toBeNull();
    });
});
