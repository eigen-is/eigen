// The one read of the demo flag. A demo server's landing page is prerendered as a demo, so before the config lands
// the hook reports what the page was prerendered as, and the config decides once it is there.
import { afterEach, describe, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { publicKeys } from '../../../../core/public/hooks/keys';
import { setPrerenderedDemo, useDemoMode } from '../../../../core/public/hooks/use-public';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

afterEach(() => setPrerenderedDemo(false));

describe('useDemoMode', () => {
    test('reports what the page was prerendered as until the config lands', async () => {
        for (const demo of [false, true]) {
            setPrerenderedDemo(demo);
            const { latest, unmount } = await renderHook(() => useDemoMode(), new QueryClient());
            expect(latest).toBe(demo);
            await unmount();
        }
    });

    test('follows the demoMode flag the server reports', async () => {
        setPrerenderedDemo(true);
        for (const demoMode of [true, false]) {
            const queryClient = new QueryClient();
            queryClient.setQueryData(publicKeys.config, { demoMode });
            const { latest, unmount } = await renderHook(() => useDemoMode(), queryClient);
            expect(latest).toBe(demoMode);
            await unmount();
        }
    });
});
