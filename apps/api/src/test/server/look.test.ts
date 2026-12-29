import { describe, expect, test } from 'bun:test';
import { DEFAULT_APPEARANCE } from '@workspace/lib/constants/appearance';
import { lookCss } from '../../lib/config/look';

const cssOf = (appearance: Partial<typeof DEFAULT_APPEARANCE>) =>
    lookCss({ ...DEFAULT_APPEARANCE, ...appearance }, 'Acme Inc', true);
const primaries = (css: string) => [...css.matchAll(/--primary: (#\w+)/g)].map((match) => match[1]);

describe('lookCss', () => {
    test('a server nobody changed draws no rule', () => {
        expect(cssOf({})).toBe('');
    });

    test('a size for a computer never reaches a phone, nor the other way round', () => {
        const css = cssOf({
            computer: { ...DEFAULT_APPEARANCE.computer, gutterX: 32 },
            phone: { ...DEFAULT_APPEARANCE.phone, topbar: 56 },
        });
        expect(css.split('\n')).toEqual([
            '@media screen and (min-width: 769px) { :root { --app-gutter-x: 32px; } }',
            '@media screen and (max-width: 768px) { :root { --app-topbar-h: 56px; } }',
        ]);
    });

    test('square corners are a size too', () => {
        expect(cssOf({ radius: 0 })).toBe(':root { --radius: 0px; }');
    });

    test('a pale accent darkens on the light page, a dark one lightens on the dark page', () => {
        const [paleOnLight, paleOnDark] = primaries(cssOf({ accentColor: '#ffdf20' }));
        expect(paleOnLight).not.toBe('#ffdf20');
        expect(paleOnDark).toBe('#ffdf20');
        const [navyOnLight, navyOnDark] = primaries(cssOf({ accentColor: '#162456' }));
        expect(navyOnLight).toBe('#162456');
        expect(navyOnDark).not.toBe('#162456');
    });

    test('only the switch makes every app wear the accent', () => {
        expect(cssOf({ accentColor: '#7f22fe' })).not.toContain('--app-mail-color');
        const css = cssOf({ accentColor: '#7f22fe', accentInApps: true });
        expect(css).toContain('--app-mail-color: #7f22fe');
        expect(css).toContain('--app-admin-color: #7f22fe');
        expect(cssOf({ accentInApps: true })).toBe('');
    });

    test('a name replaces the word eigen, and cannot break out of its string', () => {
        const css = cssOf({ name: 'a"b\\c' });
        expect(css).toContain('.eigen-brand-word { display: none; }');
        expect(css).toContain('.eigen-brand::after { content: "a\\22 b\\5c c"; }');
        expect(css).not.toContain('.eigen-brand-logo');
    });

    test('a logo alone is read out as the organization, beside a name it is silent', () => {
        const logo = 'data:image/png;base64,AAAA';
        expect(cssOf({ logo })).toMatch(/content: url\("logo\?v=\w+"\) \/ "Acme Inc"/);
        expect(cssOf({ logo, name: 'acme' })).toMatch(/content: url\("logo\?v=\w+"\) \/ ""/);
    });
});
