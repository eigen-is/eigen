// The soak's one process, started by the soak's shell script on a stack it installed: the preflight that each address has its own
// rate-limit bucket, the quotas, the users and the outsider each signed in from its own address, each domain's seed,
// a worker loop per user beside the chaos, the health probe and, in a heavy run, the backups until the deadline, then
// the final restart, each domain's final check, the sweep and the summary. `final` repeats only the final part on a
// kept stack.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { RATE_LIMIT_PER_MINUTE } from '@workspace/lib/constants/rate-limit';
import { makeCalendar } from './calendar';
import { apiStarts, chaos, chaosEvent, pendingUploads, readWindows, waitHealthy } from './chaos';
import { makeChat } from './chat';
import { makeDocuments } from './documents';
import { makeDrive } from './drive';
import { backups, MAX_UPLOAD_MB, makeHeavy } from './heavy';
import type { Client, Domain, Problem, Run, Stack, User } from './lib';
import {
    hex,
    ipOf,
    knob,
    MAX_USERS,
    makeClient,
    readKnobs,
    readStack,
    record,
    rng,
    say,
    sh,
    signIn,
    tools,
} from './lib';
import { makeMail } from './mail';
import type { Preflight } from './summary';
import { report } from './summary';
import { sweep } from './sweep';

const DOMAINS: ((run: Run) => Domain)[] = [makeDrive, makeMail, makeCalendar, makeDocuments, makeChat];
const BURST = RATE_LIMIT_PER_MINUTE + 1;
const SAVE_EVERY_MS = 30_000;

type Account = { email: string; password: string };
type Accounts = { users: Account[]; outsider: Account };

async function main(dir: string, finalOnly: boolean): Promise<boolean> {
    const stack = readStack(join(dir, 'stack.env'));
    const knobs = readKnobs();
    if (knobs.users < 2 || knobs.users > MAX_USERS) throw new Error(`USERS=${knobs.users}: between 2 and ${MAX_USERS}`);
    if (knobs.heavyBigMB > MAX_UPLOAD_MB) throw new Error(`HEAVY_BIG_MB=${knobs.heavyBigMB}: at most ${MAX_UPLOAD_MB}`);
    const spec = (name: string, ip: string) => ({ dir, stack, name, ip, ratePerMin: knobs.userRate });
    const admin = await signIn(spec('admin', ipOf('admin')), stack.adminEmail, stack.adminPassword);

    if (!finalOnly) {
        const preflight = await preflightBurst(dir, stack, admin);
        writeFileSync(join(dir, 'preflight.json'), JSON.stringify(preflight));
        if (!preflight.burst429 || preflight.userStatus !== 200) {
            say('preflight failed: the per-IP limit does not see X-Real-IP; is this a static install?');
            return false;
        }
        const quotas = await admin.api.settings.server.put({
            quotas: {
                homeDataMaxMB: 200_000,
                defaultMountMaxSizeMB: 100_000,
                maxUploadSizeMB: MAX_UPLOAD_MB,
                trashRetentionDays: 0,
            },
        });
        if (quotas.error) throw new Error(`quotas: ${quotas.status} ${JSON.stringify(quotas.error)}`);
    }
    const accounts = finalOnly ? readAccounts(dir) : await createAccounts(dir, stack.run, knobs.users, admin);
    const users: User[] = await Promise.all(
        accounts.users.map(async (account, i) => ({
            ...(await signIn(spec(`u${i}`, ipOf(i)), account.email, account.password)),
            i,
            tools: tools(rng(knobs.seed * 1000 + i + 1)),
        })),
    );
    const outsider = await signIn(
        spec('outsider', ipOf('outsider')),
        accounts.outsider.email,
        accounts.outsider.password,
    );
    const run: Run = { dir, stack, knobs, admin, outsider, users, windows: finalOnly ? readWindows({ dir }) : [] };
    const domains = [...DOMAINS, ...(knobs.heavy ? [makeHeavy] : [])].map((make) => make(run));

    if (!finalOnly) {
        for (const domain of domains) {
            say(`seeding ${domain.name}`);
            await domain.seed();
        }
        chaosEvent(run, { event: 'api-starts', n: await apiStarts(stack) });
        await work(run, domains);
    }
    return await finalCheck(run, domains);
}

// One cheap request past the limit from one address must draw a 429, and a user's next request from its own address must not.
async function preflightBurst(dir: string, stack: Stack, admin: Client): Promise<Preflight> {
    const burst = makeClient({ dir, stack, name: 'burst', ip: ipOf('burst'), ratePerMin: 10 * BURST });
    let burst429 = false;
    for (let sent = 0; sent < BURST; sent += 50) {
        const answers = await Promise.all(
            Array.from({ length: Math.min(50, BURST - sent) }, () => burst.api.p.config.get()),
        );
        burst429 ||= answers.some((answer) => answer.status === 429);
    }
    const userStatus = (await admin.api.p.config.get()).status;
    say(`preflight: the burst drew a 429: ${burst429}; the admin from its own address: ${userStatus}`);
    return { burst429, userStatus };
}

function readAccounts(dir: string): Accounts {
    return JSON.parse(readFileSync(join(dir, 'users.json'), 'utf8'));
}

async function createAccounts(dir: string, runName: string, n: number, admin: Client): Promise<Accounts> {
    const secret = hex(crypto.getRandomValues(new Uint8Array(12)));
    const make = async (name: string, email: string): Promise<Account> => {
        const password = `soak-${runName}-${name}-${secret}`;
        const answer = await admin.api.settings.users.post({ name: `Soak ${name}`, email, password, role: 'member' });
        if (answer.error) throw new Error(`create ${email}: ${answer.status} ${JSON.stringify(answer.error)}`);
        return { email, password };
    };
    const accounts: Accounts = {
        users: await Promise.all(Array.from({ length: n }, (_, i) => make(`u${i}`, `soak${i}@eigen.test`))),
        outsider: await make('outsider', 'outsider@eigen.test'),
    };
    writeFileSync(join(dir, 'users.json'), JSON.stringify(accounts));
    return accounts;
}

