// The owner's sign-in providers, one per domain, such as a company's authentik or Keycloak. The owner routes call
// these to add, list, prove and remove a provider and to change its client secret. Adding one reads the provider's
// settings page for its addresses. The provider itself is written through the SSO plugin with the owner's request
// headers, and every answer is read from the provider rows, so none carries the client secret.

import { isAPIError } from '@better-auth/core/utils/is-api-error';
import {
    computeDiscoveryUrl,
    DiscoveryError,
    fetchDiscoveryDocument,
    normalizeDiscoveryUrls,
    selectTokenEndpointAuthMethod,
    validateDiscoveryDocument,
} from '@better-auth/sso';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { SsoDnsStep, SsoProvider, SsoProviderInput } from '@workspace/lib/types/sso';
import { and, eq, like } from 'drizzle-orm';
import { account, ssoProvider, user, verification } from '../../../auth-schema';
import { addressDomain, isMemberDomain, updateServerConfig } from '../config/server-config';
import { ApiError } from '../core/errors';
import { removeEntriesForTarget } from '../share/registry';
import { getAdminGuestRows } from '../user/admin-users';
import { deleteUserCompletely } from '../user/delete-user';
import { auth, DNS_RECORD_PREFIX, getAuthDrizzleDb } from './auth';

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NO_EXPIRY = new Date('9999-12-31');
const PRIVATE_HOST =
    'The login system is on a private network. List its origin in EIGEN_SSO_PRIVATE_ORIGINS, then run ./eigen setup again.';

type ProviderRow = typeof ssoProvider.$inferSelect;

export async function listSsoProviders(): Promise<SsoProvider[]> {
    const rows = getAuthDrizzleDb().select().from(ssoProvider).orderBy(ssoProvider.domain).all();
    return Promise.all(rows.map(toSsoProvider));
}

