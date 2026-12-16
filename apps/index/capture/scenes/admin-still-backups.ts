// The still of the Admin page's backups: the foot of the owner's Backups page, with seven nightly backups kept, the
// bucket a copy can go to, and one backup of the whole server made by hand in the list, verified, in light.

import { ADMIN_LOCALPART } from '../../../api/src/scripts/demo/content';
import type { Scene } from '../lib/scene';
import { VIEWPORT } from '../lib/scene';

export const adminStillBackups = {
    name: 'admin-still-backups',
    kind: 'still',
    theme: 'light',
    viewport: VIEWPORT,
    apps: ['admin'],
    personas: [ADMIN_LOCALPART],
    run: async ({ pages: [page], stack }) => {
        await page.goto(`${stack.appUrl('admin')}/backups`);
        await page.getByRole('button', { name: 'Back up now' }).dispatchEvent('click');
        await page.getByText('Server backed up').waitFor({ timeout: 180_000 });
        await page.getByRole('button', { name: 'Dismiss' }).dispatchEvent('click');
        // The schedule is turned on in the draft and never saved, so no nightly run starts while the stack films.
        await page.getByRole('switch', { name: 'Back up every night' }).dispatchEvent('click');
        await page.getByText('Verified').evaluate((badge) => badge.scrollIntoView({ block: 'center' }));
        await Bun.sleep(2000);
    },
} satisfies Scene;
