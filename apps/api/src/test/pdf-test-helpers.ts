// A PDF's pixels and pages, for the tests that read what WeasyPrint printed. CI installs no rasterizer, so those
// suites skip without one, and every PDF suite skips without WeasyPrint.

import { expect } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import sharp from 'sharp';
import { htmlToPdf, shebangPython } from '../lib/export/weasyprint';

// The Python renders run under, found as the export finds it: the one the `weasyprint` launcher names, else python3.
// Null when neither imports a WeasyPrint the export accepts.
export const weasyPrintPython = await findWeasyPrintPython();

async function findWeasyPrintPython(): Promise<string | null> {
    const launcher = Bun.which('weasyprint');
    const named = launcher ? shebangPython(await Bun.file(launcher).slice(0, 512).text()) : null;
    const check = "import sys, weasyprint; sys.exit(int(weasyprint.__version__.split('.')[0]) < 68)";
    for (const python of new Set([named ?? 'python3', 'python3'])) {
        if (!Bun.which(python)) continue;
        const proc = Bun.spawn([python, '-I', '-c', check], { stdout: 'ignore', stderr: 'ignore' });
        if ((await proc.exited) === 0) return python;
    }
    return null;
}

// The first render starts Python twice, once to check WeasyPrint's version and once to print, and each start imports
// WeasyPrint, which is slow. A PDF suite pays that once in its beforeAll, outside any test's 5 s.
export async function warmWeasyPrint(): Promise<void> {
    await htmlToPdf('<p>x</p>');
}

// The PDF's first page at 72 dpi, one pixel per point: macOS's sips or poppler's pdftoppm.
export const rasterizer = Bun.which('sips') ?? Bun.which('pdftoppm');

export type Raster = { data: Buffer; width: number; height: number };

export async function rasterize(pdf: Buffer): Promise<Raster> {
    const dir = await mkdtemp(join(tmpdir(), 'pdf-raster-'));
    try {
        await Bun.write(join(dir, 'page.pdf'), pdf);
        const args = rasterizer?.endsWith('sips')
            ? ['-s', 'format', 'png', 'page.pdf', '--out', 'page.png']
            : ['-png', '-r', '72', '-singlefile', 'page.pdf', 'page'];
        const proc = Bun.spawn([rasterizer ?? '', ...args], { cwd: dir, stdout: 'ignore', stderr: 'ignore' });
        expect(await proc.exited).toBe(0);
        const { data, info } = await sharp(join(dir, 'page.png'))
            .flatten({ background: '#ffffff' })
            .raw()
            .toBuffer({ resolveWithObject: true });
        return { data, width: info.width, height: info.height };
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

export type Rgb = [number, number, number];

// The pixel at a point of the page, in points.
export function pixelAt(page: Raster, x: number, y: number): Rgb {
    const i = (Math.round(y) * page.width + Math.round(x)) * 3;
    return [page.data[i], page.data[i + 1], page.data[i + 2]];
}

// The pages a PDF holds, from its page tree's count. WeasyPrint keeps the page tree in a compressed object stream.
export function pageCount(pdf: Buffer): number {
    const text = pdf.toString('latin1');
    let count = 0;
    for (const m of text.matchAll(/\/Type \/ObjStm[^>]*\/Length (\d+)>>\s*stream\r?\n/g)) {
        const start = m.index + m[0].length;
        const objects = inflateSync(pdf.subarray(start, start + Number(m[1]))).toString('latin1');
        for (const pages of objects.matchAll(/\/Count (\d+)/g)) count = Math.max(count, Number(pages[1]));
    }
    return count;
}
