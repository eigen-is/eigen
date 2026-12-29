// A saved look shows on the page that saved it: the page's look stylesheet is read again, and the old one stays until
// the new one is there. A save of other settings leaves it alone.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { renderHook } from '../../../render-hook';
import { installTransferHarness, trackingClient } from '../../../transfer-harness';

installTransferHarness();

const realApiModule = await import('../../../../core/api');
mock.module('../../../../core/api', () => ({
    ...realApiModule,
    settingsApi: { server: { put: async () => ({ data: {}, error: null, status: 200 }) } },
}));
afterAll(() => {
    mock.module('../../../../core/api', () => realApiModule);
});

const { act } = await import('react');
const { useUpdateServerSettings } = await import('../../../../core/settings/hooks/use-server-settings');

const looks = () => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];

afterEach(() => {
    for (const link of looks()) link.remove();
});

async function save(body: Parameters<ReturnType<typeof useUpdateServerSettings>['mutateAsync']>[0]) {
    const link = document.createElement('link');
    Object.assign(link, { rel: 'stylesheet', id: 'eigen-look', href: 'http://localhost/p/look.css?custom=off' });
    document.body.append(link);
    const { latest, unmount } = await renderHook(() => useUpdateServerSettings(), trackingClient().queryClient);
    await act(async () => {
        await latest.mutateAsync(body);
    });
    await unmount();
    return link;
}

test('a saved look replaces the old one once it has loaded', async () => {
    const old = await save({ appearance: { name: 'acme' } });
    const [first, next] = looks();
    expect(first).toBe(old);
    expect(next?.href).toStartWith('http://localhost/p/look.css?custom=off&saved=');
    next?.dispatchEvent(new window.Event('load'));
    expect(looks()).toEqual(next ? [next] : []);
});

test('other settings leave the look alone', async () => {
    const old = await save({ sharing: { publicLinks: false } });
    expect(looks()).toEqual([old]);
});
