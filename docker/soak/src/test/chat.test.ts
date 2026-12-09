import { expect, test } from 'bun:test';
import { chatMarkerOf, compareChat } from '../chat';
import { isTolerated } from '../lib';

test('a marker sits in the message', () => {
    expect(chatMarkerOf('cm3x57 from u3')).toBe('cm3x57');
    expect(chatMarkerOf('[canary] cnry0a1b2c3d4e5f6a7b')).toBeUndefined();
    expect(chatMarkerOf('The soak starts here.')).toBeUndefined();
});

test('every acknowledged post is listed, an uncertain one may be either way, and no post appears from nowhere', () => {
    const room = { posts: { cm0x1: { by: 0, acked: true }, cm1x2: { by: 1, acked: false } } };
    expect(compareChat(room, ['cm0x1 from u0', '[canary] cnry0a1b2c3d4e5f6a7b']).map((p) => p.what)).toEqual([
        'uncertain',
    ]);
    expect(compareChat(room, ['cm0x1 from u0', 'cm1x2 from u1']).every(isTolerated)).toBe(true);
    expect(compareChat(room, ['cm1x2 from u1', 'cm4x9 from u4'])).toEqual([
        { what: 'LOST_EDIT', detail: 'chat cm0x1 by u0 acknowledged, missing' },
        { what: 'uncertain', detail: 'chat cm1x2' },
        { what: 'chat markers', detail: 'cm4x9 listed, never posted' },
    ]);
});
