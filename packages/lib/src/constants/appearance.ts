// What the owner may change about how this server looks, on Admin's Appearance page: the limits its form and the
// settings route share, the sizes it offers with Eigen's own value for each screen, the variables an accent color for
// every app sets, and the look of a server nobody changed.

import type { ServerAppearance } from '../types/settings';

export const BRAND_NAME_MAX_LENGTH = 24;
export const CUSTOM_CSS_MAX_LENGTH = 20_000;

export const LOGO_MAX_KB = 256;
export const LOGO_TYPES = ['image/svg+xml', 'image/png', 'image/webp'] as const;

export const RADIUS_MAX = 24;
export const RADIUS_DEFAULT = 6;

export const APPEARANCE_SIZE_KEYS = ['gutterX', 'gutterY', 'topbar', 'toolbar'] as const;

// Each is a variable of layout.css, and its own value per screen is the one that file gives it.
export const APPEARANCE_SIZES = {
    gutterX: { label: 'Space at the sides', variable: '--app-gutter-x', min: 4, max: 64, computer: 20, phone: 16 },
    gutterY: { label: 'Space above and below', variable: '--app-gutter-y', min: 4, max: 64, computer: 12, phone: 12 },
    topbar: { label: 'Top bar height', variable: '--app-topbar-h', min: 40, max: 96, computer: 48, phone: 48 },
    toolbar: { label: 'Toolbar height', variable: '--app-toolbar-h', min: 40, max: 96, computer: 48, phone: 48 },
} as const;

// The color of every app in the registry, which the API can't read, as it holds React icons.
export const APP_COLOR_VARIABLES = [
    'admin',
    'calendar',
    'chat',
    'contacts',
    'docs',
    'drive',
    'mail',
    'sheets',
    'slides',
    'space',
    'stickies',
    'vector',
].map((app) => `--app-${app}-color`);

const OWN_SIZES = { gutterX: null, gutterY: null, topbar: null, toolbar: null };

export const DEFAULT_APPEARANCE: ServerAppearance = {
    name: '',
    logo: '',
    accentColor: '',
    accentInApps: false,
    radius: null,
    topbarLine: false,
    computer: OWN_SIZES,
    phone: OWN_SIZES,
    css: '',
};
