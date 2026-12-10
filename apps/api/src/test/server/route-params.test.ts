import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { TestContext, TestUser } from '../setup';
import { getTestContext, listenOnPort, putDraft, stopListening, uploadDraftAttachment } from '../setup';

// app.handle() takes no socket, so it never meets Bun's own request.params, which Elysia's coercion of a numeric
// path param fails to redefine (elysiajs/elysia#2045). These requests go over a real port.

let ctx: TestContext;
let user: TestUser;
let base: string;
let messageId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    user = ctx.alice.user;
    const upload = await uploadDraftAttachment(
        user.sessionToken,
        user.id,
        new File(['part-bytes'], 'part.txt', { type: 'text/plain' }),
    );
    messageId = (
        await putDraft(user.sessionToken, user.id, { subject: 'Route params' }, { tempAttachmentIds: [upload.tempId] })
    ).id;
    base = `http://127.0.0.1:${listenOnPort()}`;
});

afterAll(async () => {
    await stopListening();
});

function get(path: string): Promise<Response> {
    return fetch(`${base}${path}`, { headers: { cookie: `better-auth.session_token=${user.sessionToken}` } });
}

describe('A number in a URL path over a real port', () => {
    test('a calendar range answers', async () => {
        const res = await get(`/calendar/${user.id}/event-range/1767225600/1767312000`);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual([]);
    });

    test('a calendar range before 1970 answers', async () => {
        const res = await get(`/calendar/${user.id}/event-range/-46388678400/-46385999999`);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual([]);
    });

    test('a mail part downloads and previews', async () => {
        const download = await get(`/mail/${user.id}/message/${messageId}/attachment/0/part.txt`);
        expect(download.status).toBe(200);
        expect(await download.text()).toBe('part-bytes');
        const preview = await get(`/mail/${user.id}/message/${messageId}/attachment/0/preview/text`);
        expect(preview.status).toBe(200);
    });

    test('a range bound that is not an integer is refused', async () => {
        expect((await get(`/calendar/${user.id}/event-range/abc/1767312000`)).status).toBe(422);
    });

    test('a part index that is not an integer is refused', async () => {
        expect((await get(`/mail/${user.id}/message/${messageId}/attachment/1.5/part.txt`)).status).toBe(422);
    });
});

// Every route's path params stay strings, so the next numeric param fails here and not in production. Elysia gives a
// coercing schema a default, and the default is what it redefines.
const COERCES = /"default"|"type":"(number|integer|boolean)"/;

test('no route coerces a path param', () => {
    const coerced = ctx.app.routes.flatMap((route) =>
        Object.entries(route.hooks.params?.properties ?? {})
            .filter(([, schema]) => COERCES.test(JSON.stringify(schema)))
            .map(([name]) => `${route.method} ${route.path} :${name}`),
    );
    expect(coerced).toEqual([]);
});
