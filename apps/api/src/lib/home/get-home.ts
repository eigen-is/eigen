// getHome is the way in to every owner's data. It builds the owner's Home on first use, keeps it in a cache, and hands
// every later caller that same Home until it closes. Every request passes through here, so this is where a Home hears
// of its requests. It keeps a home shut while a restore replaces its folder or a deletion removes it, and every home
// while the shutdown runs. A capped open, such as one home relaying to another, builds under a server-wide cap, and a
// route's open of the same home starts that build at once. It also walks the loaded homes, such as to hand them a
// restart notice.

import { parseOwnerId } from '@workspace/lib/types/owner';
import type { SSEvent } from '@workspace/lib/types/sse';
import { Semaphore } from '../../utils/semaphore';
import type { AsyncSingleton } from '../../utils/singleton';
import { createAsyncSingleton } from '../../utils/singleton';
import { ApiError } from '../core';
import { getOrgExists } from '../org';
import { getTeam } from '../team';
import { getUserById, isGuest } from '../user';
import { GuestHome } from './guest-home';
import type { Home } from './home';
import { getSyntheticOrgUser, OrgHome } from './org-home';
import { getSyntheticTeamUser, TeamHome } from './team-home';
import { UserHome } from './user-home';

export const HOME_OPENS_AT_ONCE = 4;

const builds = new Semaphore(HOME_OPENS_AT_ONCE);

const homeFactories = new Map<string, AsyncSingleton<Home>>();

// The capped builds still waiting for a slot. Aborting one starts it at once.
const queuedBuilds = new Map<string, AbortController>();

// Homes whose folder a restore is replacing. openHome refuses them until the restore is done, so
// nothing opens the folder while it is being moved aside.
const restoringHomes = new Set<string>();

// Homes whose owner is being deleted, from the teardown until better-auth has deleted the owner's row. The row
// and the members' sessions outlive the folder, and a request in that window must not build a new home over it.
const deletingHomes = new Set<string>();

// While shutdownAllHomes runs, openHome refuses every home, so nothing, such as a tab that reconnects its event
// stream, builds one again over the databases the shutdown closes. The process ends right after it.
let shuttingDown = false;

// Whether the cache holds a home for the owner, being built, built or closing. Never opens one.
export function atHome(ownerId: string): boolean {
    return homeFactories.has(ownerId);
}

// The home if it is built and not closing, the only kind whose open tabs can hear an event. Never opens one.
export function loadedHome(ownerId: string): Home | undefined {
    const home = homeFactories.get(ownerId)?.peek();
    return home && !home.closing ? home : undefined;
}

export function loadedOwnerIds(): string[] {
    return [...homeFactories.keys()].filter((ownerId) => loadedHome(ownerId));
}

// A server-wide event, such as a restart notice. It reads no home's data and opens none.
export function broadcastToLoadedHomes(event: SSEvent): void {
    for (const ownerId of homeFactories.keys()) loadedHome(ownerId)?.broadcast(event);
}

// The mark is the lock: a second restore of one home would move a folder aside that the first one is
// still writing, and whichever finished first would unlock the home for both.
export function markHomeRestoring(ownerId: string): void {
    if (restoringHomes.has(ownerId)) throw new ApiError(409, 'Restore already in progress');
    if (deletingHomes.has(ownerId)) throw new ApiError(409, 'A deletion of this home is running');
    restoringHomes.add(ownerId);
}

export function clearHomeRestoring(ownerId: string): void {
    restoringHomes.delete(ownerId);
}

export function markHomeDeleting(ownerId: string): void {
    deletingHomes.add(ownerId);
}

export function isHomeDeleting(ownerId: string): boolean {
    return deletingHomes.has(ownerId);
}

// Once the owner's row is gone, or when the deletion stopped before it removed anything.
export function clearHomeDeleting(ownerId: string): void {
    deletingHomes.delete(ownerId);
}

type OpenOptions = { capped?: boolean };

export async function getHome(ownerId: string, options?: OpenOptions): Promise<Home> {
    return (await openHome(ownerId, options)).touch();
}

