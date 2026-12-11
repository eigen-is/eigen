// The owner's routes for the sign-in providers people on another domain sign in through: list and add them, read the
// DNS record that proves a provider's domain, check it, change a provider's client secret and remove it. Only the
// owner of the server may use them, each change goes into the security log, and their paths carry no owner id, as no
// Home holds a provider.

import type { SsoDnsStep, SsoProvider, SsoProviderInput } from '@workspace/lib/types/sso';
import type { Static } from 'elysia';
import { Elysia, t } from 'elysia';
import { requireOwner } from '../lib/auth/access';
import {
    addSsoProvider,
    changeSsoClientSecret,
    checkSsoDnsRecord,
    getSsoDnsStep,
    listSsoProviders,
    removeSsoProvider,
} from '../lib/auth/sso-providers';
import { logAdmin } from '../lib/security-log/security-log';
import { referenceOfUser } from '../lib/user/references';
import { betterAuth } from './auth';
import type { TypesEqual } from './shared-schemas';

// A pasted value is trimmed before it is used, so one of only spaces is no value.
const pasted = (maxLength: number) => t.String({ maxLength, pattern: '\\S' });
const clientSecret = pasted(1024);
const ssoProviderBody = t.Object({
    domain: t.String({ minLength: 1, maxLength: 253 }),
    issuer: pasted(2048),
    clientId: pasted(1024),
    clientSecret,
});
const _ssoProviderBodyMatchesType: TypesEqual<Static<typeof ssoProviderBody>, SsoProviderInput> = true;
void _ssoProviderBodyMatchesType;

export const ssoProvidersRouter = new Elysia({ name: 'sso-providers' })
    .use(betterAuth)

    .get(
        '/settings/sso/providers',
        async ({ user }): Promise<SsoProvider[]> => {
            await requireOwner(user.id);
            return listSsoProviders();
        },
        { auth: true },
    )

    .post(
        '/settings/sso/providers',
        async ({ body, user, request }): Promise<SsoProvider> => {
            await requireOwner(user.id);
            const added = await addSsoProvider(body, request.headers);
            const { providerId, domain, issuer } = added;
            logAdmin(referenceOfUser(user), { action: 'sso.provider-added', providerId, domain, issuer });
            return added;
        },
        { auth: true, body: ssoProviderBody },
    )

    .put(
        '/settings/sso/providers/:providerId/client-secret',
        async ({ params, body, user, request }): Promise<SsoProvider> => {
            await requireOwner(user.id);
            const changed = await changeSsoClientSecret(params.providerId, body.clientSecret, request.headers);
            const { providerId, domain } = changed;
            logAdmin(referenceOfUser(user), { action: 'sso.client-secret-changed', providerId, domain });
            return changed;
        },
        { auth: true, body: t.Object({ clientSecret }) },
    )

    .delete(
        '/settings/sso/providers/:providerId',
        async ({ params, user, request }): Promise<{ success: boolean }> => {
            await requireOwner(user.id);
            const { providerId, domain } = await removeSsoProvider(params.providerId, request.headers);
            logAdmin(referenceOfUser(user), { action: 'sso.provider-removed', providerId, domain });
            return { success: true };
        },
        { auth: true },
    )

    // A GET: a second call shows the same record.
    .get(
        '/settings/sso/providers/:providerId/dns-record',
        async ({ params, user, request }): Promise<SsoDnsStep> => {
            await requireOwner(user.id);
            return getSsoDnsStep(params.providerId, request.headers);
        },
        { auth: true },
    )

    .post(
        '/settings/sso/providers/:providerId/dns-record/check',
        async ({ params, user }): Promise<SsoProvider> => {
            await requireOwner(user.id);
            const proven = await checkSsoDnsRecord(params.providerId);
            const { providerId, domain } = proven;
            logAdmin(referenceOfUser(user), { action: 'sso.domain-proven', providerId, domain });
            return proven;
        },
        { auth: true },
    );
