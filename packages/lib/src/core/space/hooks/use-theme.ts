// The theme the user draws every app in, such as the one ThemeProvider puts on the page or the one the
// Preferences page and the avatar menu pick. A pick shows at once and saves to the settings in the
// background, so it follows the user to every device. This browser's copy draws it before they load.

import { THEME_COPY_KEY } from '@workspace/lib/constants/theme';
import type { UserTheme } from '@workspace/lib/types/settings';
import { isUserTheme, themeOf } from '@workspace/lib/types/settings';
import type { SettingWithCopy } from './use-setting-with-copy';
import { useSettingWithCopy } from './use-setting-with-copy';

// Read through themeOf, so a user who never picked one replaces the copy another user of this browser left.
const THEME: SettingWithCopy<UserTheme> = {
    copyKey: () => THEME_COPY_KEY,
    read: themeOf,
    patch: (theme) => ({ theme }),
    parse: (copy) => (isUserTheme(copy) ? copy : undefined),
    serialize: (theme) => theme,
};

export function useTheme(): { theme: UserTheme; setTheme: (theme: UserTheme) => void; toggleTheme: () => void } {
    const { value, save } = useSettingWithCopy(THEME);
    const theme = value ?? themeOf(undefined);
    return {
        theme,
        setTheme: (next) => {
            if (next !== theme) save(next);
        },
        // From what is on the screen, so a first toggle from System shows.
        toggleTheme: () => save(isDarkTheme(theme) ? 'light' : 'dark'),
    };
}

export function isDarkTheme(theme: UserTheme): boolean {
    return theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
}
