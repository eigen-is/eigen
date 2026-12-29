// The /p/ routes, eigen's public API surface, such as avatars, user info, the server's config and look, invites
// and the waitlist. Pre-auth pages and external callers use them, so every route here is meant to be
// unauthenticated: do not add `auth: true` or `.use(betterAuth)`.

import { MAX_PUBLIC_USERS_PER_BATCH, WAITLIST_NOTES_MAX_LENGTH } from '@workspace/lib/constants/public';
import type { InviteCheck, Person, PublicConfig } from '@workspace/lib/types/public';
import { MIN_PASSWORD_LENGTH } from '@workspace/lib/validation';
import { Elysia, t } from 'elysia';
import { clientOf } from '../lib/auth/access';
import { provenSsoDomains } from '../lib/auth/sso';
import { isDemo, isMailAppEnabled } from '../lib/config/env';
import { brandName, lookCss } from '../lib/config/look';
import { getPublicConfig, isSetupRequired } from '../lib/config/server-config';
import { arePublicLinksEnabled, getServerSettings } from '../lib/config/server-settings';
import { ApiError } from '../lib/core/errors';
import { answerRevalidated, servedFileHeaders, setCacheHeaders } from '../lib/core/http';
import { generateFallbackSvg, getAvatarById } from '../lib/space/public';
import { lookUpReferencesForVisitor } from '../lib/user/references';
import {
    registerFromInvite,
    requireWaitlistEnabled,
    submitWaitlist,
    validateInviteToken,
} from '../lib/waitlist/waitlist';
import { emailSchema, memberNameSchema } from './shared-schemas';

export const publicRouter = new Elysia({ name: 'public' })
    // An avatar URL built from an empty id, such as that of someone with no name and no address, ends at `/p/avatar/`,
    // which serves the generic picture rather than a 404.
    .get('/p/avatar', ({ set }) => {
        setCacheHeaders(set, 3600, 'public');
        set.headers['Content-Type'] = 'image/svg+xml';
        return generateFallbackSvg('');
    })
    .get('/p/avatar/:id', async ({ params, set }) => {
        const avatar = await getAvatarById(params.id);

        if (avatar) {
            setCacheHeaders(set, 86400, 'public');
            set.headers['Content-Type'] = 'image/webp';
            return avatar;
        }

        setCacheHeaders(set, 3600, 'public');
        set.headers['Content-Type'] = 'image/svg+xml';
        return generateFallbackSvg(params.id);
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
            brandName: brandName(settings.appearance, config.orgName),
            demoMode: isDemo(),
            mailEnabled: isMailAppEnabled(),
            publicLinks: arePublicLinksEnabled(),
            // The providers' table is made with the first account, at setup.
            ssoDomains: isSetupRequired() ? [] : provenSsoDomains(),
        };
    })
    // Every page waits for this stylesheet before it draws, and asks each time whether it changed.
    .get(
        '/p/look.css',
        async ({ query, request, set }) => {
            const css = lookCss(getServerSettings().appearance, getPublicConfig().orgName, query.custom !== 'off');
            set.headers['Content-Type'] = 'text/css; charset=utf-8';
            return answerRevalidated(request, set, `"${Bun.hash(css).toString(36)}"`, async () => css);
        },
        // Admin leaves the owner's own CSS out, so a rule that hides the page can still be undone.
        { query: t.Object({ custom: t.Optional(t.Literal('off')) }) },
    )
    // The stylesheet names the logo with its version, so a browser can keep it and a new one shows at once.
    .get('/p/logo', ({ set }) => {
        const [, type, base64] = getServerSettings().appearance.logo.match(/^data:([^;]+);base64,(.+)$/) ?? [];
        if (!type || !base64) throw new ApiError(404, 'This server has no logo');
        setCacheHeaders(set, 86400, 'public');
        Object.assign(set.headers, servedFileHeaders(type, 'inline'), { 'Content-Type': type });
        return Buffer.from(base64, 'base64');
    });
