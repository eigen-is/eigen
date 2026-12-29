// What the owner may change about how this server looks, on Admin's Appearance page: the limits its form and the
// settings route share, the sizes it offers with Eigen's own value for each screen, and the look of a server nobody
// changed.

import type { ServerAppearance } from '../types/settings';

export const BRAND_NAME_MAX_LENGTH = 24;
export const CUSTOM_CSS_MAX_LENGTH = 20_000;

// The logo travels inside the public config, which every page asks for, so it has to stay small.
export const LOGO_MAX_KB = 64;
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