// Each user's loop picks a domain by its W_<NAME> weight, then one of its ops by the op's weight, until the deadline.
async function work(run: Run, domains: readonly Domain[]): Promise<void> {
    const deadline = Date.now() + run.knobs.durationMin * 60_000;
    const weighted = domains.map((domain) => ({
        domain,
        weight: knob(`W_${domain.name.toUpperCase()}`, domain.weight),
    }));
    if (weighted.every((w) => w.weight === 0)) throw new Error('every W_<NAME> is 0, so no user has work');
    const probe = new Worker(join(import.meta.dir, 'health.ts'), { workerData: { dir: run.dir, stack: run.stack } });
    const chaosDone = chaos(run, deadline);
    const backupsDone = run.knobs.heavy ? backups(run) : undefined;
    const saver = setInterval(() => {
        for (const domain of domains) domain.save();
    }, SAVE_EVERY_MS);
    say(`running ${run.users.length} users until ${new Date(deadline).toISOString()}`);
    await Promise.all(
        run.users.map(async (user) => {
            while (Date.now() < deadline) {
                const { domain } = user.tools.weighted(weighted);
                const op = user.tools.weighted(domain.ops);
                try {
                    await op.run(user);
                } catch (error) {
                    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
                    const crash = { domain: domain.name, op: `${op.name} crash`, from: Date.now() };
                    record(run, user, crash, { status: 0, cls: 'FAIL_OUTCOME', detail: detail.slice(0, 500) });
                }
                await Bun.sleep(Math.floor(user.tools.rand() * run.knobs.thinkMs * 2));
            }
        }),
    );
    say('the workers are done; waiting for chaos and the backups to end');
    clearInterval(saver);
    await chaosDone;
    await backupsDone;
    await probe.terminate();
}

// After a graceful restart every read comes from disk; then the queues drain, and each domain and the sweep check.
async function finalCheck(run: Run, domains: readonly Domain[]): Promise<boolean> {
    const problems: Problem[] = [];
    say('final check: restarting eigen-api');
    chaosEvent(run, { event: 'final-restart' });
    const restarted = await sh(['docker', 'restart', '-t', '90', run.stack.api]);
    if (restarted.code !== 0) problems.push({ what: 'final restart', detail: restarted.out });
    if (!(await waitHealthy(run.stack)))
        problems.push({ what: 'final restart', detail: 'no /health 200 in 10 minutes' });
    chaosEvent(run, { event: 'api-starts', n: await apiStarts(run.stack) });
    const drainDeadline = Date.now() + run.knobs.finalDrainS * 1000;
    for (;;) {
        const pending = await pendingUploads(run.stack, Date.now());
        if (pending.every((mount) => mount.pending === 0)) break;
        if (Date.now() > drainDeadline) {
            const left = pending.filter((mount) => mount.pending > 0).map((mount) => `${mount.label} ${mount.pending}`);
            problems.push({ what: 'pending uploads left', detail: left.join(', ') });
            break;
        }
        await Bun.sleep(5000);
    }
    for (const domain of domains) {
        say(`final check: ${domain.name}`);
        try {
            problems.push(...(await domain.final()));
        } catch (error) {
            problems.push({
                what: `${domain.name} final crash`,
                detail: String(error).slice(0, 500),
            });
        }
    }
    say('final check: the outsider sweep');
    problems.push(
        ...(await sweep(
            run,
            domains.flatMap((domain) => domain.canaryTokens()),
        )),
    );
    writeFileSync(join(run.dir, 'final-check.json'), JSON.stringify({ problems }, null, 1));
    await dumpLogs(run);
    return report(run.dir).pass;
}

// The containers keep their logs across a restart, so one dump at the end holds the whole run.
async function dumpLogs(run: Run): Promise<void> {
    const { stack } = run;
    for (const [name, container] of [
        ['api', stack.api],
        ['postfix', stack.postfix],
        ['dovecot', stack.dovecot],
    ]) {
        const logs = await sh(['sh', '-c', `docker logs -t ${container} > '${join(run.dir, `${name}.log`)}' 2>&1`]);
        if (logs.code !== 0) say(`docker logs ${container}: ${logs.out}`);
    }
}

if (import.meta.main) {
    const [dir, mode] = process.argv.slice(2);
    if (!dir || !existsSync(join(dir, 'stack.env')) || (mode !== undefined && mode !== 'final')) {
        throw new Error('give a run folder that holds stack.env, and `final` to repeat only the final check');
    }
    process.on('SIGINT', () => {
        writeFileSync(join(dir, 'interrupted'), new Date().toISOString());
        Bun.spawnSync(['docker', 'unpause', readStack(join(dir, 'stack.env')).minio], { stderr: 'ignore' });
        report(dir);
        process.exit(130);
    });
    try {
        process.exit((await main(dir, mode === 'final')) ? 0 : 1);
    } catch (error) {
        say('the soak crashed:', error);
        if (!existsSync(join(dir, 'final-check.json'))) {
            const problems: Problem[] = [{ what: 'harness crash', detail: String(error).slice(0, 500) }];
            writeFileSync(join(dir, 'final-check.json'), JSON.stringify({ problems }, null, 1));
        }
        report(dir);
        process.exit(1);
    }
}
