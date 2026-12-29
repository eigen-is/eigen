import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NewVectorElement, Textual } from '@workspace/lib/vector';
import {
    generateNKeysBetween,
    readVectorFromDoc,
    SLIDES_STYLE_DEFAULTS,
    serializeFill,
    writeElementInDoc,
    writeFrameInDoc,
} from '@workspace/lib/vector';
import * as Y from 'yjs';
import { toTransferableBuffer } from '../../lib/document/transform/protocol';
import { writePptx } from '../../lib/export/slides/pptx/to-pptx';
import { classifyPptx, runRoundtrip } from '../../scripts/pptx-audit';
import { PIXEL_PNG } from '../fixtures/pptx';
import { rejectionOf } from '../rejection-test-helpers';

// The pptx writer's gate: what it compares, and that a writer that moves, changes or drops anything fails it.

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pptx-audit-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const WRITER = fileURLToPath(new URL('../../lib/export/slides/pptx/to-pptx.ts', import.meta.url));
const SCRIPT = fileURLToPath(new URL('../../scripts/pptx-audit.ts', import.meta.url));

const ELEMENTS: NewVectorElement[] = [
    {
        type: 'rectangle',
        x: 100,
        y: 100,
        width: 400,
        height: 200,
        angle: 15,
        fill: serializeFill({ type: 'solid', color: '#ff8800', style: 'solid' }),
        strokeColor: '#222222',
        strokeWidth: 4,
        corners: 'straight',
    },
    {
        type: 'rectangle',
        autoFit: true,
        x: 600,
        y: 100,
        width: 600,
        height: 200,
        angle: 0,
        html: '<p>Plain <strong>bold</strong></p>',
        fontSize: 40,
        color: '#333333',
    },
    { type: 'image', x: 1300, y: 100, width: 300, height: 300, angle: 0, mediaName: 'pixel.png', objectFit: 'fill' },
    {
        type: 'image',
        x: 1300,
        y: 500,
        width: 300,
        height: 200,
        angle: 30,
        mediaName: 'pixel.png',
        objectFit: 'fill',
        crop: '0.1073 -0.20036 0.29942 0',
        flipH: true,
    },
];

// A deck of one slide named Agenda, as the editor stores one, written by our writer.
function deck(): Uint8Array {
    const doc = new Y.Doc();
    writeFrameInDoc(doc, { id: 'f1', index: 'a0', name: 'Agenda', background: '', notes: '<p>Say hello</p>' });
    const keys = generateNKeysBetween(null, null, ELEMENTS.length);
    for (const [i, element] of ELEMENTS.entries())
        writeElementInDoc(doc, { ...element, frameId: 'f1' }, keys[i], SLIDES_STYLE_DEFAULTS, `el-${i}`);
    const media = [{ name: 'pixel.png', contentType: 'image/png', data: toTransferableBuffer(PIXEL_PNG.slice()) }];
    return writePptx(readVectorFromDoc(doc), { title: 'Round trip', media, lost: () => {} });
}

async function corpus(name: string, files: Record<string, Uint8Array | string>): Promise<string> {
    const dir = path.join(scratch, name);
    for (const [file, bytes] of Object.entries(files)) await Bun.write(path.join(dir, file), bytes);
    return dir;
}

// Its own directory: Bun's resolver keeps a listing of a directory it loaded a module from.
async function writer(name: string, source: string): Promise<string> {
    const module = path.join(fs.mkdtempSync(path.join(scratch, 'writer-')), `${name}.ts`);
    await Bun.write(module, source);
    return module;
}

