// What the SSO tests share: adding a provider the way Eigen's owner routes will, through auth.api with a session, and
// writing an org role as the plugin stores one.

import { auth, getAuthDrizzleDb } from '../lib/auth/auth';
import { SSO_STUB_ORIGIN } from './test-env';

export function registerProvider(sessionToken: string, providerId: string, domain: string, issuer = SSO_STUB_ORIGIN) {
    return auth.api.registerSSOProvider({
        body: {
            providerId,
            issuer,
            domain,
            oidcConfig: {
                clientId: 'eigen',
                clientSecret: 'secret',
                skipDiscovery: true,
                authorizationEndpoint: `${issuer}/authorize`,
                tokenEndpoint: `${issuer}/token`,
                userInfoEndpoint: `${issuer}/userinfo`,
                jwksEndpoint: `${issuer}/jwks`,
            },
        },
        headers: new Headers({ cookie: `better-auth.session_token=${sessionToken}` }),
    });
}

// A role list such as "admin,member" is no OrgRole, so it is written as raw SQL.
export function setOrgRole(userId: string, role: string): void {
    getAuthDrizzleDb().$client.run('UPDATE "member" SET "role" = ? WHERE "user_id" = ?', [role, userId]);
}
