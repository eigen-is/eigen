// The API's side of LiveKit, the media server that moves a call's sound and video: the token a browser joins one room
// with, and the few calls to its admin API, such as making a room or taking somebody out of it. It speaks LiveKit's
// JSON over HTTP. LiveKit knows nothing of people or rules; live-calls decides those.

import type { CallPerson } from '@workspace/lib/types/call';
import { getLivekitConfig } from '../config/env';
import { ApiError } from '../core';

// Only for connecting, since LiveKit sends whoever is in the room newer tokens by itself.
const JOIN_TOKEN_SECONDS = 60;
const ADMIN_TOKEN_SECONDS = 30;
const REQUEST_TIMEOUT_MS = 5000;

export type LivekitRoom = { name: string; metadata: string };
export type LivekitParticipant = { identity: string; name: string; metadata: string };

function config() {
    const livekit = getLivekitConfig();
    if (!livekit) throw new ApiError(404, 'This server offers no calls');
    return livekit;
}

function signToken(claims: object, seconds: number): string {
    const { key, secret } = config();
    const now = Math.floor(Date.now() / 1000);
    const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
    const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ iss: key, iat: now, nbf: now, exp: now + seconds, ...claims })}`;
    return `${body}.${new Bun.CryptoHasher('sha256', secret).update(body).digest('base64url')}`;
}

// Everyone in the room reads the name and the metadata, so they hold no address.
export function joinToken(room: string, { identity, name, kind, ref }: CallPerson): string {
    const video = {
        room,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
        canPublishData: false,
        canPublishSources: ['microphone', 'camera', 'screen_share', 'screen_share_audio'],
        canUpdateOwnMetadata: false,
    };
    return signToken({ sub: identity, name, metadata: JSON.stringify({ kind, ref }), video }, JOIN_TOKEN_SECONDS);
}

export async function createRoom(name: string, metadata: string): Promise<void> {
    await roomService('CreateRoom', { roomCreate: true }, { name, metadata });
}

export async function deleteRoom(name: string): Promise<void> {
    await roomService('DeleteRoom', { roomCreate: true }, { room: name });
}

export async function listRooms(): Promise<LivekitRoom[]> {
    const { rooms = [] } = await roomService('ListRooms', { roomList: true }, {});
    return rooms;
}

export async function listParticipants(room: string): Promise<LivekitParticipant[]> {
    const { participants = [] } = await roomService('ListParticipants', { roomAdmin: true, room }, { room });
    return participants;
}

// One second ahead, because LiveKit compares whole seconds, so a token made this second is refused too.
export async function removeParticipant(room: string, identity: string): Promise<void> {
    const revoke_token_ts = Math.floor(Date.now() / 1000) + 1;
    await roomService('RemoveParticipant', { roomAdmin: true, room }, { room, identity, revoke_token_ts });
}

export async function setRoomMetadata(room: string, metadata: string): Promise<void> {
    await roomService('UpdateRoomMetadata', { roomAdmin: true, room }, { room, metadata });
}

export async function sendData(room: string, identities: readonly string[], text: string): Promise<void> {
    const data = Buffer.from(text).toString('base64');
    const body = { room, data, kind: 'RELIABLE', destination_identities: identities };
    await roomService('SendData', { roomAdmin: true, room }, body);
}

async function roomService(
    method: string,
    grant: object,
    body: object,
): Promise<{ rooms?: LivekitRoom[]; participants?: LivekitParticipant[] }> {
    const response = await fetch(`${config().url}/twirp/livekit.RoomService/${method}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${signToken({ video: grant }, ADMIN_TOKEN_SECONDS)}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }).catch((err) => {
        console.error(`[call] LiveKit ${method} failed:`, err);
        throw new ApiError(503, "Can't reach the call server");
    });
    if (response.ok) return response.json();
    // Somebody who already left, or a room that already closed.
    if (response.status === 404) return {};
    console.error(`[call] LiveKit ${method} answered ${response.status}: ${await response.text()}`);
    throw new ApiError(503, 'The call server refused');
}
