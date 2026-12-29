import { expect, test } from 'bun:test';
import { createCommands } from '../../../../core/command-palette/commands/creates';

test('the palette names each new document as Drive does, a presentation New slides', () => {
    expect(createCommands.map(({ title }) => title)).toEqual([
        'New doc',
        'New stickies',
        'New slides',
        'New sheet',
        'New chat',
        'New vector',
        'New folder',
    ]);
});
