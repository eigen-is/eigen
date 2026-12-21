// Every time one owner's Home reaches into another, it goes through this file. pushToHomes hands a message, such as an
// access change, to other homes and never fails its caller. askHome asks one home a question, such as to store an event
// moved to it, and lets its refusal through; getFromHomes asks many and leaves out a home that fails. They open homes
// with getHomeInTurn, a few at once, and broadcastToHomes tells the open tabs of loaded homes. Today every call runs in
// this process, so when homes live in several, only this file has to change.

import type { Attendee, CalendarShare } from '@workspace/lib/types/calendar';
import type { DrivePath, DrivePathRef } from '@workspace/lib/types/drive';
import type { DriveACL } from '@workspace/lib/types/drive-access';
import type { NotificationPersistInput } from '@workspace/lib/types/notification';
import type { Reference } from '@workspace/lib/types/owner';
import type { SSEvent } from '@workspace/lib/types/sse';
import { settlesWithin } from '../../utils/timing';
import type { CalendarQueries } from '../calendar/home-calls';
import { answerCalendar } from '../calendar/home-calls';
import type { InvitationRequest } from '../calendar/types';
import type { CallQueries } from '../call/home-calls';
import { answerCall } from '../call/home-calls';
import { ApiError } from '../core';
import type { DriveQueries } from '../drive/home-calls';
import { answerDrive } from '../drive/home-calls';
import type { TeamQueries } from '../team/home-calls';
import { answerTeam } from '../team/home-calls';
import { getHomeInTurn, loadedHome, loadedOwnerIds } from './get-home';
import type { Home } from './home';

// --- Pushes ---

// A message is plain data, so that it can later travel to a home in another process. The target
// home does the whole job itself, its events and notifications included.
type HomeMessage =
    | { type: 'drive:acl-change'; path: DrivePath; acl: DriveACL[] | null; actor?: Reference; actorName?: string }
    | ({ type: 'drive:recent-open' } & DrivePathRef)
    | {
          type: 'calendar:share';
          ownerId: string;
          calendarId: string;
          name: string;
          permission: CalendarShare['permission'] | null;
          actor?: Reference;
          actorName?: string;
      }
    | ({ type: 'calendar:request' } & InvitationRequest)
    | {
          type: 'calendar:invitation-removal';
          orgEventId: string;
          orgUserId: Reference;
          // Set when only one occurrence is cancelled. Its revision lets the attendee's home ignore a
          // cancellation that is older than the copy it holds.
          occurrence?: { recurrenceDate: string; sequence: number; dtstamp: Date };
      }
    | {
          type: 'calendar:rsvp';
          eventId: string;
          attendee: Reference;
          status: Attendee['status'];
          recurrenceDate?: string;
      }
    | { type: 'notification'; notification: NotificationPersistInput };

// Every push still delivering. Most of them run after their request answered, so nobody waits for them. A delivery
// opens its recipient's home, so a shutdown drains them first.
const deliveries = new Set<Promise<void>>();

// Delivers to one home at a time. A failed delivery is logged and the other homes still get the message, so this
// never rejects.
export function pushToHomes(ownerIds: Iterable<string>, message: HomeMessage): Promise<void> {
    return trackDelivery(deliverToEach(ownerIds, message));
}

async function deliverToEach(ownerIds: Iterable<string>, message: HomeMessage): Promise<void> {
    for (const ownerId of ownerIds) {
        await deliver(ownerId, message).catch((err) =>
            console.error(`home-relay: delivering ${message.type} to ${ownerId} failed:`, err),
        );
    }
}

