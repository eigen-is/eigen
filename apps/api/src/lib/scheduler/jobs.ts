// The in-process jobs that run on a timer, such as the cleanup of inactive guests and expired sessions, the tick that
// starts the nightly server backup and the sweep of old security log days. The server registers them once at boot,
// and each one is only the call into its own domain.

import { deleteExpiredSessions } from '../auth/auth';
import { cleanupInactiveGuests } from '../auth/guest-cleanup';
import { serverBackupTick } from '../backup/schedule';
import { sweepSecurityLog } from '../security-log/security-log';
import { scheduleInterval } from './scheduler';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const SERVER_BACKUP_TICK_MS = 5 * 60 * 1000;

export function registerScheduledJobs(): void {
    scheduleInterval('guest-cleanup', ONE_DAY_MS, cleanupInactiveGuests);
    scheduleInterval('session-cleanup', ONE_DAY_MS, deleteExpiredSessions);
    scheduleInterval('security-log', ONE_DAY_MS, sweepSecurityLog);
    // Not at boot, when the server is busiest: a night the server was down for starts at the first tick.
    scheduleInterval('server-backup', SERVER_BACKUP_TICK_MS, serverBackupTick, { atStart: false });
}
