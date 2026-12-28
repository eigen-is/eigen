// The mark a new picture's name carries comes off again and leaves the person's own name, and no name a person's file
// has is taken for a marked one. The mark tells for an hour that the picture may still be on its way.
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { mayStillUpload, newMediaName, originalMediaName } from '../../validation';

afterEach(() => {
    setSystemTime();
});

test('two uploads of one file have names of their own, and so has a copy of a marked one', () => {
    const names = [newMediaName('photo.png'), newMediaName('photo.png')];
    names.push(newMediaName(names[0]));
    expect(new Set(names).size).toBe(3);
    expect(names.map(originalMediaName)).toEqual(['photo.png', 'photo.png', 'photo.png']);
});

test.each([
    'photo.png',
    'invoice-december-20261228.pdf',
    'IMG-20261228-10304512.jpg',
    'report-november-20261130.png',
    'draft~final.png',
    'pending:0a0ff3a2-6f0b-4c5e-9d6e-3f1f6f5a1c11',
    'thread-1.eigenchat',
])('%s is a name of its own, not a marked one', (name) => {
    expect(originalMediaName(name)).toBe(name);
    expect(mayStillUpload(name)).toBe(false);
});

describe('mayStillUpload', () => {
    test.each([
        [0, true],
        [59, true],
        [60, false],
    ])('%i minutes after the upload began: %p', (minutes, waits) => {
        const start = new Date('2026-12-28T12:00:00Z').getTime();
        setSystemTime(start);
        const name = newMediaName('photo.png');
        setSystemTime(start + minutes * 60_000);
        expect(mayStillUpload(name)).toBe(waits);
    });
});