describe('round trip', () => {
    test('our writer brings the deck back, every box to the EMU; a refused file is skipped', async () => {
        const dir = await corpus('roundtrip', { 'deck.pptx': deck(), 'bad.pptx': 'no zip' });
        const out = path.join(scratch, 'out-roundtrip');
        const meta = await runRoundtrip({ corpora: [dir], out, timeoutMs: 30_000 });
        expect(meta.outcomes).toEqual({ ok: 1, skipped: 1, crash: 0, timeout: 0, memory: 0 });
        expect([meta.pass, meta.unlisted, meta.listed]).toEqual([
            true,
            { differences: 0, files: 0 },
            { differences: 0, files: 0 },
        ]);
        expect(fs.readFileSync(path.join(out, 'summary.md'), 'utf8')).toContain(
            '**Round trip pass: 2 files, 1 imported and written back, 1 skipped, 0 crashes, 0 cut; 0 unlisted differences in 0 files, 0 listed in 0.**',
        );
    });

    test('--dump keeps the bytes our writer wrote, under the file key, and refuses a dir another run filled', async () => {
        const dir = await corpus('dumped', { 'deck.pptx': deck(), 'bad.pptx': 'no zip' });
        const dump = path.join(scratch, 'dump');
        await runRoundtrip({ corpora: [dir], out: path.join(scratch, 'out-dumped'), dump, timeoutMs: 30_000 });
        expect(fs.readdirSync(path.join(dump, 'dumped'))).toEqual(['deck.pptx.pptx']);
        expect(new TextDecoder().decode(fs.readFileSync(path.join(dump, 'dumped/deck.pptx.pptx')).subarray(0, 2))).toBe(
            'PK',
        );
        expect(
            (await rejectionOf(runRoundtrip({ corpora: [dir], out: path.join(scratch, 'out-dumped'), dump }))).message,
        ).toContain(`${dump} is not empty`);
    });

    test('a writer that moves a box, changes a run and drops a picture and the notes fails the gate', async () => {
        const dir = await corpus('mutated', { 'deck.pptx': deck() });
        const planted = await writer(
            'planted',
            `import { writePptx as write } from ${JSON.stringify(WRITER)};
            export function writePptx(scene, options) {
                const elements = scene.elements
                    .filter((element) => element.type !== 'image')
                    .map((element) =>
                        element.type !== 'rectangle'
                            ? element
                            : element.autoFit
                              ? { ...element, html: element.html.replace('Plain', 'Changed') }
                              : { ...element, x: element.x + 1 },
                    );
                const frames = scene.frames.map((frame) => ({ ...frame, notes: '' }));
                const meta = { ...scene.meta, slideHeight: scene.meta.slideHeight + 1 };
                return write({ ...scene, frames, elements, meta }, options);
            }`,
        );
        const out = path.join(scratch, 'out-mutated');
        const run = Bun.spawnSync([process.execPath, SCRIPT, 'roundtrip', dir, '--out', out, '--writer', planted]);
        expect(run.exitCode).toBe(1);
        expect(run.stdout.toString()).toContain(
            '\nRound trip FAIL: 1 files, 1 imported and written back, 0 skipped, 0 crashes, 0 cut; 4 unlisted differences in 1 files',
        );
        // The changed text and the dropped picture are one stretch of elements: text pairs an element with its copy.
        const summary = fs.readFileSync(path.join(out, 'summary.md'), 'utf8');
        expect(summary).toContain(
            '| mutated/deck.pptx | rectangle x | **unlisted** | 1 | slide 1 #0: 635000 → 641350 |',
        );
        expect(summary).toContain('| elements | **unlisted** | 1 | 1 |');
        expect(summary).toContain('| slide notes | **unlisted** | 1 | 1 |');
        expect(summary).toContain('| slide height | **unlisted** | 1 | 1 |');
    });

    test('a writer that throws is a crash, at its stage', async () => {
        const dir = await corpus('throws', { 'deck.pptx': deck() });
        const planted = await writer('throws', 'export function writePptx() { throw new Error("writer broke"); }');
        const out = path.join(scratch, 'out-throws');
        const meta = await runRoundtrip({ corpora: [dir], out, writer: planted, timeoutMs: 30_000 });
        expect([meta.pass, meta.outcomes.crash]).toEqual([false, 1]);
        const result = JSON.parse(fs.readFileSync(path.join(out, 'files/throws/deck.pptx.json'), 'utf8'));
        expect([result.outcome, result.stage, result.error.split('\n')[0]]).toEqual([
            'crash',
            'export',
            'Error: writer broke',
        ]);
    });

    test("a box that comes back within its EMU is the same box; a text box's or a shape's text as the canvas lays it out is the same text", () => {
        const scene = (
            x: number,
            html: string,
            kind: 'text' | 'ellipse' = 'text',
            textDecoration: Textual['textDecoration'] = 'none',
        ) => {
            const doc = new Y.Doc();
            writeFrameInDoc(doc, { id: 'f1', index: 'a0', name: '', width: 1920, height: 1080, background: '' });
            writeElementInDoc(
                doc,
                {
                    ...(kind === 'text' ? { type: 'rectangle', autoFit: true } : { type: 'ellipse' }),
                    x,
                    y: 0,
                    width: 100,
                    height: 100,
                    angle: 0,
                    html,
                    textDecoration,
                    frameId: 'f1',
                },
                'a0',
                SLIDES_STYLE_DEFAULTS,
                'el-0',
            );
            return { scene: readVectorFromDoc(doc), media: [], pictures: new Map() };
        };
        const groups = (x: number, html: string, kind?: 'text' | 'ellipse') =>
            classifyPptx({ a: scene(10, '<p>Text</p>', kind), b: scene(x, html, kind), prepared: new Map() }).map(
                ({ kind, listed }) => [kind, listed],
            );
        expect(groups(10.00001, '<p>Text </p>')).toEqual([['text as the canvas lays it out', true]]);
        expect(groups(10, '<p>Text </p>', 'ellipse')).toEqual([['text as the canvas lays it out', true]]);
        expect(groups(11, '<p>Other</p>')).toEqual([
            ['rectangle x', false],
            ['rectangle html', false],
        ]);
        // A shape whose only text is a link comes back underlined, as the canvas draws the link.
        const link = '<p><a href="https://eigen.is">Link</a></p>';
        const underlined = classifyPptx({
            a: scene(10, link, 'ellipse'),
            b: scene(10, link, 'ellipse', 'underline'),
            prepared: new Map(),
        });
        expect(underlined.map(({ kind, listed }) => [kind, listed])).toEqual([
            ['text as the canvas lays it out', true],
        ]);
    });

    // The writer rounds a line's two ends to the EMU apart, so its box can come back an EMU off its points' box.
    test("a line's box within an EMU of its points' box is the same box", () => {
        const scene = (height: number) => {
            const doc = new Y.Doc();
            writeFrameInDoc(doc, { id: 'f1', index: 'a0', name: '', width: 1920, height: 1080, background: '' });
            const points = JSON.stringify([
                [0, 0],
                [100, 0.6047],
            ]);
            writeElementInDoc(
                doc,
                { type: 'line', x: 0, y: 0, width: 100, height, angle: 0, points, frameId: 'f1' },
                'a0',
                SLIDES_STYLE_DEFAULTS,
                'el-0',
            );
            return { scene: readVectorFromDoc(doc), media: [], pictures: new Map() };
        };
        const groups = (height: number) =>
            classifyPptx({ a: scene(0.6047), b: scene(height), prepared: new Map() }).map(({ kind, listed }) => [
                kind,
                listed,
            ]);
        expect(groups(0.5999)).toEqual([["a line's box is its points' box", true]]);
        expect(groups(0.59)).toEqual([['line height', false]]);
    });

    // An arrow of more than two points comes back from a freeform's path, which the reader keeps to a ten-thousandth of
    // its box, 0.05 px on this 500 px one, and to the hundredth of a pixel a point is stored to.
    test("an arrow's points within its freeform path's precision are the same points", () => {
        const scene = (bend: number) => {
            const doc = new Y.Doc();
            writeFrameInDoc(doc, { id: 'f1', index: 'a0', name: '', width: 1920, height: 1080, background: '' });
            const points = JSON.stringify([
                [0, 0],
                [bend, 0],
                [bend, 200],
                [500, 200],
            ]);
            writeElementInDoc(
                doc,
                { type: 'arrow', x: 0, y: 0, width: 500, height: 200, angle: 0, points, elbow: false, frameId: 'f1' },
                'a0',
                SLIDES_STYLE_DEFAULTS,
                'el-0',
            );
            return { scene: readVectorFromDoc(doc), media: [], pictures: new Map() };
        };
        const groups = (bend: number) =>
            classifyPptx({ a: scene(250), b: scene(bend), prepared: new Map() }).map(({ kind, listed }) => [
                kind,
                listed,
            ]);
        expect(groups(250.04)).toEqual([["an arrow's points as its freeform's path keeps them", true]]);
        expect(groups(250.2)).toEqual([['arrow points', false]]);
    });
});
