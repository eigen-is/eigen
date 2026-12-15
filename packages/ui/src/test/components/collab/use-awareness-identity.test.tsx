// A peer's cursor has the color of their picture: a member's comes from their id, a guest's from their address.
import { afterAll, expect, mock, test } from 'bun:test';
import { userColor } from '@workspace/lib/constants/colors';
import type { AuthUser } from '@workspace/lib/types/auth';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const created = new Date('2026-10-01T00:00:00Z');
const USER: AuthUser = {
    id: 'a'.repeat(32),
    email: 'jan@client.nl',
    name: 'Jan',
    role: 'user',
    emailVerified: true,
    createdAt: created,
    updatedAt: created,
};
let user = USER;
const realAuth = { ...(await import('@workspace/lib/auth')) };
const { referenceOf } = await import('@workspace/lib/types/owner');
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useMyReference: () => referenceOf({ ...user, isGuest: user.role === 'guest' }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { useAwarenessIdentity } = await import('../../../components/collab');

async function cursorColor(): Promise<string> {
    const provider = new WebsocketProvider('ws://localhost:1', 'doc', new Y.Doc(), { connect: false });
    const Editor = () => {
        useAwarenessIdentity(provider, user);
        return null;
    };
    const { unmount } = await renderInDocument(<Editor />);
    const { color } = provider.awareness.getLocalState()?.user ?? {};
    await unmount();
    provider.destroy();
    return color;
}

test("a member's cursor has the color of their id, a guest's the color of their address", async () => {
    expect(await cursorColor()).toBe(userColor(USER.id));
    user = { ...USER, role: 'guest' };
    expect(await cursorColor()).toBe(userColor('jan@client.nl'));
});
