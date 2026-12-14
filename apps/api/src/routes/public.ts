// The /p/ routes, eigen's public API surface, such as avatars, user info, the server's config, invites
// and the waitlist. Pre-auth pages and external callers use them, so every route here is meant to be
// unauthenticated: do not add `auth: true` or `.use(betterAuth)`.

import { MAX_PUBLIC_USERS_PER_BATCH, WAITLIST_NOTES_MAX_LENGTH } from '@workspace/lib/constants/public';
import type { InviteCheck, Person, PublicConfig } from '@workspace/lib/types/public';
import { parseSeedAvatarId } from '@workspace/lib/types/public';
import { MIN_PASSWORD_LENGTH } from '@workspace/lib/validation';
import { Elysia, t } from 'elysia';
import { clientOf } from '../lib/auth/access';
import { provenSsoDomains } from '../lib/auth/sso';
import { isDemo, isMailAppEnabled } from '../lib/config/env';
import { getPublicConfig, isSetupRequired } from '../lib/config/server-config';
import { arePublicLinksEnabled, getServerSettings } from '../lib/config/server-settings';
import { setCacheHeaders } from '../lib/core/http';
import { drawFallbackAvatar, GENERIC_AVATAR_SVG, getAvatarById } from '../lib/space/public';
import { drawPersonAvatar } from '../lib/space/wave-avatar';
import { lookUpReferencesForVisitor } from '../lib/user/references';
import {
    registerFromInvite,
    requireWaitlistEnabled,
    submitWaitlist,
    validateInviteToken,
} from '../lib/waitlist/waitlist';
import { emailSchema, memberNameSchema } from './shared-schemas';

// In seconds.
const SEED_AVATAR_MAX_AGE = 30 * 24 * 60 * 60;

export const publicRouter = new Elysia({ name: 'public' })
    // An avatar URL built from an empty id, such as of someone with no photo, address or name, ends at `/p/avatar/`,
    // which serves the generic picture rather than a 404.
    .get('/p/avatar', ({ set }) => {
        setCacheHeaders(set, 3600, 'public');
        set.headers['Content-Type'] = 'image/svg+xml';
        return GENERIC_AVATAR_SVG;
    })
    .get('/p/avatar/:id', async ({ params, set }) => {
        // A seed has no owner to look up, and its picture never changes.
        const seed = parseSeedAvatarId(params.id);
        if (seed !== null) {
            setCacheHeaders(set, SEED_AVATAR_MAX_AGE, 'public');
            set.headers['Content-Type'] = 'image/webp';
            return drawPersonAvatar(seed);
        }

        const avatar = await getAvatarById(params.id);

        if (avatar) {
            setCacheHeaders(set, 86400, 'public');
            set.headers['Content-Type'] = 'image/webp';
            return avatar;
        }

        const drawn = await drawFallbackAvatar(params.id);
        setCacheHeaders(set, 3600, 'public');
        set.headers['Content-Type'] = drawn ? 'image/webp' : 'image/svg+xml';
        return drawn ?? GENERIC_AVATAR_SVG;
    })
    .post('/p/users', async ({ body }): Promise<Record<string, Person>> => lookUpReferencesForVisitor(body.ids), {
        body: t.Object({ ids: t.Array(t.String(), { maxItems: MAX_PUBLIC_USERS_PER_BATCH }) }),
    })
    .post(
        '/p/waitlist',
        async ({ body }): Promise<{ success: boolean }> => {
            requireWaitlistEnabled();
            await submitWaitlist(body.email, body.notes);
            return { success: true };
        },
        {
            body: t.Object({
                email: emailSchema,
                notes: t.String({ maxLength: WAITLIST_NOTES_MAX_LENGTH }),
            }),
        },
    )
    .get('/p/invite/:token', async ({ params }): Promise<InviteCheck> => {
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
        async ({ params, body, set, request, server }) => {
            const session = await registerFromInvite(
                params.token,
                body.name,
                body.username,
                body.password,
                request.headers,
                clientOf(request, server),
            );
            const setCookie = session.headers.get('set-cookie');
            if (setCookie) set.headers['set-cookie'] = setCookie;
            return { success: true };
        },
        {
            body: t.Object({
                name: memberNameSchema,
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
            // The providers' table is made with the first account, at setup.
            ssoDomains: isSetupRequired() ? [] : provenSsoDomains(),
        };
    });
