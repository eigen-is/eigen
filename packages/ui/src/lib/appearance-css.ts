// The CSS of the look a server's owner picked on Admin's Appearance page. It only sets variables the shared stylesheets
// already draw with, such as the primary color or the gutter, so every app follows and no component knows of it. What
// the owner left alone is not in it, so Eigen's own value holds.

import { adminApp, apps } from '@workspace/lib/apps';
import { APPEARANCE_SIZE_KEYS, APPEARANCE_SIZES } from '@workspace/lib/constants/appearance';
import { darkenColor, hexChannels, lightenColor } from '@workspace/lib/constants/colors';
import type { AppearanceSizes, ServerAppearance } from '@workspace/lib/types/settings';

// The least contrast WCAG asks of text, since a link and the open page in a sidebar are written in the accent.
const MIN_CONTRAST = 4.5;
const LIGHT_PAGE = '#ffffff';
// The dark theme's --background.
const DARK_PAGE = '#181818';

export function appearanceCss(appearance: ServerAppearance): string {
    const { accentColor, accentInApps, radius, topbarLine, computer, phone } = appearance;
    const light = accentColor && readableAccent(accentColor, LIGHT_PAGE);
    const dark = accentColor && readableAccent(accentColor, DARK_PAGE);
    // One color in both themes, as the apps' own colors are.
    const appColors = accentInApps && light ? [...apps, adminApp].map((app) => `${appVariable(app)}: ${light}`) : [];
    return [
        rule(':root', [
            ...accentVariables(light),
            ...appColors,
            ...(radius === null ? [] : [`--radius: ${radius}px`]),
            ...(topbarLine ? ['--app-topbar-line: 1px'] : []),
        ]),
        rule('.dark', accentVariables(dark)),
        // The two sides of useIsMobile, so a size for one screen never reaches the other.
        media('screen and (min-width: 769px)', sizeVariables(computer)),
        media('screen and (max-width: 768px)', sizeVariables(phone)),
    ]
        .filter(Boolean)
        .join('\n');
}

function accentVariables(accent: string): string[] {
    if (!accent) return [];
    return [`--primary: ${accent}`, `--primary-foreground: ${textOn(accent)}`, `--ring: ${accent}`];
}

// The picked color, moved toward black on the light page or white on the dark one until it reads there, so a pale
// yellow or a navy works too.
function readableAccent(color: string, page: string): string {
    const toward = page === LIGHT_PAGE ? darkenColor : lightenColor;
    for (let amount = 0; amount < 1; amount += 0.05) {
        const moved = toward(color, amount);
        if (contrast(moved, page) >= MIN_CONTRAST) return moved;
    }
    return color;
}

function textOn(accent: string): string {
    return contrast(accent, '#ffffff') >= MIN_CONTRAST ? '#ffffff' : '#000000';
}

function contrast(a: string, b: string): number {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
}

// WCAG's relative luminance.
function luminance(hex: string): number {
    const channels = hexChannels(hex, [6]);
    if (!channels) return 0;
    const [red, green, blue] = [channels.red, channels.green, channels.blue].map((channel) => {
        const share = channel / 255;
        return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

// The registry names each app's color as var(--app-mail-color).
function appVariable(app: { color: string }): string {
    return app.color.slice('var('.length, -1);
}

function sizeVariables(sizes: AppearanceSizes): string[] {
    return APPEARANCE_SIZE_KEYS.flatMap((key) =>
        sizes[key] === null ? [] : [`${APPEARANCE_SIZES[key].variable}: ${sizes[key]}px`],
    );
}

function rule(selector: string, declarations: string[]): string {
    return declarations.length > 0 ? `${selector} { ${declarations.join('; ')}; }` : '';
}

function media(query: string, declarations: string[]): string {
    return declarations.length > 0 ? `@media ${query} { ${rule(':root', declarations)} }` : '';
}
