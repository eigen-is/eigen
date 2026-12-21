// The SCIM 2.0 shapes (RFC 7643 and 7644) the API answers a login system with, such as authentik's SCIM provider,
// which creates the members it lets into Eigen and deactivates those it disables: a person, a list, what the server
// supports and an error.

export const SCIM_SCHEMAS = {
    user: 'urn:ietf:params:scim:schemas:core:2.0:User',
    serviceProviderConfig: 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig',
    listResponse: 'urn:ietf:params:scim:api:messages:2.0:ListResponse',
    error: 'urn:ietf:params:scim:api:messages:2.0:Error',
} as const;

// A person as the login system sent them, every key kept, with Eigen's id and whether the account is active here.
export type ScimUser = { [key: string]: unknown; id: string; active: boolean };

export type ScimListResponse = {
    schemas: [typeof SCIM_SCHEMAS.listResponse];
    totalResults: number;
    itemsPerPage: number;
    startIndex: number;
    Resources: ScimUser[];
};

type Unsupported = { supported: false };

export type ScimServiceProviderConfig = {
    schemas: [typeof SCIM_SCHEMAS.serviceProviderConfig];
    patch: Unsupported;
    bulk: Unsupported & { maxOperations: number; maxPayloadSize: number };
    filter: Unsupported & { maxResults: number };
    changePassword: Unsupported;
    sort: Unsupported;
    etag: Unsupported;
    authenticationSchemes: { type: 'oauthbearertoken'; name: string; description: string; primary: boolean }[];
};

// The status is a string, as RFC 7644 writes it.
export type ScimError = { schemas: [typeof SCIM_SCHEMAS.error]; status: string; detail: string };
