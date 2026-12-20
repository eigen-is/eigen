// The server's state in Prometheus' text format, for a monitor that scrapes GET /metrics with the key the operator
// set: the build, the backups, the disk, the people on the server, and the sign-ins that failed or were refused since
// the API started. Each scrape reads the status and the accounts afresh, as ./eigen status does; the sign-in counts
// are kept where they happen, by the security log and the protocol limit.

import { timingSafeEqual } from 'node:crypto';
import { getProtocolRefusals } from '../auth/protocol-rate-limit';
import { ApiError } from '../core/errors';
import { getFailedSignIns } from '../security-log/security-log';
import { getAdminGuestRows, getAdminUserRows } from '../user/admin-users';
import { getMetricsToken } from './env';
import { isSetupRequired } from './server-config';
import { getServerStatus } from './server-status';

const DAY_MS = 24 * 60 * 60 * 1000;

// Off, it answers as an unknown path does, with an empty 404; before setup there are no accounts to count. The scheme
// name is case-insensitive (RFC 9110), and both sides are hashed, so they have one length and compare in constant time.
export function requireMetricsToken(authorization: string | undefined): void {
    const token = getMetricsToken();
    if (!token || isSetupRequired()) throw new ApiError(404, '');
    const sent = (authorization ?? '').replace(/^bearer /i, 'Bearer ');
    if (!timingSafeEqual(sha256(sent), sha256(`Bearer ${token}`))) throw new ApiError(401, 'Unauthorized');
}

export async function renderMetrics(): Promise<string> {
    const { version, diskFree, diskTotal, backup } = await getServerStatus();
    const userRows = getAdminUserRows();
    const guestRows = getAdminGuestRows();
    const members = userRows.filter(({ deactivatedAt }) => !deactivatedAt);
    const guests = guestRows.filter(({ deactivatedAt }) => !deactivatedAt);
    const now = Date.now();
    const activeMembers = (days: number) =>
        members.filter(({ lastActiveAt }) => lastActiveAt && now - lastActiveAt.getTime() <= days * DAY_MS).length;
    return [
        metric('eigen_build_info', 'gauge', 'The version of Eigen this server runs.', { [version]: 1 }, 'version'),
        backup.newestGoodAt
            ? metric(
                  'eigen_backup_last_success_timestamp_seconds',
                  'gauge',
                  'When the newest server backup that holds every home whole was made, in Unix seconds.',
                  Math.floor(backup.newestGoodAt.getTime() / 1000),
              )
            : '',
        metric(
            'eigen_backup_last_failed',
            'gauge',
            '1 when the newest scheduled backup failed.',
            backup.scheduledFailure ? 1 : 0,
        ),
        metric(
            'eigen_backup_not_uploaded',
            'gauge',
            '1 when the newest scheduled backup should be in the backup bucket but its upload failed or never ran.',
            backup.scheduledNotUploaded ? 1 : 0,
        ),
        metric('eigen_disk_available_bytes', 'gauge', 'Free space on the data disk that Eigen may use.', diskFree),
        metric('eigen_disk_size_bytes', 'gauge', 'Size of the data disk.', diskTotal),
        metric(
            'eigen_users',
            'gauge',
            'Accounts by kind; a deactivated member or guest counts only as deactivated.',
            {
                member: members.length,
                guest: guests.length,
                deactivated: userRows.length + guestRows.length - members.length - guests.length,
            },
            'kind',
        ),
        metric(
            'eigen_active_users_7d',
            'gauge',
            'Members, not deactivated, who signed in or used Eigen in a browser in the last 7 days.',
            activeMembers(7),
        ),
        metric(
            'eigen_active_users_30d',
            'gauge',
            'Members, not deactivated, who signed in in the last 30 days or used Eigen in a browser in the last 7.',
            activeMembers(30),
        ),
        metric(
            'eigen_sign_in_failures_total',
            'counter',
            'Failed sign-ins since the API started, by the way in.',
            getFailedSignIns(),
            'via',
        ),
        metric(
            'eigen_sign_in_refused_total',
            'counter',
            'Mail and DAV sign-ins refused by the failure limit since the API started.',
            getProtocolRefusals(),
            'via',
        ),
    ].join('');
}

// One metric's HELP and TYPE lines and its samples: one plain value, or one per value of `label`.
function metric(
    name: string,
    type: 'gauge' | 'counter',
    help: string,
    values: number | Readonly<Record<string, number>>,
    label = '',
): string {
    const samples =
        typeof values === 'number'
            ? [`${name} ${values}`]
            : Object.entries(values).map(([key, value]) => `${name}{${label}="${key}"} ${value}`);
    return [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...samples, ''].join('\n');
}

function sha256(text: string): Buffer {
    return Bun.CryptoHasher.hash('sha256', text);
}
