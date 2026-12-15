import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';

// A rule outside the components layer either beats a Tailwind utility on the same element, or loses to rules it should
// beat, and nothing at the element shows which. Biome closes a top-level block with a brace at the start of a line.
test.each(['globals.css', 'layout.css'])('a Tailwind utility wins over every class of ours in %s', (file) => {
    const outside = fs
        .readFileSync(path.join(import.meta.dir, '../../styles', file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^@layer components \{[\s\S]*?^\}/gm, '');
    const classes = [...outside.matchAll(/\.((?:eigen|app)-[\w-]+)/g)].map((match) => match[1]);
    expect(classes).toEqual([]);
});
