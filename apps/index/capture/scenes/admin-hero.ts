// The Admin page's opening loop: the person who runs the festival's server opens the production lead's account beside
// the list of users, with her role and the disk she uses, then the crew's team with its drive and its members. Back
// on the users list the loop ends where it began.

import { ADMIN_LOCALPART, personaByKey, TEAM_NAME } from '../../../api/src/scripts/demo/content';
import { pointOn } from '../lib/cursor';
import type { Scene } from '../lib/scene';
import { VIEWPORT } from '../lib/scene';

// The sidebar's empty foot, so the resting pointer lights up no row.
const REST = { x: 91, y: 560 };

export const adminHero = {
    name: 'admin-hero',
    kind: 'video',
    theme: 'light',
    viewport: VIEWPORT,
    apps: ['admin'],
    personas: [ADMIN_LOCALPART],
    setup: async ({ pages: [page], cursors: [cursor], stack }) => {
        await page.goto(`${stack.appUrl('admin')}/users`);
        await page.getByText(personaByKey('saar').name).first().waitFor();
        await Bun.sleep(2500);
        await cursor.moveTo(REST, { duration: 1 });
    },
    run: async ({ pages: [page], cursors: [cursor] }) => {
        await Bun.sleep(1000);
        // Her row sits below the fold at this height, so he scrolls the list down to it first.
        const saar = page.getByRole('main').getByText(personaByKey('saar').name);
        await cursor.moveTo(await pointOn(page.getByRole('main').getByText(personaByKey('nour').name)));
        await page.mouse.wheel(0, (await pointOn(saar)).y - VIEWPORT.height / 2);
        await Bun.sleep(900);
        await cursor.click(await pointOn(saar));
        const storage = page.getByRole('heading', { name: 'Storage' });
        await storage.waitFor();
        await Bun.sleep(1500);
        // The disk she uses sits below the fold, so he scrolls her panel down to it, her teams above it.
        await cursor.moveTo(await pointOn(page.getByRole('heading', { name: 'Sign-in' })), { duration: 700 });
        await page.mouse.wheel(0, (await pointOn(storage)).y - VIEWPORT.height / 2);
        await Bun.sleep(2500);
        await cursor.click(await pointOn(page.getByRole('link', { name: 'Teams' })));
        await page.getByText(TEAM_NAME).first().waitFor();
        await Bun.sleep(1000);
        await cursor.click(await pointOn(page.getByRole('main').getByText(TEAM_NAME)));
        await Bun.sleep(1500);
        // Its drive shows at the foot of the panel. The members sit below the fold, so he scrolls until they head it.
        await cursor.moveTo(await pointOn(page.getByRole('heading', { name: 'Mounts (1)' })), { duration: 700 });
        await Bun.sleep(800);
        await page.mouse.wheel(0, (await pointOn(page.getByRole('heading', { name: /^Members/ }))).y - 120);
        await Bun.sleep(2500);
        await cursor.click(await pointOn(page.getByRole('link', { name: 'Users' })));
        await page.getByText(personaByKey('saar').name).first().waitFor();
        await Bun.sleep(800);
        await cursor.moveTo(REST, { duration: 900 });
        await Bun.sleep(800);
    },
} satisfies Scene;
