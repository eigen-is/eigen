// The picture of a person or a team without a photo: a wave in a round box, in one of Eigen's accent colors. Its shape
// is a mix of two eigenmodes, the standing waves of a round drum, so everyone is a vector in one small eigenspace. A
// person shows the wave itself and a team its strength, as glowing spots on a darker ground. The modes are computed
// once, as the server starts. A picture is then one pass over stored numbers and a small WebP, under a millisecond, so
// the public avatar route draws it for each request and stores nothing.

import { EIGEN_ACCENT_COLORS_SHUFFLED, EIGEN_COLORS, hexChannels } from '@workspace/lib/constants/colors';
import sharp from 'sharp';

// A wave is smooth, so a browser scales this up to a contact's big picture without a visible pixel. Every doubling
// makes the file four times as big.
const SIZE = 64;

// How often each mode goes around the center, and the zero of its Bessel function that falls on the rim. The first
// three have little to see of their own, so they only ever join another.
const MODES = [
    { turns: 0, rim: 2.4048 },
    { turns: 0, rim: 5.5201 },
    { turns: 0, rim: 8.6537 },
    { turns: 1, rim: 3.8317 },
    { turns: 1, rim: 7.0156 },
    { turns: 2, rim: 5.1356 },
    { turns: 2, rim: 8.4172 },
    { turns: 3, rim: 6.3802 },
    { turns: 3, rim: 9.761 },
    { turns: 4, rim: 7.5883 },
    { turns: 5, rim: 8.7715 },
].map(drawMode);
const PLAIN_MODES = 3;

// The steps of one color family a picture runs through. For a person a valley is dark, the wave at rest is the accent
// itself and a crest is light. For a team the wave at rest is dark and a crest or a valley is light, and the curve keeps
// the light to the tops.
const PERSON_RAMP = { steps: [9, 7, 5, 4, 2], curve: 1 };
const TEAM_RAMP = { steps: [8, 6, 5, 3], curve: 1.3 };

// How far the grain moves a pixel along the 256 colors of a ramp, from its darkest to its lightest grain.
const GRAIN = 24;

// One palette for each accent, in the order userColor counts them.
const PERSON_PALETTES = EIGEN_ACCENT_COLORS_SHUFFLED.map(({ value }) => colorRamp(value, PERSON_RAMP));
const TEAM_PALETTES = EIGEN_ACCENT_COLORS_SHUFFLED.map(({ value }) => colorRamp(value, TEAM_RAMP));

// The same grain in every picture, so one person's picture never changes, not even after a restart.
const grain = Float32Array.from({ length: SIZE * SIZE }, seededRandom(1)).map((value) => (value - 0.5) * GRAIN);

// A picture is done with its wave before its WebP is made, so every picture can use the same memory.
const wave = new Float32Array(SIZE * SIZE);

// The same seed always draws the same picture, in the color userColor gives that person's cursor.
export function drawPersonAvatar(seed: number): Promise<Buffer> {
    const peak = mixWave(seed);
    const scale = (127.5 - GRAIN / 2) / peak;
    return webp(PERSON_PALETTES[seed % PERSON_PALETTES.length], (height) => height * scale + 127.5);
}

export function drawTeamAvatar(seed: number): Promise<Buffer> {
    const peak = mixWave(seed);
    const scale = (255 - GRAIN) / peak;
    return webp(TEAM_PALETTES[seed % TEAM_PALETTES.length], (height) => Math.abs(height) * scale + GRAIN / 2);
}

