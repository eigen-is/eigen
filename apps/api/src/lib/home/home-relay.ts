// Every time one owner's Home reaches into another, it goes through this file. pushToHomes hands a message, such as an
// access change or a notification, to other homes, and a failed delivery never fails its caller. getFromHomes asks many
// homes one question, such as which paths a user watches there: the domain that owns the question keeps its handler, and
// a home too slow to open is left out. Both open few homes at once. broadcastToHomes tells the open tabs of the homes
// that are loaded, and loadedOwners names those homes. Today every call runs in this process. When homes live in
// several processes, only this file has to change.

import type { Attendee, CalendarShare } from '@workspace/lib/types/calendar';
import type { DrivePath, DrivePathRef } from '@workspace/lib/types/drive';
import type { DriveACL } from '@workspace/lib/types/drive-access';
import type { NotificationPersistInput } from '@workspace/lib/types/notification';
import type { Reference } from '@workspace/lib/types/owner';
import type { SSEvent } from '@workspace/lib/types/sse';
import { Semaphore } from '../../utils/semaphore';
import { settlesWithin } from '../../utils/timing';
import type { CalendarQueries } from '../calendar/home-calls';
import { answerCalendar } from '../calendar/home-calls';
import type { InvitationRequest } from '../calendar/types';
import { ApiError } from '../core';
import type { DriveQueries } from '../drive/home-calls';
import { answerDrive } from '../drive/home-calls';
import type { TeamQueries } from '../team/home-calls';
import { answerTeam } from '../team/home-calls';
import { closingHome, getHome, loadedHome, loadedOwnerIds, refuseShutHome } from './get-home';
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
    const home = await openUnderCap(ownerId);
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

// The owners whose homes are loaded, the only ones a broadcast reaches, so a sender can look up its readers among them.
export function loadedOwners(): string[] {
    return loadedOwnerIds();
}

// --- Reads across homes ---

// A domain's table of questions: for each kind, the handler that answers it on the Home that was asked.
export type Answerers<Q extends { [K in keyof Q]: { ask: unknown; answer: unknown } }> = {
    [K in keyof Q]: (home: Home, ask: Q[K]['ask']) => Promise<Q[K]['answer']>;
};

type HomeQueries = DriveQueries & CalendarQueries & TeamQueries;

const answerers: Answerers<HomeQueries> = { ...answerDrive, ...answerCalendar, ...answerTeam };

// Covers the wait for a closing home, for a slot and the open itself.
export const HOME_OPEN_DEADLINE_MS = 4000;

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

// The deadline only ends this caller's wait: an open cannot be cancelled, so it keeps its slot until it settles.
async function openWithinDeadline(ownerId: string): Promise<Home> {
    const home = openUnderCap(ownerId);
    if (await settlesWithin(home, HOME_OPEN_DEADLINE_MS)) return home;
    throw new ApiError(503, `Home ${ownerId} did not open within ${HOME_OPEN_DEADLINE_MS} ms`);
}

// --- Opening a home ---

export const HOME_OPENS_AT_ONCE = 4;

const opens = new Semaphore(HOME_OPENS_AT_ONCE);

// The capped opens still running. Every caller of one owner waits for the same open, so a home that hangs takes one
// slot however many ask for it.
const opening = new Map<string, Promise<Home>>();

// One cap for every open a push or a get makes. A loaded home skips the queue, so a call to it never waits behind
// homes that are opening. The slot covers building a home only: a close can wait minutes on the bucket, so it is
// waited for before the queue, and a handler that reaches another home holds no slot either.
async function openUnderCap(ownerId: string): Promise<Home> {
    if (loadedHome(ownerId)) return getHome(ownerId);
    // A Home being restored or deleted is refused before its close is waited for.
    refuseShutHome(ownerId);
    await closingHome(ownerId)?.close();
    return cappedOpen(ownerId);
}

function cappedOpen(ownerId: string): Promise<Home> {
    let open = opening.get(ownerId);
    if (!open) {
        open = opens.run(() => getHome(ownerId)).finally(() => opening.delete(ownerId));
        opening.set(ownerId, open);
    }
    return open;
}
