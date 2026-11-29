// The /p/ routes, eigen's public API surface, such as avatars, user info, the server's config, invites
// and the waitlist. Pre-auth pages and external callers use them, so every route here is meant to be
// unauthenticated: do not add `auth: true` or `.use(betterAuth)`.

import { MAX_PUBLIC_USERS_PER_BATCH } from '@workspace/lib/constants/public';
import type { PublicConfig, PublicUser } from '@workspace/lib/types/public';
import { MAX_EMAIL_LENGTH, MIN_PASSWORD_LENGTH } from '@workspace/lib/validation';
import { Elysia, t } from 'elysia';
import { isDemo, isMailAppEnabled } from '../lib/config/env';
import { getPublicConfig } from '../lib/config/server-config';
import { arePublicLinksEnabled, getServerSettings } from '../lib/config/server-settings';
import { ApiError } from '../lib/core/errors';
import { setCacheHeaders } from '../lib/core/http';
import { generateFallbackSvg, getAvatarByEmailOrId, getBatchPublicInfo } from '../lib/space/public';
import { registerFromInvite, submitWaitlist, validateInviteToken } from '../lib/waitlist/waitlist';

export const publicRouter = new Elysia({ name: 'public' })
    // An avatar URL built from an empty address or id, such as a new contact's without one, ends at `/p/avatar/`,
    // which serves the generic picture rather than a 404.
    .get('/p/avatar', ({ set }) => {
        setCacheHeaders(set, 3600, 'public');
        set.headers['Content-Type'] = 'image/svg+xml';
        return generateFallbackSvg('');
    })
    .get('/p/avatar/:emailOrId', async ({ params, set }) => {
        const avatar = await getAvatarByEmailOrId(params.emailOrId);

        if (avatar) {
            setCacheHeaders(set, 86400, 'public');
            set.headers['Content-Type'] = 'image/webp';
            return avatar;
        }

        setCacheHeaders(set, 3600, 'public');
        set.headers['Content-Type'] = 'image/svg+xml';
        return generateFallbackSvg(params.emailOrId);
    })
    .post('/p/users', async ({ body }): Promise<Record<string, PublicUser>> => await getBatchPublicInfo(body.ids), {
        body: t.Object({
            ids: t.Array(t.String({ maxLength: MAX_EMAIL_LENGTH }), { maxItems: MAX_PUBLIC_USERS_PER_BATCH }),
        }),
    })
    .post(
        '/p/waitlist',
        async ({ body }) => {
            const settings = getServerSettings();
            if (!settings.onboarding.waitlist.enabled) {
                throw new ApiError(403, 'Waitlist is not enabled');
            }
            return submitWaitlist(body.email, body.notes);
        },
        {
            body: t.Object({
                email: t.String({ maxLength: MAX_EMAIL_LENGTH }),
                notes: t.String({ maxLength: 1000 }),
            }),
        },
    )
    .get('/p/invite/:token', async ({ params }) => {
        const entry = await validateInviteToken(params.token);
        if (!entry) return { valid: false };
        const config = getPublicConfig();
        return {
            valid: true,
            email: entry.email,
            orgName: config.orgName,
            mailDomain: config.mailDomain,
        };
    })
    .post(
        '/p/invite/:token/register',
        async ({ params, body, set }) => {
            const session = await registerFromInvite(params.token, body.name, body.username, body.password);
            const setCookie = session.headers.get('set-cookie');
            if (setCookie) set.headers['set-cookie'] = setCookie;
            return { success: true };
        },
        {
            body: t.Object({
                name: t.String({ minLength: 1 }),
                username: t.String({ minLength: 2 }),
                password: t.String({ minLength: MIN_PASSWORD_LENGTH }),
            }),
        },
    )
    .get('/p/config', async (): Promise<PublicConfig> => {
        const config = getPublicConfig();
        const settings = getServerSettings();
        return {
            ...config,
            waitlistEnabled: settings.onboarding.waitlist.enabled,
            landingLinks: settings.landing.links,
            showInstall: settings.landing.showInstall,
            demoMode: isDemo(),
            mailEnabled: isMailAppEnabled(),
            publicLinks: arePublicLinksEnabled(),
        };
    });
