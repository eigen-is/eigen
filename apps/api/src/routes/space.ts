// The personal settings of the signed-in user, such as the theme, mail preferences and the Drive or Calendar view,
// which the apps read and save. Only a full user reads or writes them, and only their own. A save sends just the
// fields it changes, and they merge into the stored settings. A new switch or day of the away reply starts it over.

import { AWAY_REPLY_HTML_MAX_LENGTH } from '@workspace/lib/constants/mail';
import { CALENDAR_VIEW_MODES } from '@workspace/lib/types/calendar';
import { DRIVE_SORT_KEYS } from '@workspace/lib/types/drive-view';
import type { UserSettings, UserSettingsView } from '@workspace/lib/types/settings';
import { DOCS_TEXT_WIDTHS, USER_THEMES } from '@workspace/lib/types/settings';
import { Elysia, t } from 'elysia';
import { requireNonGuest, requireSelf } from '../lib/auth/access';
import { ApiError } from '../lib/core';
import { getUserHome } from '../lib/home';
import { htmlToText } from '../lib/mail/mail-parser';
import { betterAuth } from './auth';
import { optionalEnum } from './shared-schemas';

// The last moment a Date holds, in epoch ms; past it, new Date() is Invalid Date.
const MAX_TIME = 8.64e15;

// The settings a browser reads, named one by one: the file also holds the mounts and who got the away reply, which no
// browser needs.
function ownView({
    theme,
    email,
    driveView,
    chatFilesView,
    celebrations,
    docsView,
    calendarView,
}: UserSettings): UserSettingsView {
    return { theme, email, driveView, chatFilesView, celebrations, docsView, calendarView };
}

const driveViewSchema = t.Object({
    mode: t.Optional(t.Union([t.Literal('list'), t.Literal('grid')])),
    sortKey: optionalEnum(DRIVE_SORT_KEYS),
    sortDir: t.Optional(t.Union([t.Literal('asc'), t.Literal('desc')])),
});

export const spaceRouter = new Elysia({ name: 'space' })
    .use(betterAuth)

    .get(
        '/space/:ownerId/settings',
        async ({ params, user }): Promise<UserSettingsView> => {
            requireNonGuest(user);
            requireSelf(params.ownerId, user.id);
            const home = await getUserHome(user.id);
            return ownView(home.settings.get());
        },
        { auth: true },
    )

    .put(
        '/space/:ownerId/settings',
        async ({ params, body, user }): Promise<UserSettingsView> => {
            requireNonGuest(user);
            requireSelf(params.ownerId, user.id);
            const home = await getUserHome(user.id);
            const change = body.email?.awayReply;
            if (!change) return ownView(await home.settings.set(body));
            const stored = home.settings.get().email?.awayReply;
            const reply = { ...stored, ...change };
            if (reply.on && !htmlToText(reply.html ?? '').trim()) throw new ApiError(400, 'Add a message');
            // With a new switch or day everybody may hear it again; a corrected message alone goes to nobody twice. A
            // field that is missing says the same as off or null.
            const isNew = (field: 'on' | 'start' | 'end') => (reply[field] || null) !== (stored?.[field] || null);
            const startsOver = isNew('on') || isNew('start') || isNew('end');
            return ownView(await home.settings.set(startsOver ? { ...body, awayTold: undefined } : body));
        },
        {
            body: t.Object({
                theme: optionalEnum(USER_THEMES),
                email: t.Optional(
                    t.Object({
                        signatures: t.Optional(
                            t.Array(
                                t.Object({
                                    id: t.String(),
                                    name: t.String(),
                                    html: t.String(),
                                }),
                            ),
                        ),
                        keyboardShortcuts: t.Optional(t.Boolean()),
                        autoAdvance: t.Optional(t.Union([t.Literal('older'), t.Literal('newer'), t.Literal('list')])),
                        awayReply: t.Optional(
                            t.Object({
                                on: t.Optional(t.Boolean()),
                                start: t.Optional(t.Nullable(t.Integer({ minimum: 0, maximum: MAX_TIME }))),
                                end: t.Optional(t.Nullable(t.Integer({ minimum: 0, maximum: MAX_TIME }))),
                                html: t.Optional(t.String({ maxLength: AWAY_REPLY_HTML_MAX_LENGTH })),
                            }),
                        ),
                    }),
                ),
                driveView: t.Optional(driveViewSchema),
                chatFilesView: t.Optional(driveViewSchema),
                celebrations: t.Optional(t.Boolean()),
                docsView: t.Optional(t.Object({ textWidth: optionalEnum(DOCS_TEXT_WIDTHS) })),
                calendarView: t.Optional(
                    t.Object({ desktop: optionalEnum(CALENDAR_VIEW_MODES), phone: optionalEnum(CALENDAR_VIEW_MODES) }),
                ),
            }),
            auth: true,
        },
    );
