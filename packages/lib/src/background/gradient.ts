// The stop list behind every gradient we paint, so CSS and SVG say the same thing. It samples the ramp in OKLab and
// hands out plain sRGB stops, so canvas, thumbnails, SVG export and PDF all show the same even ramp. A transparent end
// takes the other end's color at opacity 0, so the ramp fades out and does not pass through black. Its OKLab mix of
// two colors serves other painters too, such as a soft surface's fill where only a hex will do.

import type { ColorChannels, EigenColorName } from '../constants/colors';
import { eigenColor, hexChannels, softTone } from '../constants/colors';
import { TRANSPARENT_COLOR } from '../vector/fill';
import { round4 } from '../vector/outline';

// Opacity rides beside the color rather than inside an #rrggbbaa, because that is the shape SVG
// wants: `stop-color` plus its own `stop-opacity` attribute.
type GradientStop = { offset: number; color: string; opacity: number };

type Paint = { color: string | null; alpha: number };
type Lab = [number, number, number];

// Enough samples that the leftover per-segment sRGB error is invisible (OKLab deviates most in the
// middle, where 8 segments leave well under a just-noticeable difference), few enough that the emitted
// defs stay small.
const GRADIENT_STOP_COUNT = 9;

const BLACK: ColorChannels = { red: 0, green: 0, blue: 0, alpha: 1 };
const BLACK_HEX = '#000000';

// The stored gradient as sampled stops. CSS, SVG and WeasyPrint all interpolate two stops in sRGB, which turns red to
// blue into a washed-out gray-purple. A transparent end borrows its neighbor's color, so an
// alpha-0 stop never drags the ramp toward black and a plain lerp is all the alpha channel needs; a
// gradient transparent at both ends paints nothing, so the color there is arbitrary.
export function gradientStops(from: string, to: string, count: number = GRADIENT_STOP_COUNT): GradientStop[] {
    const start = parsePaint(from);
    const end = parsePaint(to);
    const fallback = start.color ?? end.color ?? BLACK_HEX;
    const last = Math.max(1, count - 1);
    const stops: GradientStop[] = [];
    for (let i = 0; i <= last; i++) {
        const t = i / last;
        stops.push({
            offset: round4(t),
            color: mixOklab(start.color ?? fallback, end.color ?? fallback, t),
            opacity: round4(lerp(start.alpha, end.alpha, t)),
        });
    }
    return stops;
}

// Two hex colors mixed `t` of the way from the first to the second in OKLab, as CSS's color-mix(in oklab, …) mixes
// them, as #rrggbb. A color that is no hex is black, and the alphas are left out.
export function mixOklab(from: string, to: string, t: number): string {
    const [startLab, endLab] = [from, to].map((color) => toLab(hexChannels(color, [3, 4, 6, 8]) ?? BLACK));
    return fromLab([lerp(startLab[0], endLab[0], t), lerp(startLab[1], endLab[1], t), lerp(startLab[2], endLab[2], t)]);
}

// A soft surface's fill as a hex over white, for where CSS can't mix it, such as the sheet canvas or a color a rule
// stores.
export function softHex(color: string): string {
    const tone = softTone(color);
    return mixOklab('#ffffff', tone.color, tone.percent / 100);
}

// A color at 30% over white, calmer than the color picked and stronger than a soft fill.
export function dullHex(color: string): string {
    return mixOklab('#ffffff', color, 0.3);
}

// A family's dull color, such as a color picker's dull row or a sheet scale's end: its 600's, but yellow's 300's, as
// yellow's 600 is tan.
export function dullColor(name: EigenColorName): string {
    return dullHex(eigenColor(name, name === 'yellow' ? 300 : 600));
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

// The CSS half of one gradient: the stop list `linear-gradient()` takes, positions in percent.
export function cssGradientStops(from: string, to: string): string {
    return gradientStops(from, to)
        .map((stop) => `${cssColor(stop)} ${stop.offset * 100}%`)
        .join(', ');
}

// The SVG half: the same stops as <stop> children of a <linearGradient>.
export function svgGradientStops(from: string, to: string): string {
    return gradientStops(from, to)
        .map(
            (stop) =>
                `<stop offset="${stop.offset}" stop-color="${stop.color}"${stop.opacity < 1 ? ` stop-opacity="${stop.opacity}"` : ''}/>`,
        )
        .join('');
}

function cssColor(stop: GradientStop): string {
    return stop.opacity < 1 ? `${stop.color}${hex2(stop.opacity * 255)}` : stop.color;
}

// The tokens isColorToken admits: #rgb, #rrggbb, #rrggbbaa and the transparent sentinel. The alpha is split out of
// the hex so both renderers get it in the channel they understand. Anything else is opaque black, which is what a
// browser does with a color it cannot parse.
function parsePaint(token: string): Paint {
    if (token === TRANSPARENT_COLOR) return { color: null, alpha: 0 };
    const alpha = round4((hexChannels(token, [3, 6, 8]) ?? BLACK).alpha);
    // A fully transparent hex says as little about the ramp's hue as the sentinel does, so it borrows
    // the other end's color the same way. #e60076 to #00000000 fades out instead of darkening.
    return { color: alpha === 0 ? null : token, alpha };
}

// sRGB → linear-light → LMS → OKLab, as [L, a, b] (Björn Ottosson's matrices).
function toLab({ red, green, blue }: ColorChannels): Lab {
    const r = linearize(red / 255);
    const g = linearize(green / 255);
    const b = linearize(blue / 255);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
}

function fromLab([L, A, B]: Lab): string {
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    return `#${hex2(channel(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s))}${hex2(channel(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s))}${hex2(channel(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s))}`;
}

// An sRGB channel, 0 to 1, in linear light.
export function linearize(c: number): number {
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

// Linear-light back to an sRGB byte. A mix outside the gamut is clipped per channel, the way a browser
// clips a gradient it cannot represent.
function channel(c: number): number {
    const encoded = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.min(255, Math.max(0, encoded * 255));
}

function hex2(value: number): string {
    return Math.round(value).toString(16).padStart(2, '0');
}
