// A canvas that keeps what each pixel shows, since happy-dom's paints nothing: a pixel holds the color painted on it
// last, and for a text the text too. It paints upright rectangles, lines and polygons without antialiasing, a text as a
// box over its ink, and honors a clip and a copy from another such canvas. Its CSS variables are the ones given.

type Ink = string | undefined;
type Point = [x: number, y: number];
type Area = { x0: number; y0: number; x1: number; y1: number };

const ASCENT = 8;
const DESCENT = 2;
const LETTER = 7;

class Path {
    public readonly lines: Point[][] = [];
    public readonly rects: Area[] = [];

    public moveTo(x: number, y: number) {
        this.lines.push([[x, y]]);
    }

    public lineTo(x: number, y: number) {
        this.lines.at(-1)?.push([x, y]);
    }

    public rect(x: number, y: number, width: number, height: number) {
        this.rects.push({ x0: x, y0: y, x1: x + width, y1: y + height });
    }

    public closePath() {}
}

const inks = new WeakMap<object, PixelContext>();

class PixelContext {
    public fillStyle = '#000000';
    public strokeStyle = '#000000';
    public font = '';
    public textBaseline = 'alphabetic';
    public textAlign = 'start';
    public lineWidth = 1;
    public lineCap = 'butt';
    public lineJoin = 'miter';
    public globalAlpha = 1;
    public globalCompositeOperation = 'source-over';
    public readonly pixels: Ink[] = [];
    private path = new Path();
    private clipped: Area = { x0: 0, y0: 0, x1: Infinity, y1: Infinity };
    private readonly saved: Area[] = [];

    public constructor(public readonly canvas: HTMLCanvasElement) {}

    public scale() {}
    public setLineDash() {}

    public save() {
        this.saved.push(this.clipped);
    }

    public restore() {
        this.clipped = this.saved.pop() ?? this.clipped;
    }

    public beginPath() {
        this.path = new Path();
    }

    public closePath() {}

    public moveTo(x: number, y: number) {
        this.path.moveTo(x, y);
    }

    public lineTo(x: number, y: number) {
        this.path.lineTo(x, y);
    }

    public rect(x: number, y: number, width: number, height: number) {
        this.path.rect(x, y, width, height);
    }

    public clip() {
        for (const { x0, y0, x1, y1 } of this.path.rects) {
            const held = this.clipped;
            this.clipped = {
                x0: Math.max(held.x0, x0),
                y0: Math.max(held.y0, y0),
                x1: Math.min(held.x1, x1),
                y1: Math.min(held.y1, y1),
            };
        }
    }

    public clearRect(x: number, y: number, width: number, height: number) {
        this.paint({ x0: x, y0: y, x1: x + width, y1: y + height }, () => undefined);
    }

    public fillRect(x: number, y: number, width: number, height: number) {
        this.paint({ x0: x, y0: y, x1: x + width, y1: y + height }, () => this.fillStyle);
    }

    public strokeRect(x: number, y: number, width: number, height: number) {
        const corners: Point[] = [
            [x, y],
            [x + width, y],
            [x + width, y + height],
            [x, y + height],
            [x, y],
        ];
        this.strokeLine(corners);
    }

    public stroke(path = this.path) {
        for (const line of path.lines) this.strokeLine(line);
    }

    // A pixel is inside a polygon when a ray from its middle crosses the outline an odd number of times.
    public fill() {
        for (const line of this.path.lines) {
            const xs = line.map(([x]) => x);
            const ys = line.map(([, y]) => y);
            const area = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
            this.paint(area, (x, y, held) => {
                const crossed = line.filter(([ax, ay], at) => {
                    const [bx, by] = line[(at + 1) % line.length];
                    return ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay);
                });
                return crossed.length % 2 === 1 ? this.fillStyle : held;
            });
        }
    }

    public fillText(text: string, x: number, y: number) {
        const top = this.textBaseline === 'top' ? y : y - ASCENT;
        const area = { x0: x, y0: top, x1: x + text.length * LETTER, y1: top + ASCENT + DESCENT };
        this.paint(area, () => `${this.fillStyle} ${text}`);
    }

    public measureText(text: string) {
        return { width: text.length * LETTER, actualBoundingBoxAscent: ASCENT, actualBoundingBoxDescent: DESCENT };
    }

    // Sizes that differ from the target's would scale, which no painter does.
    public drawImage(source: object, fromX: number, fromY: number, w: number, h: number, x: number, y: number) {
        const from = inks.get(source);
        if (!from) throw new Error('no pixels to copy');
        const { width } = this.canvas;
        const pixels = [...from.pixels];
        this.paint({ x0: x, y0: y, x1: x + w, y1: y + h }, (px, py) => {
            return pixels[Math.floor(py - y + fromY) * width + Math.floor(px - x + fromX)];
        });
    }

    public at(x: number, y: number): Ink {
        return this.pixels[y * this.canvas.width + x];
    }

    // The rows of pixels from `top` to `bottom`, end exclusive.
    public rows(top: number, bottom: number): Ink[] {
        return Array.from({ length: (bottom - top) * this.canvas.width }, (_, at) =>
            this.at(at % this.canvas.width, top + Math.floor(at / this.canvas.width)),
        );
    }

    private strokeLine(line: Point[]) {
        const half = this.lineWidth / 2;
        for (const [at, [x1, y1]] of line.entries()) {
            const [x0, y0] = line[at - 1] ?? [x1, y1];
            const length = Math.hypot(x1 - x0, y1 - y0);
            if (length === 0) continue;
            // A line has no width along itself, and a slanted one fills only part of the rectangle around it.
            const [padX, padY] = [y0 === y1 ? 0 : half, x0 === x1 ? 0 : half];
            const area = {
                x0: Math.min(x0, x1) - padX,
                y0: Math.min(y0, y1) - padY,
                x1: Math.max(x0, x1) + padX,
                y1: Math.max(y0, y1) + padY,
            };
            this.paint(area, (x, y, held) => {
                const away = Math.abs((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0)) / length;
                return away <= half ? this.strokeStyle : held;
            });
        }
    }

    // Gives each pixel in view whose middle lies in the area what `ink` says of it.
    private paint({ x0, y0, x1, y1 }: Area, ink: (x: number, y: number, held: Ink) => Ink) {
        const { width, height } = this.canvas;
        const { clipped } = this;
        const first = (from: number, clip: number) => Math.ceil(Math.max(from, clip, 0) - 0.5);
        const end = (to: number, clip: number, size: number) => Math.ceil(Math.min(to, clip, size) - 0.5);
        for (let y = first(y0, clipped.y0); y < end(y1, clipped.y1, height); y += 1) {
            for (let x = first(x0, clipped.x0); x < end(x1, clipped.x1, width); x += 1) {
                const at = y * width + x;
                this.pixels[at] = ink(x + 0.5, y + 0.5, this.pixels[at]);
            }
        }
    }
}

Object.assign(globalThis, { Path2D: Path });

export function pixelCanvas(width: number, height: number, variables: Readonly<Record<string, string>> = {}) {
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    for (const [name, value] of Object.entries(variables)) canvas.style.setProperty(name, value);
    const ink = new PixelContext(canvas);
    inks.set(canvas, ink);
    Object.assign(canvas, { getContext: () => ink });
    // Computed styles need an element in the page.
    if (Object.keys(variables).length > 0) document.body.append(canvas);
    return { canvas, ink };
}
