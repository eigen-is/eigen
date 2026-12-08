// The shapes of the owner's sign-in providers, such as a company's authentik or Keycloak: a provider as the API
// shows it, what the owner enters to add one, and the DNS step that proves its domain. The API's owner routes
// answer with them. Also the codes a refused SSO login comes back to the login page with, which shows each in words.

import type { AdminUserRow } from './admin';

export const SSO_REFUSALS = {
    addressNotAllowed: 'address_not_allowed',
    addressReserved: 'address_reserved',
    passwordRequired: 'password_required',
    accountTaken: 'account_taken',
} as const;

export type SsoProvider = {
    providerId: string;
    issuer: string;
    domain: string;
    // The address the owner registers at the login system.
    redirectUrl: string;
    domainVerified: boolean;
};

export type SsoProviderInput = {
    domain: string;
    issuer: string;
    clientId: string;
    clientSecret: string;
};

export type SsoDnsStep = {
    // null once the domain is proven.
    record: { name: string; value: string } | null;
    // The guests on the domain, whom the check deletes.
    guests: AdminUserRow[];
};
