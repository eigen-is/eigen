// A loader that stands for a wait shows only after 300 ms, which the class eigen-late does in CSS. happy-dom runs no
// animation, so this pins who takes the class. EigenLoader alone shows at once, as a steady part of a page needs. What a
// late loader takes the place of, such as a button's icon, goes only as the loader shows.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
import type { ReactElement } from 'react';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const realHome = { ...(await import('@workspace/lib/home')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/home', () => ({ ...realHome, useHomeSize: () => ({ data: undefined, isLoading: true }) }));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    useHomeDataLabel: () => 'Mail',
    usePerson: () => ({ displayName: '', resolvedEmail: '', avatarSrc: '', isLoading: true }),
}));
afterAll(() => {
    mock.module('@workspace/lib/home', () => realHome);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { EigenLoader } = await import('../../components/braket');
const { Button } = await import('../../components/button');
const { StorageUsage } = await import('../../components/home');
const { LoadingState } = await import('../../components/layout/app');
const { LoadingScreen } = await import('../../components/layout/pages/loading-screen');
const { SidebarSection } = await import('../../components/layout/sidebar');
const { TooltipButton } = await import('../../components/layout/toolbar');
const { ImagePlaceholder } = await import('../../components/media');
const { UserItem } = await import('../../components/user');
const { LogOut } = await import('lucide-react');

let unmount = async () => {};
afterEach(() => unmount());

const isLate = async (element: ReactElement) => {
    const rendered = await renderInDocument(element);
    unmount = rendered.unmount;
    const loader = present(rendered.container.querySelector('[aria-label="Loading"]'), 'the loader');
    return loader.closest('.eigen-late') !== null;
};

test.each([
    ['a loading page', <LoadingState key="state" />],
    ['an app that opens', <LoadingScreen key="screen" />],
    ['a pending button', <Button key="button" pending />],
    ['a loading sidebar section', <SidebarSection key="section" title="Labels" loading />],
    ['the storage bar', <StorageUsage key="usage" budget="drive" />],
    ["a person's row", <UserItem key="person" />],
    ['an image on its way', <ImagePlaceholder key="image" missing={false} />],
])('%s shows no loader for a short wait', async (_what, element) => {
    expect(await isLate(element)).toBe(true);
});

test.each([
    ['an idle icon button keeps its icon', false],
    ['a pending icon button keeps its icon until its spinner shows', true],
])('%s', async (_what, pending) => {
    const rendered = await renderInDocument(<TooltipButton icon={LogOut} tooltipText="Sign out" pending={pending} />);
    unmount = rendered.unmount;
    const icon = rendered.container.querySelector('.lucide-log-out');
    expect(icon?.classList.contains('eigen-until-late')).toBe(pending);
    expect(rendered.container.querySelectorAll('.eigen-late')).toHaveLength(pending ? 1 : 0);
});

test('a loader that is part of the page shows at once', async () => {
    expect(await isLate(<EigenLoader />)).toBe(false);
});

test("a wait's message shows at once, beside the loader that waits", async () => {
    const rendered = await renderInDocument(<LoadingState message="Storage is responding slowly" />);
    unmount = rendered.unmount;
    const message = rendered.container.querySelector('p');
    expect(message?.textContent).toBe('Storage is responding slowly');
    expect(message?.closest('.eigen-late')).toBeNull();
});
