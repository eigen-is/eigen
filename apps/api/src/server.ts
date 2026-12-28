// The API server, which the entry point loads once this process holds its data folder. It runs the recoveries a restart
// needs, the update pass of Eigen 0.5.0 and the removal of SSO members' passwords, then starts the HTTP server and what
// runs beside it, such as the control socket, the socket the bundled Postfix looks addresses up on, the scheduled jobs
// and the event-loop lag sampler. On SIGTERM or SIGINT it stops listening, lets the requests already running finish,
// stops the rest in order, the homes last, and only then gives up the data folder's lock.

import { MAX_REQUEST_BODY_BYTES } from '@workspace/lib/constants/mount';
import { app } from './app';
import { releaseInstanceLock } from './instance-lock';
import { removePasswordsOfSsoMembers } from './lib/auth/sso';
import { drainBackupJobs } from './lib/backup/jobs';
import { recoverRestoresAfterRestart, recoverServerBackupsAfterRestart } from './lib/backup/recovery';
import { isBundledMailServer, isMailAppEnabled, isProduction } from './lib/config/env';
import { assertMailDomainUnchanged, getPublicConfig, isSetupRequired } from './lib/config/server-config';
import { documentTransformRunner, mailTransformRunner, textTransformRunner } from './lib/document/transform/runner';
import { beginShutdown, shutdownAllHomes } from './lib/home';
import { drainHomeDeliveries } from './lib/home/home-relay';
import { runUpdatePass } from './lib/home/update-pass';
import { setShutdownDrainDeadline } from './lib/mount/upload-limits';
import { registerScheduledJobs } from './lib/scheduler/jobs';
import { stopAllSchedules } from './lib/scheduler/scheduler';
import { writeSecurityLog } from './lib/security-log/security-log';
import { createSetupLink } from './lib/setup/setup-token';
import { startControlSocket } from './routes/control';
import { startMailLookup } from './routes/mail-lookup';
import { startLoopLagSampler } from './utils/loop-lag';
import { settlesWithin } from './utils/timing';

// How long a shutdown may spend uploading pending S3 writes. With the waits before it, it stays below docker-compose's
// stop_grace_period, and an upload that doesn't make it runs again at the next boot.
const SHUTDOWN_DRAIN_BUDGET_MS = 20_000;

// How long a shutdown waits for the requests still running when it stopped listening. One that takes longer, such as
// a big download to a slow client, meets closed databases.
const SHUTDOWN_REQUEST_BOUND_MS = 10_000;

// How long a shutdown waits for the deliveries into other homes before it closes the homes. A delivery
// that hangs, such as on a stalled bucket, is given up after it, so the upload time above stays whole.
const SHUTDOWN_DELIVERY_BOUND_MS = 10_000;

recoverRestoresAfterRestart();

assertMailDomainUnchanged();

// After the restores are put right, so it converts the home folders that stay, and before anything opens a home.
await runUpdatePass();

await recoverServerBackupsAfterRestart();

// Before it listens, so no one signs in with a password that goes.
removePasswordsOfSsoMembers();

const server = app.listen({
    // 8000 in every deployment, because Caddy, Dovecot and the container healthcheck all name it. The override runs a
    // second API beside it, such as a test's child process or a second dev stack.
    port: Number(process.env['EIGEN_API_PORT']) || 8000,
    // The streaming parser and the backup upload check their own limits per file. This is the backstop
    // under both.
    maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
    // Bun closes a silent connection, which would cut off a slow response that sends nothing until it is done. 200 s
    // covers the protocol routes; transforms and copies switch it off per request with server.timeout(request, 0).
    idleTimeout: 200,
});

console.log(`🦊 Elysia is running at ${app.server?.hostname}:${app.server?.port}`);

const controlSocket = startControlSocket();

const mailLookup = isBundledMailServer() ? startMailLookup() : null;

if (isMailAppEnabled()) mailTransformRunner.keepSpare();

// `bun run dev` has no ./eigen setup to print the link.
if (!isProduction() && isSetupRequired()) console.log(`Finish the setup at ${createSetupLink().setupUrl}`);

registerScheduledJobs();

writeSecurityLog({ kind: 'started', version: getPublicConfig().version });

startLoopLagSampler();

async function gracefulShutdown(signal: string) {
    console.log(`\n${signal} received, shutting down gracefully...`);
    stopAllSchedules();
    // Stops listening. The requests already running go on, and it settles once the last connection has closed.
    const stopped = server.stop();
    controlSocket.stop();
    // An event stream or a collab socket never ends by itself, so it ends here and the wait is for the requests. They
    // finish first, because a request can wait on a transform or start a backup job or a delivery.
    beginShutdown();
    if (!(await settlesWithin(stopped, SHUTDOWN_REQUEST_BOUND_MS))) {
        console.warn(`[shutdown] gave up waiting for requests after ${SHUTDOWN_REQUEST_BOUND_MS} ms`);
    }
    // Postfix asks for every recipient of a message, so the lookup answers until a Send still running is done. After
    // that Postfix's next lookup fails and it tells the sender to retry.
    mailLookup?.stop(true);
    // The transforms stop before the mounts and databases close below: a job holds no database, but its result must not
    // land during the teardown.
    await Promise.all([documentTransformRunner.close(), mailTransformRunner.close(), textTransformRunner.close()]);
    // A running snapshot reads databases shutdownAllHomes is about to close, and a half-done restore would leave a user
    // with no home folder. So the backup jobs settle before the S3 drain time starts counting.
    await drainBackupJobs();
    // A delivery reopens its recipient's home, so every delivery still running finishes before the homes close.
    if (!(await settlesWithin(drainHomeDeliveries(), SHUTDOWN_DELIVERY_BOUND_MS))) {
        console.warn(`[shutdown] gave up waiting for home pushes after ${SHUTDOWN_DELIVERY_BOUND_MS} ms`);
    }
    // Each mount uploads its queue during its close, until this deadline. That runs after the last writes
    // of the close are queued and before metadata.db closes.
    setShutdownDrainDeadline(Date.now() + SHUTDOWN_DRAIN_BUDGET_MS);
    await shutdownAllHomes();
    releaseInstanceLock();
    console.log('All homes shut down, exiting.');
    process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
