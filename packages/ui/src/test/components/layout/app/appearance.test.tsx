// The look the owner saved, as a page draws it: the wordmark starts with the server's name, its logo or both, and
// the owner's CSS comes after the settings, but never in Admin, where a rule that hides the page is undone.

import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { DEFAULT_APPEARANCE } from '@workspace/lib/constants/appearance';
import type { ServerAppearance } from '@workspace/lib/types/settings';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

let appearance: ServerAppearance = DEFAULT_APPEARANCE;
const LOGO = 'data:image/png;base64,AAAA';
const realQuery = { ...(await import('@tanstack/react-query')) };
mock.module('@tanstack/react-query', () => ({
    ...realQuery,
    useQuery: () => ({ data: { orgName: 'Acme Inc', appearance } }),
}));
afterAll(() => {
    mock.module('@tanstack/react-query', () => realQuery);
});

const { BrandName } = await import('../../../../components/braket');
const { AppearanceStyle } = await import('../../../../components/layout/app/appearance-style');

beforeEach(() => {
    appearance = DEFAULT_APPEARANCE;
});

test.each([
    ['nothing', {}, 'eigen', null],
    ['a name', { name: 'acme' }, 'acme', null],
    ['a name and a logo', { name: 'acme', logo: LOGO }, 'acme', ''],
    ['only a logo, which is read out as the organization', { logo: LOGO }, '', 'Acme Inc'],
])('with %s set the wordmark shows it', async (_what, set, text, alt) => {
    appearance = { ...DEFAULT_APPEARANCE, ...set };
    const { container } = await renderInDocument(<BrandName />);
    expect(container.textContent).toBe(text);
    expect(container.querySelector('img')?.getAttribute('alt') ?? null).toBe(alt);
});

test("the owner's CSS comes last, and Admin leaves it out but keeps the settings", async () => {
    appearance = { ...DEFAULT_APPEARANCE, radius: 12, css: 'body { display: none; }' };
    const styles = async (customCss: boolean) => {
        const { container, unmount } = await renderInDocument(<AppearanceStyle customCss={customCss} />);
        const drawn = [...container.querySelectorAll('style')].map((style) => style.textContent);
        await unmount();
        return drawn;
    };
    expect(await styles(true)).toEqual([':root { --radius: 12px; }', 'body { display: none; }']);
    expect(await styles(false)).toEqual([':root { --radius: 12px; }']);
});