// Fills the wave for this seed and returns its greatest height.
function mixWave(seed: number): number {
    const random = seededRandom(seed);
    const first = MODES[PLAIN_MODES + Math.floor(random() * (MODES.length - PLAIN_MODES))];
    // Two modes with as many turns bend each other into a pinwheel, and one with four arms reads as a swastika.
    const others = MODES.filter(({ turns }) => turns !== first.turns);
    const second = others[Math.floor(random() * others.length)];
    const a = turned(first, 1, random());
    const b = turned(second, 0.45 + 0.5 * random(), random());

    let peak = 0;
    for (let i = 0; i < wave.length; i++) {
        const height = a.cos[i] * a.x + a.sin[i] * a.y + b.cos[i] * b.x + b.sin[i] * b.y;
        wave[i] = height;
        peak = Math.max(peak, Math.abs(height));
    }
    return peak;
}

function webp(palette: Buffer, colorAt: (height: number) => number): Promise<Buffer> {
    const pixels = Buffer.alloc(SIZE * SIZE * 3);
    for (let i = 0; i < wave.length; i++) {
        const color = Math.trunc(colorAt(wave[i]) + grain[i]) * 3;
        palette.copy(pixels, i * 3, color, color + 3);
    }
    return sharp(pixels, { raw: { width: SIZE, height: SIZE, channels: 3 } })
        .webp({ quality: 80 })
        .toBuffer();
}

// A mode turned around the center by a part of a full circle. One that looks the same from every side flips instead.
function turned({ turns, cos, sin }: ReturnType<typeof drawMode>, weight: number, part: number) {
    if (turns === 0) return { cos, sin, x: part < 0.5 ? weight : -weight, y: 0 };
    const angle = part * 2 * Math.PI;
    return { cos, sin, x: weight * Math.cos(angle), y: weight * Math.sin(angle) };
}

// The height of a mode at every pixel, at most 1, and the same mode a quarter wave further around.
function drawMode({ turns, rim }: { turns: number; rim: number }) {
    const cos = new Float32Array(SIZE * SIZE);
    const sin = new Float32Array(SIZE * SIZE);
    const steps = 256;
    const heights = Array.from({ length: steps }, (_, i) => bessel(turns, (rim * i) / steps));
    const peak = Math.max(...heights.map(Math.abs));
    for (let i = 0; i < cos.length; i++) {
        const x = (((i % SIZE) + 0.5) / SIZE) * 2 - 1;
        const y = ((Math.floor(i / SIZE) + 0.5) / SIZE) * 2 - 1;
        // Beyond the rim, in the corners, the wave is at rest.
        const height = (heights[Math.round(Math.hypot(x, y) * steps)] ?? 0) / peak;
        const angle = turns * Math.atan2(y, x);
        cos[i] = height * Math.cos(angle);
        sin[i] = height * Math.sin(angle);
    }
    return { turns, cos, sin };
}

// The Bessel function of the first kind, by its integral.
function bessel(order: number, x: number): number {
    const steps = 64;
    let sum = 0;
    for (let i = 0; i < steps; i++) {
        const t = ((i + 0.5) * Math.PI) / steps;
        sum += Math.cos(order * t - x * Math.sin(t));
    }
    return sum / steps;
}

// Mulberry32, which turns seeds that differ by one bit into unrelated numbers from 0 to 1.
function seededRandom(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
    };
}

// 256 colors through the steps of an accent's family, three bytes each.
function colorRamp(accent: string, { steps, curve }: typeof PERSON_RAMP): Buffer {
    const family = EIGEN_COLORS.find((colors) => colors.some(({ value }) => value === accent)) ?? [];
    const stops = steps.flatMap((step) => hexChannels(family[step].value, [6]) ?? []);
    const ramp = Buffer.alloc(256 * 3);
    for (let i = 0; i < 256; i++) {
        const at = (i / 255) ** curve * (stops.length - 1);
        const from = stops[Math.floor(at)];
        const to = stops[Math.ceil(at)];
        const part = at % 1;
        ramp[i * 3] = Math.round(from.red + (to.red - from.red) * part);
        ramp[i * 3 + 1] = Math.round(from.green + (to.green - from.green) * part);
        ramp[i * 3 + 2] = Math.round(from.blue + (to.blue - from.blue) * part);
    }
    return ramp;
}