// Waits for its home however long it takes, because nothing retries a push that gave up.
async function deliver(ownerId: string, message: HomeMessage): Promise<void> {
    const home = await getHomeInTurn(ownerId);
    // A home without a calendar, such as a guest's, ignores every calendar message.
    if (message.type.startsWith('calendar:') && !home.hasCalendar) return;

    switch (message.type) {
        case 'drive:acl-change':
            await home.drive.receiveSharedPathChange(message.path, message.acl, message.actor, message.actorName);
            break;
        case 'drive:recent-open':
            home.drive.touchRecent(message.ownerId, message.mountId, message.pathId);
            break;
        case 'calendar:share':
            if (message.permission) {
                await home.calendar.receiveShare(
                    message.ownerId,
                    message.calendarId,
                    message.name,
                    message.permission,
                    message.actor,
                    message.actorName,
                );
            } else {
                await home.calendar.removeShare(message.ownerId, message.calendarId, message.actor, message.actorName);
            }
            break;
        case 'calendar:request':
            await home.calendar.receiveRequest(message.events, message.link);
            break;
        case 'calendar:invitation-removal':
            if (message.occurrence) {
                await home.calendar.cancelInvitationOccurrence(message.orgEventId, message.orgUserId, {
                    ...message.occurrence,
                    recurrenceId: null,
                });
            } else {
                await home.calendar.removeInvitation(message.orgEventId, message.orgUserId);
            }
            break;
        case 'calendar:rsvp': {
            const who = { ref: message.attendee };
            if (message.recurrenceDate) {
                await home.calendar.receiveRsvpForOccurrence(message.eventId, who, message.status, {
                    recurrenceDate: message.recurrenceDate,
                    recurrenceId: null,
                });
            } else {
                await home.calendar.receiveAttendeeStatus(message.eventId, who, message.status);
            }
            break;
        }
        case 'notification':
            home.notify(message.notification);
            break;
    }
}

// A caller that holds a push back until something else is done hands that wait in here, so a shutdown also waits for a
// push that has not started yet.
export function trackDelivery(delivery: Promise<void>): Promise<void> {
    deliveries.add(delivery);
    return delivery.finally(() => deliveries.delete(delivery));
}

// Waits for every delivery still running and for those that start meanwhile. The pushes of a caller's own loop that
// hasn't reached them yet are not among them.
export async function drainHomeDeliveries(): Promise<void> {
    while (deliveries.size > 0) {
        await Promise.allSettled([...deliveries]);
    }
}

// --- Broadcasts ---

// A closed home has no tab to tell, so this opens no home and stores nothing.
export function broadcastToHomes(ownerIds: Iterable<string>, event: SSEvent): void {
    for (const ownerId of new Set(ownerIds)) loadedHome(ownerId)?.broadcast(event);
}

// The owners a broadcast reaches, so a sender looks up its readers among them only.
export function loadedOwners(): string[] {
    return loadedOwnerIds();
}

// --- Questions to homes ---

// A domain's table of questions: for each kind, the handler that answers it on the Home that was asked.
export type Answerers<Q extends { [K in keyof Q]: { ask: unknown; answer: unknown } }> = {
    [K in keyof Q]: (home: Home, ask: Q[K]['ask']) => Promise<Q[K]['answer']>;
};

type HomeQueries = DriveQueries & CalendarQueries & CallQueries & TeamQueries;

const answerers: Answerers<HomeQueries> = { ...answerDrive, ...answerCalendar, ...answerCall, ...answerTeam };

// Covers the wait for a closing home, for a build slot and the build itself.
export const HOME_OPEN_DEADLINE_MS = 4000;

// One Home's answer, or its refusal, such as a 507 when it is over quota or a 404 when the owner is gone, for a caller
// that must not go on without it.
export async function askHome<K extends keyof HomeQueries>(
    ownerId: string,
    kind: K,
    ask: HomeQueries[K]['ask'],
): Promise<HomeQueries[K]['answer']> {
    return answerers[kind](await openWithinDeadline(ownerId), ask);
}

// An open that answers 404 means the owner is gone or being deleted, and is skipped. A home that fails, or that doesn't
// open within the deadline, is logged and left out, so the others still answer and this never rejects.
export async function getFromHomes<K extends keyof HomeQueries>(
    ownerIds: readonly string[],
    kind: K,
    ask: HomeQueries[K]['ask'],
): Promise<Map<string, HomeQueries[K]['answer']>> {
    const answers = new Map<string, HomeQueries[K]['answer']>();
    await Promise.all(
        ownerIds.map(async (ownerId) => {
            try {
                const home = await openWithinDeadline(ownerId).catch((err) => {
                    if (err instanceof ApiError && err.status === 404) return null;
                    throw err;
                });
                if (home) answers.set(ownerId, await answerers[kind](home, ask));
            } catch (err) {
                console.error(`home-relay: ${kind} from ${ownerId} failed:`, err);
            }
        }),
    );
    return answers;
}

// The deadline only ends this caller's wait: a build cannot be cancelled, so it keeps its slot until it settles.
async function openWithinDeadline(ownerId: string): Promise<Home> {
    const home = getHomeInTurn(ownerId);
    if (await settlesWithin(home, HOME_OPEN_DEADLINE_MS)) return home;
    throw new ApiError(503, `Home ${ownerId} did not open within ${HOME_OPEN_DEADLINE_MS} ms`);
}