// getHome without counting as a request, for background work such as a backup. The caller holds the Home
// while it works: one that nobody requested closes once nothing holds it.
export async function openHome(ownerId: string, { capped = false }: OpenOptions = {}): Promise<Home> {
    // Settles in one or two rounds; the limit only stops a runaway loop.
    for (let attempt = 0; attempt < 100; attempt++) {
        // Checked every round: a restore or a deletion may start while this call waits for a closing home.
        refuseShutHome(ownerId);

        const factory = homeFactories.get(ownerId) ?? installFactory(ownerId, capped);
        // A route never waits in the relay's queue: it starts a build queued there for the same home.
        if (!capped) queuedBuilds.get(ownerId)?.abort();
        let home: Home;
        try {
            home = await factory();
        } catch (err) {
            // Forget a home that failed to build, so the next call tries again.
            if (homeFactories.get(ownerId) === factory) homeFactories.delete(ownerId);
            throw err;
        }
        // Checked again: a restore or a deletion may have started while the home was being built.
        refuseShutHome(ownerId);
        if (!home.closing) {
            home.closeWhenIdle();
            return home;
        }

        // Wait until it has closed and dropped out of the cache, so the next round can't open the
        // same database files while they are still being closed.
        await home.close();
    }
    throw new Error(`openHome: could not obtain a stable home for ${ownerId}`);
}

export function refuseShutHome(ownerId: string): void {
    if (shuttingDown) throw new ApiError(503, 'Eigen is shutting down');
    if (restoringHomes.has(ownerId)) throw new ApiError(503, 'Restore in progress');
    if (deletingHomes.has(ownerId)) throw new ApiError(404, 'Home is being deleted');
}

function installFactory(ownerId: string, capped: boolean): AsyncSingleton<Home> {
    const build = async () => {
        // A restore or a deletion may have started while this build waited for its slot.
        refuseShutHome(ownerId);
        // Only drops the cache entry while it is still this home's: an old home that closes late
        // must not drop its successor.
        const onClosed = () => {
            if (homeFactories.get(ownerId) === factory) homeFactories.delete(ownerId);
        };
        const home = await createHome(ownerId, onClosed);
        try {
            await home.init();
        } catch (err) {
            // Home.init closes itself when one of its parts fails; this also covers what a kind of
            // home does before that.
            await home.close();
            throw err;
        }
        return home;
    };
    const factory: AsyncSingleton<Home> = createAsyncSingleton(() => (capped ? buildInTurn(ownerId, build) : build()));
    homeFactories.set(ownerId, factory);
    return factory;
}

// Every caller of the home shares this one build, so a route that starts it early hands the home to the relay too.
async function buildInTurn(ownerId: string, build: () => Promise<Home>): Promise<Home> {
    const queued = new AbortController();
    queuedBuilds.set(ownerId, queued);
    let started = false;
    const start = () => {
        started = true;
        queuedBuilds.delete(ownerId);
        return build();
    };
    try {
        return await builds.run(start, queued.signal);
    } catch (err) {
        if (started) throw err;
        return start();
    }
}

async function createHome(ownerId: string, onClosed: () => void): Promise<Home> {
    const parsed = parseOwnerId(ownerId);
    switch (parsed.type) {
        case 'user': {
            const user = await getUserById(parsed.id);
            if (!user) throw new ApiError(404, 'User not found');
            return isGuest(user) ? new GuestHome(user, onClosed) : new UserHome(user, onClosed);
        }
        case 'team': {
            const team = await getTeam(parsed.id);
            if (!team) throw new ApiError(404, 'Team not found');
            return new TeamHome(getSyntheticTeamUser(ownerId, team.name), onClosed);
        }
        case 'org': {
            if (!(await getOrgExists(parsed.id))) throw new ApiError(404, 'Organization not found');
            return new OrgHome(getSyntheticOrgUser(ownerId), onClosed);
        }
        case 'invalid':
            throw new ApiError(400, 'Invalid ownerId format');
    }
}

// getHome, checked to be the kind of home the caller expects.
export async function getTeamHome(teamOwnerId: string): Promise<TeamHome> {
    const home = await getHome(teamOwnerId);
    if (!(home instanceof TeamHome)) {
        throw new Error(`Not a team home: ${teamOwnerId}`);
    }
    return home;
}

export async function getUserHome(userId: string): Promise<UserHome> {
    const home = await getHome(userId);
    if (!(home instanceof UserHome)) {
        throw new Error(`Not a user home: ${userId}`);
    }
    return home;
}

export async function evictHome(ownerId: string): Promise<void> {
    // A home that failed to build has nothing to close, and openHome forgets it.
    const home = await homeFactories
        .get(ownerId)?.()
        .catch(() => undefined);
    await home?.close();
}

// Closes every home that is open now. A test file's teardown calls it too, and the next file opens homes again.
export async function shutdownAllHomes(): Promise<void> {
    shuttingDown = true;
    await Promise.allSettled([...homeFactories.values()].map(async (factory) => (await factory()).close()));
    shuttingDown = false;
}
