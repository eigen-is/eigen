// The public sign-in routes for guests: ask for a one-time code by email, and send the code back to get a session.
// The checks and the rate limits are in the auth code, so these routes only pass the request on.

import { Elysia, t } from 'elysia';
import { clientIpKey, clientOf } from '../lib/auth/access';
import { requestOtp, verifyOtpAndSignIn } from '../lib/auth/guest-auth';
import { emailSchema } from './shared-schemas';

export const guestAuthRouter = new Elysia({ name: 'guest-auth' })
    .post(
        '/guest-auth/request-otp',
        async ({ body, request, server }): Promise<{ success: boolean }> => {
            await requestOtp(body.email.toLowerCase().trim(), clientIpKey(request, server));
            return { success: true };
        },
        { body: t.Object({ email: emailSchema }) },
    )
    .post(
        '/guest-auth/verify-otp',
        async ({ body, request, server }): Promise<Response> =>
            verifyOtpAndSignIn(body.email.toLowerCase().trim(), body.otp, clientOf(request, server)),
        { body: t.Object({ email: emailSchema, otp: t.String() }) },
    );