export async function addSsoProvider(input: SsoProviderInput, headers: Headers): Promise<SsoProvider> {
    const domain = input.domain.trim().toLowerCase();
    const labels = domain.split('.');
    // The last label holds a letter, so an address such as 10.0.0.1 is no domain.
    const valid = labels.length >= 2 && labels.every((label) => DOMAIN_LABEL.test(label)) && /[a-z][^.]*$/.test(domain);
    if (domain.length > 253 || !valid) throw new ApiError(400, 'Enter one domain, such as acme.com');
    // A hash keeps the TXT record's name one DNS label and the id off the plugin's reserved ones, and a re-add of the
    // domain gets the same redirect address.
    const providerId = `sso-${new Bun.CryptoHasher('sha256').update(domain).digest('hex').slice(0, 16)}`;
    requireNoProvider(domain);
    const url = computeDiscoveryUrl(input.issuer.trim());
    const context = await auth.$context;
    // The plugin's own discovery, by the rule its sign-in fetches follow: a public or listed origin, no redirect. The
    // predicate is called on the context, because isTrustedOrigin reads `this`.
    const settings = await fetchDiscoveryDocument(url, undefined, (address) => context.isTrustedOrigin(address))
        .then((doc) => {
            // The plugin compares the token's issuer exactly, so the issuer is the page's own, trailing slash included.
            validateDiscoveryDocument(doc, doc.issuer);
            // Microsoft's common and organizations pages name no tenant, so no token would ever carry their issuer.
            if (doc.issuer.includes('{')) {
                throw new ApiError(
                    400,
                    `The login system's issuer is a template (${doc.issuer}). Use the address for your own tenant, not common or organizations.`,
                );
            }
            // Registration checks that each address is public or listed; the check here would take only listed ones.
            return normalizeDiscoveryUrls(doc, doc.issuer, () => true);
        })
        .catch((error: unknown) => {
            if (!(error instanceof DiscoveryError)) throw error;
            switch (error.code) {
                // The page is the only address this fetch reads, since a redirect is refused.
                case 'discovery_private_host':
                    throw new ApiError(
                        400,
                        `${new URL(url).origin} is on a private network. List it in EIGEN_SSO_PRIVATE_ORIGINS, then run ./eigen setup again.`,
                    );
                case 'discovery_not_found':
                case 'discovery_invalid_url':
                case 'oidc_endpoint_redirect':
                    throw new ApiError(
                        400,
                        `Eigen could not find the login system's settings at ${url}. Check the issuer address.`,
                    );
                case 'discovery_timeout':
                    throw new ApiError(400, `The login system at ${url} did not answer in time.`);
                case 'discovery_incomplete': {
                    const missing = error.details?.['missingFields'];
                    const what = Array.isArray(missing) ? missing.join(', ') : missing;
                    throw new ApiError(400, `The login system's settings at ${url} are missing ${what}.`);
                }
                default:
                    throw new ApiError(400, `Eigen could not read the login system's settings at ${url}.`);
            }
        });
    const tokenEndpointAuthentication = selectTokenEndpointAuthMethod(settings);
    // The plugin signs such a key only with a private key of Eigen's, and Eigen has none.
    if (tokenEndpointAuthentication === 'private_key_jwt') {
        throw new ApiError(
            400,
            'This login system only accepts signed client keys, which Eigen does not support. Allow a client secret for this client.',
        );
    }
    await auth.api
        .registerSSOProvider({
            body: {
                providerId,
                issuer: settings.issuer,
                domain,
                oidcConfig: {
                    clientId: input.clientId.trim(),
                    clientSecret: input.clientSecret.trim(),
                    authorizationEndpoint: settings.authorization_endpoint,
                    tokenEndpoint: settings.token_endpoint,
                    tokenEndpointAuthentication,
                    jwksEndpoint: settings.jwks_uri,
                    userInfoEndpoint: settings.userinfo_endpoint,
                    // With the addresses stored, no sign-in fetches the settings page again.
                    skipDiscovery: true,
                    scopes: ['openid', 'email', 'profile'],
                },
            },
            headers,
        })
        .catch((error: unknown) => {
            // The plugin's error names the address only in its message.
            if (isAPIError(error) && error.body?.code === 'discovery_private_host') {
                throw new ApiError(400, PRIVATE_HOST);
            }
            // A concurrent add of the same domain fails on the plugin's own check or on the table's unique columns.
            requireNoProvider(domain);
            throw error;
        });
    return toSsoProvider(requireProvider(providerId));
}

// The plugin counts the secret as no part of who the provider is, so the logins, the marks and the proven domain stay.
export async function changeSsoClientSecret(
    providerId: string,
    clientSecret: string,
    headers: Headers,
): Promise<SsoProvider> {
    requireProvider(providerId);
    await auth.api.updateSSOProvider({
        body: { providerId, oidcConfig: { clientSecret: clientSecret.trim() } },
        headers,
    });
    return toSsoProvider(requireProvider(providerId));
}

export async function getSsoDnsStep(providerId: string, headers: Headers): Promise<SsoDnsStep> {
    const provider = requireProvider(providerId);
    const guests = guestsOn(provider.domain);
    if (provider.domainVerified) return { record: null, guests };
    const { domainVerificationToken } = await auth.api.requestDomainVerification({ body: { providerId }, headers });
    // The plugin's token lasts a week, but it only says who put it in DNS, and a DNS change can take longer.
    getAuthDrizzleDb()
        .update(verification)
        .set({ expiresAt: NO_EXPIRY })
        .where(
            and(
                eq(verification.identifier, dnsRecordLabel(providerId)),
                eq(verification.value, domainVerificationToken),
            ),
        )
        .run();
    const name = `${dnsRecordLabel(providerId)}.${provider.domain}`;
    return { record: { name, value: domainVerificationToken }, guests };
}

