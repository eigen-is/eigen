// Following someone in a deck goes to their slide, whose id they already share for the cursors.

import { describe, expect, test } from 'bun:test';
import type { VectorFrame } from '@workspace/lib/vector';
import { slideView } from '../../../components/slides/slide-view';

const frame = (id: string): VectorFrame => ({ id, index: 'a0', name: '', width: 1, height: 1, background: '' });

describe('slideView', () => {
    let shown = 'one';
    const view = slideView([frame('one'), frame('two')], 'one', (id) => {
        shown = id;
    });
    const placeOf = (state: Record<string, unknown>) => {
        const slide = view.parse(state);
        return slide === null ? null : view.resolve(slide);
    };

    test('goes to the slide someone is on, and sends no view for it', () => {
        const place = placeOf({ frameId: 'two' });
        expect(place).toEqual({ page: 'two', at: {} });
        expect(place && view.show(place)).toBe(true);
        expect(shown).toBe('two');
        expect(view.read('mouse')).toBeNull();
    });

    test.each([
        ['a slide that is gone', { frameId: 'three' }],
        ['a deck without slides', { frameId: '' }],
        ['a broken state', { frameId: 7 }],
    ])('%s is no place', (_, state) => {
        expect(placeOf(state)).toBeNull();
    });
});
