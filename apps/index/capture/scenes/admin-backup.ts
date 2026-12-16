// The Admin page's backup loop: the person who runs the server backs up the production lead's account from her
// panel, and the archive lists as verified. He deletes it again and clears the job's line, so the loop ends on the
// empty backup list it began on.

import { ADMIN_LOCALPART, personaByKey } from '../../../api/src/scripts/demo/content';
import { pointOn } from '../lib/cursor';
import type { Scene } from '../lib/scene';
import { VIEWPORT } from '../lib/scene';

// The sidebar's empty foot, so the resting pointer lights up no row.
const REST = { x: 91, y: 560 };

export const adminBackup = {
    name: 'admin-backup',
    kind: 'video',
    theme: 'dark',
    viewport: VIEWPORT,
    apps: ['admin'],
    personas: [ADMIN_LOCALPART],
    setup: async ({ pages: [page], cursors: [cursor], stack }) => {
        await page.goto(`${stack.appUrl('admin')}/users`);
        await page.getByText(personaByKey('saar').name).first().dispatchEvent('click');
        await page.getByText('No backups yet.').waitFor();
        // Scrolled as far down as the panel goes, where it also ends once the archive is gone, so the loop has no jump.
        await page.getByRole('button', { name: 'Delete user' }).evaluate((button) => button.scrollIntoView());
        await Bun.sleep(2500);
        await cursor.moveTo(REST, { duration: 1 });
    },
    run: async ({ pages: [page], cursors: [cursor] }) => {
        await Bun.sleep(1000);
        await cursor.click(await pointOn(page.getByRole('button', { name: 'Back up now' })));
        await page.getByText('Backup created').waitFor({ timeout: 60_000 });
        await page.getByText('Verified').waitFor();
        // The archive lists below the fold, so he scrolls the panel down to it.
        await Bun.sleep(800);
        await page.mouse.wheel(0, (await pointOn(page.getByText('Verified'))).y - VIEWPORT.height / 2);
        await Bun.sleep(1700);
        await cursor.moveTo(await pointOn(page.getByText('Verified')), { duration: 700 });
        await Bun.sleep(600);
        // The archive's own menu, the only one on the panel: the Danger zone under it has a Delete user.
        await cursor.click(await pointOn(page.getByRole('button', { name: 'More actions' })));
        await Bun.sleep(600);
        await cursor.click(await pointOn(page.getByRole('menuitem', { name: 'Delete', exact: true })));
        await Bun.sleep(1200);
        await cursor.click(
            await pointOn(page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true })),
        );
        await page.getByText('No backups yet.').waitFor();
        await Bun.sleep(1000);
        await cursor.click(await pointOn(page.getByRole('button', { name: 'Dismiss' })));
        await Bun.sleep(800);
        await cursor.moveTo(REST, { duration: 900 });
        await Bun.sleep(800);
    },
} satisfies Scene;
