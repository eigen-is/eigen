// SCIM 2.0 under /scim/v2, for a login system such as authentik that creates the members it lets into Eigen and
// deactivates those it disables or removes. It sends the key in EIGEN_SCIM_TOKEN as a bearer token, so the routes
// take no session and their paths carry no owner id. Groups are not synced: their list is empty and any write is 501.

import type { ScimError, ScimListResponse, ScimServiceProviderConfig, ScimUser } from '@workspace/lib/types/scim';
import { SCIM_SCHEMAS } from '@workspace/lib/types/scim';
import { Elysia, t } from 'elysia';
import { requireBearerToken } from '../lib/auth/access';
import { getScimToken } from '../lib/config/env';
import { ApiError } from '../lib/core/errors';
import { createScimUser, deleteScimUser, getScimUser, readScimBody, replaceScimUser } from '../lib/user/scim';

const SCIM_CONTENT_TYPE = 'application/scim+json';

const EMPTY_LIST: ScimListResponse = {
    schemas: [SCIM_SCHEMAS.listResponse],
    totalResults: 0,
    itemsPerPage: 0,
    startIndex: 1,
    Resources: [],
};

const SERVICE_PROVIDER_CONFIG: ScimServiceProviderConfig = {
    schemas: [SCIM_SCHEMAS.serviceProviderConfig],
    patch: { supported: false },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: false, maxResults: 0 },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
        {
            type: 'oauthbearertoken',
            name: 'Bearer token',
            description: 'The key the operator set on the server, sent as a bearer token',
            primary: true,
        },
    ],
};

// The body is read as text and parsed after the key is checked, so the routes stay an empty 404 while they are off.
// Elysia parses JSON only under application/json, and the login system sends application/scim+json.
export const scimRouter = new Elysia({ name: 'scim' })
    // The empty 404 of the off switch goes to the app's handler, which answers it as an unknown path.
    .onError(({ error, set }) => {
        if (!(error instanceof ApiError) || error.message === '') return;
        set.status = error.status;
        set.headers['Content-Type'] = SCIM_CONTENT_TYPE;
        const body: ScimError = { schemas: [SCIM_SCHEMAS.error], status: String(error.status), detail: error.message };
        return JSON.stringify(body);
    })
    .onBeforeHandle(({ headers, set }) => {
        requireBearerToken(headers['authorization'], getScimToken());
        set.headers['Content-Type'] = SCIM_CONTENT_TYPE;
    })
    .get('/scim/v2/ServiceProviderConfig', (): ScimServiceProviderConfig => SERVICE_PROVIDER_CONFIG)
    // The login system lists people only to link those it hasn't yet, and a POST links them too.
    .get('/scim/v2/Users', (): ScimListResponse => EMPTY_LIST)
    .get('/scim/v2/Users/:id', ({ params }): Promise<ScimUser> => getScimUser(params.id))
    .post(
        '/scim/v2/Users',
        async ({ body, set }): Promise<ScimUser> => {
            const { created, user } = await createScimUser(readScimBody(body));
            if (created) set.status = 201;
            return user;
        },
        { parse: 'text', body: t.String() },
    )
    .put(
        '/scim/v2/Users/:id',
        ({ params, body }): Promise<ScimUser> => replaceScimUser(params.id, readScimBody(body)),
        { parse: 'text', body: t.String() },
    )
    .delete('/scim/v2/Users/:id', async ({ params, set }): Promise<void> => {
        await deleteScimUser(params.id);
        set.status = 204;
    })
    .get('/scim/v2/Groups', (): ScimListResponse => EMPTY_LIST)
    .all('/scim/v2/Groups', groupsNotSupported)
    .all('/scim/v2/Groups/*', groupsNotSupported);

function groupsNotSupported(): never {
    throw new ApiError(501, 'Eigen does not sync groups');
}
