import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { eventLoopTurn, JsonStore } from '../../lib/core';
import type { Drive } from '../../lib/drive';
import type { HomeSettings } from '../../lib/home/home';
import { Home } from '../../lib/home/home';
import type { Mail } from '../../lib/mail/mail-domain';
import type { User } from '../../lib/user';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';

// AUDIT 13: Home.init() opens subsystem DBs + starts upload/reindex timers in parallel. If one
// subsystem's init() throws, the peers that already initialized must be torn down — otherwise their
// open fds + live intervals leak for the process lifetime. This drives that path with fakes: mail's
// init() throws while drive's init() is held open by a gate, and asserts drive.destruct() ran — but
// only AFTER drive.init() finished (the allSettled-before-teardown invariant: a regression back to
// Promise.all would tear down while the peer is still mid-init).
class LeakProbeHome extends Home {
    public override readonly settings = new JsonStore<HomeSettings>(this.fs, 'settings.json', {});
    private driveInitCompleted = false;
    public driveInitCompletedWhenDestructRan: boolean | undefined;

    public constructor(driveInitGate: Promise<void>) {
        super({ id: 'leak-probe' } as User, join(TEST_DATA_DIR, 'leak-probe'));

        this._drive = {
            init: async () => {
                await driveInitGate;
                this.driveInitCompleted = true;
            },
            destruct: async () => {
                this.driveInitCompletedWhenDestructRan = this.driveInitCompleted;
            },
        } as unknown as Drive;

        this._mail = {
            init: async () => {
                throw new Error('mail boom');
            },
            destruct: async () => {},
        } as unknown as Mail;
    }
}

// P2 batch review: settings.load() runs BEFORE the subsystem allSettled block — its throw must take
// the same failure path (shutdown + waiter rejection) instead of stranding queued init() callers.
class CorruptSettingsStore extends JsonStore<HomeSettings> {
    public override async load(): Promise<void> {
        throw new Error('settings corrupt');
    }
}

class CorruptSettingsHome extends Home {
    public override readonly settings = new CorruptSettingsStore(this.fs, 'settings.json', {});
    public driveDestructRan = false;

    public constructor() {
        super({ id: 'corrupt-settings-probe' } as User, join(TEST_DATA_DIR, 'corrupt-settings-probe'));

        this._drive = {
            init: async () => {},
            destruct: async () => {
                this.driveDestructRan = true;
            },
        } as unknown as Drive;
    }
}

describe('Home.init partial-failure teardown (AUDIT 13)', () => {
    test('a subsystem init failure tears down the already-initialised peers, after they all finished', async () => {
        let releaseDriveInit!: () => void;
        const home = new LeakProbeHome(
            new Promise((resolve) => {
                releaseDriveInit = resolve;
            }),
        );

        const initPromise = home.init();
        // Flush the queue so mail's rejection has propagated while drive.init is still gated — a
        // Promise.all regression would run teardown here, mid-init, recording driveInitCompleted=false.
        await eventLoopTurn();
        releaseDriveInit();

        expect((await rejectionOf(initPromise)).message).toContain('mail boom');
        expect(home.driveInitCompletedWhenDestructRan).toBe(true);
    });

    test('concurrent init() callers queued during a failing init are rejected, not left hanging', async () => {
        let releaseDriveInit!: () => void;
        const home = new LeakProbeHome(
            new Promise((resolve) => {
                releaseDriveInit = resolve;
            }),
        );

        const first = home.init(); // marks initialization started before its first await
        // Observe settledness instead of awaiting `queued` — a regression that leaves the waiter
        // pending forever should fail this test fast, not hang the suite.
        let queuedError: Error | undefined;
        home.init().catch((e: Error) => {
            queuedError = e;
        });
        releaseDriveInit();

        expect((await rejectionOf(first)).message).toContain('mail boom');
        // The failure path rejects waiters before rethrowing, so by now the queued call has settled.
        await eventLoopTurn();
        expect(queuedError?.message).toBe('mail boom');
    });

    test('a second init() after a failed one re-rejects instead of hanging', async () => {
        const home = new LeakProbeHome(Promise.resolve());

        expect((await rejectionOf(home.init())).message).toContain('mail boom');
        expect((await rejectionOf(home.init())).message).toContain('mail boom');
    });

    test('a settings.load() failure rejects queued init() callers and tears the instance down', async () => {
        const home = new CorruptSettingsHome();

        const first = home.init(); // marks initialization started before its first await
        // Observe settledness instead of awaiting `queued` — a regression that leaves the waiter
        // pending forever should fail this test fast, not hang the suite.
        let queuedError: Error | undefined;
        home.init().catch((e: Error) => {
            queuedError = e;
        });

        expect((await rejectionOf(first)).message).toContain('settings corrupt');
        await eventLoopTurn();
        expect(queuedError?.message).toBe('settings corrupt');
        expect(home.driveDestructRan).toBe(true);
    });
});
