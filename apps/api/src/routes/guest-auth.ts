// The public sign-in routes for guests: ask for a one-time code by email, and send the code back to get a session.
// The address is checked and brought into its one spelling here, so every spelling of it is one guest. The rest, such
// as the rate limits, is in the auth code.

import { emailReference } from '@workspace/lib/types/owner';
import { Elysia, t } from 'elysia';
import { clientIpKey, clientOf } from '../lib/auth/access';
import { requestOtp, verifyOtpAndSignIn } from '../lib/auth/guest-auth';
import { ApiError } from '../lib/core/errors';
import { emailSchema } from './shared-schemas';

export const guestAuthRouter = new Elysia({ name: 'guest-auth' })
    .post(
        '/guest-auth/request-otp',
        async ({ body, request, server }): Promise<{ success: boolean }> => {
            await requestOtp(guestAddress(body.email), clientIpKey(request, server));
            return { success: true };
        },
        { body: t.Object({ email: emailSchema }) },
    )
    .post(
        '/guest-auth/verify-otp',
        async ({ body, request, server }): Promise<Response> =>
            verifyOtpAndSignIn(guestAddress(body.email), body.otp, clientOf(request, server)),
        { body: t.Object({ email: emailSchema, otp: t.String() }) },
    );

function guestAddress(typed: string): string {
    const address = emailReference(typed);
    if (!address) throw new ApiError(400, 'Not a valid email address');
    return address;
}
