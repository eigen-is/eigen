// Appearance keeps the page contract, and its Save sends only what changed: an emptied size goes as null, which puts
// Eigen's own back, and a logo as a data URL. A color or a size the server would refuse, and a file that is no small
// picture, say so under their field.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { DEFAULT_APPEARANCE, LOGO_MAX_KB } from '@workspace/lib/constants/appearance';
import type { ServerAppearance } from '@workspace/lib/types/settings';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

let appearance: ServerAppearance = DEFAULT_APPEARANCE;
const save = mock(async (_body: object) => ({}));
afterEach(() => {
    appearance = DEFAULT_APPEARANCE;
    save.mockClear();
});

// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realSettings = { ...(await import('@workspace/lib/settings')) };
mock.module('@workspace/lib/settings', () => ({
    ...realSettings,
    useServerSettings: () => ({ data: { appearance }, isLoading: false }),
    useUpdateServerSettings: () => ({ mutateAsync: save, isPending: false }),
}));
afterAll(() => {
    mock.module('@workspace/lib/settings', () => realSettings);
});

const { act, createElement } = await import('react');
const router = await import('@tanstack/react-router');
const { AppearanceSettingsPage } = await import('../../../components/admin/appearance-settings');

async function openPage() {
    const root = router.createRootRoute({ component: router.Outlet });
    const page = router.createRoute({ getParentRoute: () => root, path: '/', component: AppearanceSettingsPage });
    const memory = router.createRouter({
        routeTree: root.addChildren([page]),
        history: router.createMemoryHistory({ initialEntries: ['/'] }),
    });
    await memory.load();
    return renderInDocument(createElement(router.RouterProvider, { router: memory }));
}

async function pressSave() {
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save');
    await act(async () => button?.click());
}

async function pickLogo(file: File) {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('the page drew no file input');
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await file.arrayBuffer();
    });
}

const errors = () => [...document.querySelectorAll('[role="alert"]')].map((error) => error.textContent);

test('Appearance keeps the page contract', async () => {
    await expectFormContract({
        kind: 'page',
        render: () => createElement(AppearanceSettingsPage),
        submitLabel: 'Save',
        firstField: 'Name',
        onSubmit: save,
        makeChanged: () => type('Name', 'acme'),
        makeInvalid: () => type('Accent color', 'red'),
        invalidField: 'Accent color',
    });
});

test('saves only what changed, the name trimmed and an emptied size as null', async () => {
    appearance = { ...DEFAULT_APPEARANCE, radius: 12, accentColor: '#7f22fe' };
    await openPage();
    await type('Name', ' acme ');
    await type('Round corners', '');
    await pressSave();
    expect(save.mock.calls).toEqual([[{ appearance: { name: 'acme', radius: null } }]]);
});

test('a size out of its range is not saved', async () => {
    await openPage();
    await type('Space at the sides', '500');
    await pressSave();
    expect(save).not.toHaveBeenCalled();
    expect(errors()).toEqual(['Use a whole number from 4 to 64']);
    expect(document.activeElement === field('Space at the sides')).toBe(true);
});

test('a picked logo shows at once and saves as a data URL', async () => {
    await openPage();
    await pickLogo(new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }));
    const logo = `data:image/svg+xml;base64,${btoa('<svg/>')}`;
    expect(document.querySelector('img[alt="The logo"]')?.getAttribute('src')).toBe(logo);
    await pressSave();
    expect(save.mock.calls[0][0]).toMatchObject({ appearance: { logo } });
});

test.each([
    ['a file that is no picture', new File(['x'], 'logo.html', { type: 'text/html' }), 'Use an SVG, PNG or WebP'],
    [
        'too big a picture',
        new File([new Uint8Array(LOGO_MAX_KB * 1024 + 1)], 'logo.png', { type: 'image/png' }),
        `Use a file of at most ${LOGO_MAX_KB} KB`,
    ],
])('refuses %s', async (_what, file, message) => {
    await openPage();
    await pickLogo(file);
    expect(errors()).toEqual([message]);
    expect(document.querySelector('img[alt="The logo"]')).toBeNull();
});
