// A settings page of the Admin app shows its form once the settings are there. When they fail to load it says so, where
// a loader would turn forever; a failed refetch keeps the form and the draft in it.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const WAITLIST = { onboarding: { waitlist: { enabled: true } } };
let query: { data?: typeof WAITLIST; isError: boolean };
// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realSettings = { ...(await import('@workspace/lib/settings')) };
mock.module('@workspace/lib/settings', () => ({ ...realSettings, useServerSettings: () => query }));
afterAll(() => {
    mock.module('@workspace/lib/settings', () => realSettings);
});

const { createElement } = await import('react');
const { ServerSettingsLoaded } = await import('../../../components/admin/server-settings-loaded');

let unmount = async () => {};
afterEach(() => unmount());

test.each([
    ['loading', { isError: false }, []],
    ['failed', { isError: true }, ['Could not load the server settings.']],
    ['loaded', { data: WAITLIST, isError: false }, ['waitlist on']],
    ['loaded, and a refetch failed', { data: WAITLIST, isError: true }, ['waitlist on']],
])('%s', async (_state, state, shown) => {
    query = state;
    const rendered = await renderInDocument(
        createElement(ServerSettingsLoaded, {
            children: (settings) => (settings.onboarding.waitlist.enabled ? 'waitlist on' : 'waitlist off'),
        }),
    );
    unmount = rendered.unmount;
    const texts = ['Could not load the server settings.', 'waitlist on'];
    expect(texts.filter((text) => rendered.container.textContent?.includes(text))).toEqual(shown);
});
