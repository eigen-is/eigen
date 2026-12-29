// The look a server's owner picked on Admin's Appearance page, as the stylesheet every page loads before it draws, so
// no page shows Eigen's own look first. It sets variables the shared stylesheets draw with, such as the primary color
// or the gutter, and writes the server's name and logo over "eigen" in the wordmark, also in a page that was built
// ahead of time. The owner's own CSS comes last. What the owner left alone is not in it, so Eigen's own value holds.

import { APP_COLOR_VARIABLES, APPEARANCE_SIZE_KEYS, APPEARANCE_SIZES } from '@workspace/lib/constants/appearance';
import { darkenColor, hexChannels, lightenColor } from '@workspace/lib/constants/colors';
import type { AppearanceSizes, ServerAppearance } from '@workspace/lib/types/settings';

// The least contrast WCAG asks of text, since a link and the open page in a sidebar are written in the accent.
const MIN_CONTRAST = 4.5;
const LIGHT_PAGE = '#ffffff';
// The dark theme's --background.
const DARK_PAGE = '#181818';

// The server's name in words, such as for the tab. A server with only a logo is in words its organization.
export function brandName({ name, logo }: ServerAppearance, orgName: string): string {
    return name || (logo ? orgName : 'eigen');
}

export function lookCss(appearance: ServerAppearance, orgName: string, customCss: boolean): string {
    const { accentColor, accentInApps, radius, topbarLine, computer, phone, css } = appearance;
    const light = accentColor && readableAccent(accentColor, LIGHT_PAGE);
    const dark = accentColor && readableAccent(accentColor, DARK_PAGE);
    // One color in both themes, as the apps' own colors are.
    const appColors = accentInApps && light ? APP_COLOR_VARIABLES.map((variable) => `${variable}: ${light}`) : [];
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
        ...wordmark(appearance, orgName),
        // Last, so a brace the owner forgot to close leaves the settings alone.
        customCss ? css : '',
    ]
        .filter(Boolean)
        .join('\n');
}

// BrandName draws an empty logo and the word "eigen", which these rules fill and replace.
function wordmark(appearance: ServerAppearance, orgName: string): string[] {
    const { name, logo } = appearance;
    if (!name && !logo) return [];
    // Relative to the stylesheet, so it holds under whatever path the API has.
    const image = `url("logo?v=${Bun.hash(logo).toString(36)}")`;
    return [
        rule('.eigen-brand-word', ['display: none']),
        name && rule('.eigen-brand::after', [`content: ${cssString(name)}`]),
        // A browser that knows no alternative text keeps the first of the two.
        logo &&
            rule('.eigen-brand-logo', [
                'display: inline-block',
                `content: ${image}`,
                `content: ${image} / ${cssString(name ? '' : brandName(appearance, orgName))}`,
                ...(name ? ['margin-right: 0.3em'] : []),
            ]),
    ];
}

function cssString(text: string): string {
    return `"${text.replace(/["\\\p{Cc}]/gu, (character) => `\\${character.charCodeAt(0).toString(16)} `)}"`;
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
