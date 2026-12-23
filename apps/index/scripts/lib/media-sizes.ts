// Reads the pixel size of every picture under the public folder, keyed by the path a page names it with, such as
// `/data/about/media/sheets-hero.webp`. The Markdown renderer loads the sizes once at build time and writes them into
// the pages, so the browser reserves a picture's space before the file arrives and no heading moves under a reader.

import { join } from 'node:path';
import { Glob } from 'bun';
import type { MediaSize } from './content-types';

export async function readMediaSizes(publicDir: string): Promise<ReadonlyMap<string, MediaSize>> {
    const paths = Array.from(new Glob('data/**/*.{webp,jpg,png,svg}').scanSync(publicDir));
    return new Map(
        await Promise.all(paths.map(async (path) => [`/${path}`, await readSize(join(publicDir, path))] as const)),
    );
}

async function readSize(path: string): Promise<MediaSize> {
    const file = Bun.file(path);
    // Bun.Image reads no SVG, whose size stands on its root element.
    const svg = path.endsWith('.svg') && (await file.text()).match(/<svg[^>]* width="(\d+)" height="(\d+)"/);
    if (svg) return { width: Number(svg[1]), height: Number(svg[2]) };
    const { width, height } = await new Bun.Image(await file.bytes()).metadata();
    return { width, height };
}
