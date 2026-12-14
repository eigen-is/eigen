// The palette's "Go to" commands, one per app of the shared registry the app switcher also reads, so both show the
// same name, icon and address. Mail's shows only to someone with an account in it.

import { apps, isMailApp } from '@workspace/lib/apps';
import type { Command } from '@workspace/lib/types/command-palette';
import { BASE_RANKS } from './base-ranks';

export const navCommands: Command[] = apps.map((app) => ({
    id: `nav.${app.name.toLowerCase()}`,
    title: `Go to ${app.name}`,
    keywords: [app.description.toLowerCase()],
    icon: app.icon,
    baseRank: BASE_RANKS.NAV_APP,
    availability: isMailApp(app) ? (ctx) => ctx.hasMailAccount : undefined,
    run: (ctx) => ctx.navigate(app.href),
}));