// Every step can run again, so a check that failed halfway finishes on a retry with the same list.
export async function checkSsoDnsRecord(
    providerId: string,
    guestIds: readonly string[],
    headers: Headers,
): Promise<SsoProvider> {
    const provider = requireProvider(providerId);
    const confirmed = new Set(guestIds);
    confirmedGuestsOn(provider.domain, confirmed);
    if (!provider.domainVerified) {
        await auth.api.verifyDomain({ body: { providerId }, headers }).catch((error: unknown) => {
            if (isAPIError(error) && error.body?.code === 'DOMAIN_VERIFICATION_FAILED' && error.statusCode === 502) {
                throw new ApiError(409, 'The DNS record is not there yet. A change can take a while to show.');
            }
            throw error;
        });
    }
    await updateServerConfig({ memberDomains: { [provider.domain]: true } });
    // Read again now that no new guest can be made on the domain; a guest made since the first read stops the check.
    for (const guest of confirmedGuestsOn(provider.domain, confirmed)) {
        // Deleting a guest keeps the shares addressed to it, and the address is a member's from now on.
        await removeEntriesForTarget(guest.email);
        await deleteUserCompletely(guest.id, null);
    }
    return toSsoProvider(requireProvider(providerId));
}

// An unproven provider signs nobody in, so that goes first and no sign-in lands between the later steps. The provider
// goes last, so a remove that failed halfway finds it on a retry and finishes. App passwords stay.
export async function removeSsoProvider(providerId: string, headers: Headers): Promise<void> {
    const provider = requireProvider(providerId);
    const db = getAuthDrizzleDb();
    db.update(ssoProvider).set({ domainVerified: false }).where(eq(ssoProvider.providerId, providerId)).run();
    db.update(user)
        .set({ emailVerified: false })
        .where(like(user.email, `%@${provider.domain}`))
        .run();
    const signedIn = db
        .selectDistinct({ userId: account.userId })
        .from(account)
        .where(eq(account.providerId, providerId))
        .all();
    const { internalAdapter } = await auth.$context;
    for (const { userId } of signedIn) await internalAdapter.deleteUserSessions(userId);
    await internalAdapter.deleteVerificationByIdentifier(dnsRecordLabel(providerId));
    await auth.api.deleteSSOProvider({ body: { providerId }, headers });
}

function requireProvider(providerId: string): ProviderRow {
    const row = getAuthDrizzleDb().select().from(ssoProvider).where(eq(ssoProvider.providerId, providerId)).get();
    if (!row) throw new ApiError(404, 'Sign-in provider not found');
    return row;
}

function requireNoProvider(domain: string): void {
    const taken = getAuthDrizzleDb()
        .select({ id: ssoProvider.id })
        .from(ssoProvider)
        .where(eq(ssoProvider.domain, domain))
        .get();
    if (taken) throw new ApiError(409, 'This domain already has a sign-in provider');
}

// The first label of the TXT record's name, which is also the plugin's name for the token's row.
function dnsRecordLabel(providerId: string): string {
    return `_${DNS_RECORD_PREFIX}-${providerId}`;
}

function guestsOn(domain: string): AdminUserRow[] {
    return getAdminGuestRows().filter((guest) => addressDomain(guest.email) === domain);
}

function confirmedGuestsOn(domain: string, confirmed: ReadonlySet<string>): AdminUserRow[] {
    const guests = guestsOn(domain);
    if (guests.some((guest) => !confirmed.has(guest.id))) {
        throw new ApiError(409, 'New guests signed in on this domain. Review the list again.');
    }
    return guests;
}

async function toSsoProvider(row: ProviderRow): Promise<SsoProvider> {
    const { baseURL } = await auth.$context;
    return {
        providerId: row.providerId,
        issuer: row.issuer,
        domain: row.domain,
        redirectUrl: `${baseURL}/sso/callback/${row.providerId}`,
        domainVerified:
            (row.domainVerified ?? false) && isMemberDomain(row.domain) && guestsOn(row.domain).length === 0,
    };
}
