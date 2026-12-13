// Landing page keeps the page contract, and its Save sends only the landing settings, each link trimmed and given
// https:// when it has no scheme. Each link's remove button is named after the link: its title, its URL when the
// title is empty, or "empty link" for a row with neither, so a screen reader hears which one goes.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { ServerSettings } from '@workspace/lib/types/settings';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const LANDING: ServerSettings['landing'] = {
    links: [
        { title: 'Docs', url: 'https://docs.example.com' },
        { title: ' ', url: 'https://blog.example.com' },
    ],
    showInstall: false,
};
let landing = LANDING;
const save = mock(async (_body: object) => ({}));
afterEach(() => {
    landing = LANDING;
    save.mockClear();
});

// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realSettings = { ...(await import('@workspace/lib/settings')) };
mock.module('@workspace/lib/settings', () => ({
    ...realSettings,
    useServerSettings: () => ({ data: { landing }, isLoading: false }),
    useUpdateServerSettings: () => ({ mutateAsync: save, isPending: false }),
}));
afterAll(() => {
    mock.module('@workspace/lib/settings', () => realSettings);
});

const { act, createElement } = await import('react');
const router = await import('@tanstack/react-router');
const { LandingPageSettingsPage } = await import('../../../components/admin/landing-page-settings');

async function openPage() {
    const root = router.createRootRoute({ component: router.Outlet });
    const page = router.createRoute({ getParentRoute: () => root, path: '/', component: LandingPageSettingsPage });
    const memory = router.createRouter({
        routeTree: root.addChildren([page]),
        history: router.createMemoryHistory({ initialEntries: ['/'] }),
    });
    await memory.load();
    return renderInDocument(createElement(router.RouterProvider, { router: memory }));
}

const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);

test('Landing page keeps the page contract', async () => {
    // With no links, the switch is the page's first field: a link's boxes have only placeholders.
    landing = { links: [], showInstall: false };
    await expectFormContract({
        kind: 'page',
        render: () => createElement(LandingPageSettingsPage),
        submitLabel: 'Save',
        firstField: 'Show install section',
        onSubmit: save,
        makeChanged: () => act(async () => field('Show install section').click()),
    });
});

test("each landing link's remove button is named after the link's title, else its URL", async () => {
    const { container } = await openPage();
    const buttonNamed = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);

    expect(buttonNamed('Remove Docs')).not.toBeNull();
    expect(buttonNamed('Remove https://blog.example.com')).not.toBeNull();
    expect(buttonNamed('Remove')).toBeNull();

    const addButton = button('Add button');
    if (!addButton) throw new Error('the page drew no Add button');
    await act(async () => addButton.click());
    expect(buttonNamed('Remove empty link')).not.toBeNull();
});

test('a new link saves trimmed with https:// added, and a row without a title is dropped', async () => {
    landing = { links: [], showInstall: false };
    await openPage();
    await act(async () => button('Add button')?.click());
    await act(async () => button('Add button')?.click());
    const [title] = document.querySelectorAll<HTMLInputElement>('input[placeholder="Title"]');
    const [url] = document.querySelectorAll<HTMLInputElement>('input[placeholder="https://..."]');
    if (!title || !url) throw new Error('the page drew no link row');
    await type(title, ' Status ');
    await type(url, 'status.example.com ');
    await act(async () => button('Save')?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(save.mock.calls).toEqual([
        [{ landing: { links: [{ title: 'Status', url: 'https://status.example.com' }] } }],
    ]);
});
