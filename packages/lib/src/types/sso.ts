// The shapes of the owner's sign-in providers, such as a company's authentik or Keycloak: a provider as the API
// shows it, what the owner enters to add one, and the DNS step that proves its domain. The API's owner routes
// answer with them.

import type { AdminUserRow } from './admin';

export type SsoProvider = {
    providerId: string;
    issuer: string;
    domain: string;
    // The address the owner registers at the login system.
    redirectUrl: string;
    // The DNS check finished: the domain is proven, a member domain and holds no guest, so no retry is left to offer.
    domainVerified: boolean;
};

export type SsoProviderInput = {
    domain: string;
    issuer: string;
    clientId: string;
    clientSecret: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    jwksEndpoint: string;
    userInfoEndpoint?: string;
};

export type SsoDnsStep = {
    // null once the domain is proven.
    record: { name: string; value: string } | null;
    // The guests on the domain, whom the check deletes once the owner confirmed them.
    guests: AdminUserRow[];
};
