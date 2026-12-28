// Runs the API's document transforms in child processes: a runner admits jobs into a bounded queue with two priorities
// and gives each a child of its own, killed after it. An overloaded or failing runner refuses with a 503 and never falls
// back to the main thread, whose event-loop freeze it exists to remove. There are three. The document runner, for work
// such as previews, exports and imports, runs one child at a time, so one Yjs heap exists at once, and a heavy process
// of the API's own, such as the PDF render, holds its slot. The mail runner cleans the HTML of a message someone opens,
// and the text runner renders a code or Markdown file's preview.

import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Subprocess } from 'bun';
import { ApiError } from '../../core/errors';
import type {
    ChildAck,
    ChildMediaRequest,
    ChildRequestEnvelope,
    ChildResponseEnvelope,
    DocumentTransformRequest,
    DocumentTransformResponse,
    ExportMedia,
    ParentMediaReply,
    TransformError,
    TransformWarning,
} from './protocol';
import { inputBytesOf, resultBytes, toTransformError } from './protocol';

export type TransformPriority = 'foreground' | 'background';

// Each kind's kill deadline, which bounds a runaway, and its admission cost, what it is expected to take from the queue.
export const TRANSFORM_LIMITS: Record<
    DocumentTransformRequest['kind'],
    Pick<RunOptions, 'deadlineMs' | 'admissionCostMs'>
> = {
    preview: { deadlineMs: 30_000, admissionCostMs: 15_000 },
    // Heavy but user-requested work (exports, imports and conversions); the PDF subprocess keeps its own deadline.
    export: { deadlineMs: 120_000, admissionCostMs: 30_000 },
    import: { deadlineMs: 120_000, admissionCostMs: 30_000 },
    // Search reindexing: nobody waits on it, but a stuck job must not hold the single active child away from
    // user-facing work. It reuses the preview cost.
    'extract-text': { deadlineMs: 30_000, admissionCostMs: 15_000 },
    // A reader's whole document as one update: a materialize, a look at which comments the document shows, which for a
    // workbook lands its log, and an encode, so a preview's limits.
    'collab-state': { deadlineMs: 30_000, admissionCostMs: 15_000 },
    // A workbook's log folded at its close, in the background. A long log folds until just before the deadline, so
    // the one child it holds is priced at all of it.
    compact: { deadlineMs: 30_000, admissionCostMs: 30_000 },
    // A saved version made the workbook's book again, while its user waits: a load of the version and one recalc.
    restore: { deadlineMs: 60_000, admissionCostMs: 30_000 },
    // A read of what a document's current state names, before a sweep. It is a materialize and a walk, so it gets a
    // preview's cost and room for a large document.
    references: { deadlineMs: 60_000, admissionCostMs: 15_000 },
    // A message opens as plain text once its HTML takes longer, so its reader waits for neither.
    'mail-body': { deadlineMs: 5_000, admissionCostMs: 1_000 },
    // A file shows as plain text once its rendering takes longer. Its child starts cold, which a slow host needs time for.
    'text-body': { deadlineMs: 10_000, admissionCostMs: 1_000 },
};

const MAX_QUEUED_JOBS = 16;
// Background work may hold only part of the queue, so a mass reindex can't 503 the jobs someone waits for.
const MAX_QUEUED_BACKGROUND = 8;
const MAX_PREDICTED_WAIT_MS = 120_000;
const CLOSE_GRACE_MS = 5_000;
// A killed child stuck in the kernel can't exit, and must not hold the shutdown.
const KILL_WAIT_MS = 1_000;
// The client shows these word for word, so they stay readable for a person.
export const BUSY_MESSAGE = 'The server is busy, please try again in a moment';
export const TOO_LARGE_TO_EXPORT = 'Export failed: the document is too big, or it used too much memory';

// Linux alone takes these limits, as macOS refuses setrlimit for the data segment. $1 is the data segment in KiB, $2
// the CPU seconds, and the rest is the command.
const LIMITED_COMMAND =
    'echo 1000 > /proc/self/oom_score_adj; echo 0 > /proc/self/coredump_filter; ulimit -d "$1" 2>/dev/null || echo "memory limit not applied" >&2; ulimit -St "$2"; ulimit -c 0; shift 2; exec "$@"';
// GC and JIT threads spend CPU on every core beside the job's own, so the CPU limit is the deadline on each, plus slack.
const CPU_SLACK_SECONDS = 60;
// The machine's memory, or the cgroup's where there is one, as Bun's constrainedMemory() answers both. A child never
// claims more memory than there is.
const MACHINE_MEMORY_KIB = Math.floor(process.constrainedMemory() / 1024);
// JSC reserves 512 MB for JIT code inside the data limit, so a smaller reservation hands most of it back to the heap.
const JIT_RESERVATION_BYTES = '67108864';
// A heap allocation JSC can't satisfy aborts the child, faults it or traps it (x86-64's crash), and the kernel's OOM
// killer sends SIGKILL.
const OUT_OF_MEMORY_SIGNALS = new Set<number | NodeJS.Signals>(['SIGABRT', 'SIGSEGV', 'SIGBUS', 'SIGTRAP', 'SIGKILL']);

// captureMs and prepMs are the caller's main-thread time before the job, for its log line. prepareMedia answers an
// export child that asks for the media its document names, and its signal aborts once the job ends.
export type RunOptions = {
    priority: TransformPriority;
    deadlineMs: number;
    admissionCostMs: number;
    captureMs?: number;
    prepMs?: number;
    prepareMedia?: (names: string[], signal: AbortSignal) => Promise<ExportMedia[]>;
    signal?: AbortSignal;
};

type QueuedJob = {
    id: number;
    priority: TransformPriority;
    admissionCostMs: number;
    enqueuedAt: number;
    resolve: (response: DocumentTransformResponse) => void;
};

type ChildJob = QueuedJob & {
    request: DocumentTransformRequest;
    deadlineMs: number;
    captureMs?: number;
    prepMs?: number;
    prepareMedia?: RunOptions['prepareMedia'];
};

// Work that runs in the parent while it holds the slot, so the process it starts never runs beside a child.
type HeldJob = QueuedJob & { work: (signal: AbortSignal) => Promise<void> };

type Job = ChildJob | HeldJob;

// Why the runner killed a child itself.
type RunnerKill = 'timeout' | 'canceled' | 'shutdown';
type ChildOutcome = RunnerKill | 'out-of-memory' | 'crashed';

// A child process and who hears from it: its job, or while it is a spare the runner. A child's end is read once it both
// exited and closed its channel, since Bun can deliver its last message after the exit.
type Child = {
    process: Subprocess;
    exited: boolean;
    onMessage: (message: ChildMessage) => void;
    onEnd: () => void;
};
type ChildMessage = Partial<ChildAck & ChildMediaRequest & ChildResponseEnvelope> | null;

type ActiveJob = {
    kill: (reason: RunnerKill) => void;
    settle: (response: DocumentTransformResponse) => void;
    admissionCostMs: number;
};

const OUTCOME_MESSAGES: Record<ChildOutcome, string> = {
    timeout: 'Document transform timed out',
    canceled: 'Request was canceled',
    shutdown: 'Server is shutting down',
    'out-of-memory': 'Document transform ran out of memory',
    crashed: 'Document transform failed',
};

function errorResponse(code: TransformError['code'], message: string): DocumentTransformResponse {
    return { ok: false, error: { code, message } };
}

function failed(outcome: ChildOutcome, acked = true): DocumentTransformResponse {
    const message = OUTCOME_MESSAGES[outcome];
    return { ok: false, error: { code: outcome, message, ...(!acked && { beforeAck: true }) } };
}

// How a child that ended without a reply ended. A death after it took the job is the job's memory; one before it, or
// by any other signal or exit, is a crash: a broken install is not a file too large.
function childOutcome(
    signal: number | NodeJS.Signals | null,
    killedBy: RunnerKill | undefined,
    acked: boolean,
): ChildOutcome {
    if (killedBy) return killedBy;
    if (acked && signal && OUT_OF_MEMORY_SIGNALS.has(signal)) return 'out-of-memory';
    return 'crashed';
}

// The heavy processes the API spawns, the transform child and WeasyPrint, run under the same limits.
export function limitedCommand(command: string[], deadlineMs: number, memoryLimitKiB = MACHINE_MEMORY_KIB): string[] {
    if (process.platform !== 'linux') return command;
    const cpuSeconds = Math.ceil(deadlineMs / 1000) * availableParallelism() + CPU_SLACK_SECONDS;
    return ['/bin/sh', '-c', LIMITED_COMMAND, 'sh', String(memoryLimitKiB), String(cpuSeconds), ...command];
}

// An import has no source document type, so it logs the type it produces.
function requestType(request: DocumentTransformRequest): string {
    return request.kind === 'import' ? request.targetType : request.documentType;
}

function requestFormat(request: DocumentTransformRequest): string {
    if (request.kind === 'export') return request.format;
    if (request.kind === 'import') return request.sourceFormat;
    return '-';
}

// The count or the bytes a warning carries is the diagnostic, since a bare code hides how many blobs were skipped.
// recalc-failed's message stays out of the logs, because it can quote document content.
function formatWarning(warning: TransformWarning): string {
    if ('count' in warning) return `${warning.code}:${warning.count}`;
    if ('bytes' in warning) return `${warning.code}:${warning.bytes}`;
    return warning.code;
}

// `memoryLimitKiB` is never more than the machine has. `preload` names the kind every child loads its modules for as it
// starts, which is what a spare waits with.
type RunnerOptions = {
    entry?: string;
    maxActiveChildren?: number;
    memoryLimitKiB?: number;
    preload?: 'mail-body';
};

export class DocumentTransformRunner {
    private readonly entry: string;
    private readonly maxActiveChildren: number;
    private readonly memoryLimitKiB: number;
    private readonly preload: RunnerOptions['preload'];
    private foreground: Job[] = [];
    private background: Job[] = [];
    private readonly active = new Map<number, ActiveJob>();
    private nextJobId = 1;
    private closing = false;
    private keepsSpare = false;
    private spare: Child | undefined;

    public constructor(opts: RunnerOptions = {}) {
        this.entry = opts.entry ?? fileURLToPath(new URL('./child', import.meta.url));
        this.maxActiveChildren = opts.maxActiveChildren ?? 1;
        this.memoryLimitKiB = Math.min(opts.memoryLimitKiB ?? MACHINE_MEMORY_KIB, MACHINE_MEMORY_KIB);
        this.preload = opts.preload;
    }

    // Callable ahead of run(), so a caller can refuse before it pays for an expensive input.
    public assertAdmissible(priority: TransformPriority): void {
        if (this.closing) this.refuse(priority, 'closing');
        if (this.foreground.length + this.background.length >= MAX_QUEUED_JOBS) this.refuse(priority, 'queue-full');
        if (priority === 'background' && this.background.length >= MAX_QUEUED_BACKGROUND) {
            this.refuse(priority, 'background-share');
        }
        if (priority === 'foreground') {
            let predictedWaitMs = this.foreground.reduce((sum, job) => sum + job.admissionCostMs, 0);
            for (const active of this.active.values()) predictedWaitMs += active.admissionCostMs;
            if (predictedWaitMs > MAX_PREDICTED_WAIT_MS) this.refuse(priority, 'predicted-wait', predictedWaitMs);
        }
    }

    // Overload is an outcome too, so a flood of 503s shows in the logs with the queue state that caused it.
    private refuse(priority: TransformPriority, reason: string, predictedWaitMs?: number): never {
        console.warn(
            `[transform] admission refused reason=${reason} priority=${priority} ` +
                `queueDepth=${this.foreground.length + this.background.length}` +
                (predictedWaitMs === undefined ? '' : ` predictedWaitMs=${predictedWaitMs}`),
        );
        throw new ApiError(503, BUSY_MESSAGE);
    }

    // Throws ApiError(503) synchronously when the job cannot be admitted; the returned promise always resolves.
    public run(request: DocumentTransformRequest, opts: RunOptions): Promise<DocumentTransformResponse> {
        this.assertAdmissible(opts.priority);

        return new Promise((resolve) => {
            if (opts.signal?.aborted) {
                resolve(failed('canceled'));
                return;
            }
            // The caller's prep spent the whole deadline: a child spawned now would only be killed.
            if (opts.deadlineMs <= 0) {
                resolve(failed('timeout'));
                return;
            }
            this.enqueue(
                {
                    id: this.nextJobId++,
                    request,
                    priority: opts.priority,
                    deadlineMs: opts.deadlineMs,
                    admissionCostMs: opts.admissionCostMs,
                    captureMs: opts.captureMs,
                    prepMs: opts.prepMs,
                    prepareMedia: opts.prepareMedia,
                    enqueuedAt: Date.now(),
                    resolve,
                },
                opts.signal,
            );
        });
    }

    // Runs `work` holding the slot a child would, admitted, queued and canceled as a child's job is. Its signal aborts
    // on the caller's abort or the shutdown. Work that never got the slot rejects with the busy 503. Work that calls
    // the runner itself waits on its own slot forever.
    public hold<T>(
        work: (signal: AbortSignal) => Promise<T>,
        opts: Pick<RunOptions, 'priority' | 'admissionCostMs' | 'signal'>,
    ): Promise<T> {
        this.assertAdmissible(opts.priority);

        return new Promise((resolve, reject) => {
            opts.signal?.throwIfAborted();
            this.enqueue(
                {
                    id: this.nextJobId++,
                    priority: opts.priority,
                    admissionCostMs: opts.admissionCostMs,
                    enqueuedAt: Date.now(),
                    resolve: () => reject(new ApiError(503, BUSY_MESSAGE)),
                    work: (signal) => Promise.try(work, signal).then(resolve, reject),
                },
                opts.signal,
            );
        });
    }

    // From now on one started child waits for the next job, which then pays for no start.
    public keepSpare(): void {
        this.keepsSpare = true;
        this.startSpare();
    }

    public async close(): Promise<void> {
        this.closing = true;
        const spare = this.spare;
        this.spare = undefined;
        spare?.process.kill('SIGKILL');
        const queued = [...this.foreground, ...this.background];
        this.foreground = [];
        this.background = [];
        for (const job of queued) job.resolve(failed('shutdown'));
        const deadline = Date.now() + CLOSE_GRACE_MS;
        while (this.active.size > 0 && Date.now() < deadline) await Bun.sleep(10);
        for (const active of this.active.values()) active.kill('shutdown');
        const killed = Date.now() + KILL_WAIT_MS;
        while (this.active.size > 0 && Date.now() < killed) await Bun.sleep(10);
        for (const active of [...this.active.values()]) active.settle(failed('shutdown'));
    }

    private enqueue(job: Job, signal?: AbortSignal): void {
        const queue = job.priority === 'foreground' ? this.foreground : this.background;
        queue.push(job);
        signal?.addEventListener('abort', () => this.cancel(job), { once: true });
        this.startNext();
    }

    private cancel(job: Job): void {
        const queue = job.priority === 'foreground' ? this.foreground : this.background;
        const index = queue.indexOf(job);
        if (index >= 0) {
            queue.splice(index, 1);
            job.resolve(failed('canceled'));
            return;
        }
        this.active.get(job.id)?.kill('canceled');
    }

    private startNext(): void {
        while (this.active.size < this.maxActiveChildren && !this.closing) {
            const job = this.foreground.shift() ?? this.background.shift();
            if (!job) return;
            if ('work' in job) this.runHeld(job);
            else this.runJob(job);
        }
    }

    private runHeld(job: HeldJob): void {
        const queueWaitMs = Date.now() - job.enqueuedAt;
        const queueDepth = this.foreground.length + this.background.length;
        const startedAt = Date.now();
        const held = new AbortController();
        const release = () => {
            if (!this.active.delete(job.id)) return;
            console.log(
                `[transform] job=${job.id} kind=held priority=${job.priority} queueDepth=${queueDepth} ` +
                    `queueWaitMs=${queueWaitMs} totalMs=${Date.now() - startedAt}`,
            );
            this.startNext();
        };
        const settle = (response: DocumentTransformResponse) => {
            job.resolve(response);
            release();
        };
        this.active.set(job.id, { kill: () => held.abort(), settle, admissionCostMs: job.admissionCostMs });
        void job.work(held.signal).finally(release);
    }

    private runJob(job: ChildJob): void {
        const queueWaitMs = Date.now() - job.enqueuedAt;
        const queueDepth = this.foreground.length + this.background.length;
        let inputBytes = inputBytesOf(job.request);
        let prepMs = job.prepMs;
        const startedAt = Date.now();
        const prep = new AbortController();
        let child: Child | undefined;
        let acked = false;
        let mediaAsked = false;
        let killedBy: RunnerKill | undefined;
        let transformMs: number | undefined;
        let peakRssBytes: number | undefined;

        const settle = (response: DocumentTransformResponse) => {
            if (!this.active.has(job.id)) return;
            this.active.delete(job.id);
            clearTimeout(timer);
            prep.abort();
            child?.process.kill('SIGKILL');
            job.resolve(response);
            const totalMs = Date.now() - startedAt;
            const outcome = response.ok ? 'success' : response.error.code;
            const outputBytes = response.ok ? resultBytes(response.result) : 0;
            const warnings = response.ok && response.warnings.length > 0 ? response.warnings : null;
            const signal = child?.exited ? child.process.signalCode : null;
            // The child stamps only the transform's own time. The rest is the spawn, the module evaluation and
            // the messaging. totalMs is whole milliseconds and the stamp fractional, so it is clamped at 0.
            const startupMs = transformMs === undefined ? -1 : Math.max(0, Math.round(totalMs - transformMs));
            console.log(
                `[transform] job=${job.id} kind=${job.request.kind} type=${requestType(job.request)} ` +
                    `format=${requestFormat(job.request)} priority=${job.priority} outcome=${outcome} ` +
                    `queueDepth=${queueDepth} queueWaitMs=${queueWaitMs} ` +
                    `captureMs=${job.captureMs?.toFixed(0) ?? -1} prepMs=${prepMs?.toFixed(0) ?? -1} ` +
                    `inputBytes=${inputBytes} startupMs=${startupMs} ` +
                    `transformMs=${transformMs?.toFixed(0) ?? -1} totalMs=${totalMs} outputBytes=${outputBytes} ` +
                    `peakRssBytes=${peakRssBytes ?? -1}` +
                    (signal ? ` signal=${signal}` : '') +
                    (warnings ? ` warnings=${warnings.map(formatWarning).join(',')}` : ''),
            );
            this.startNext();
        };
        const kill = (reason: RunnerKill) => {
            killedBy = reason;
            prep.abort();
            child?.process.kill('SIGKILL');
        };
        // Asked once, after the child read its document: the media prep's bytes are held only while the job holds the
        // slot, and its failure (a 413 past the cap) is the job's.
        const provideMedia = async (names: string[]) => {
            if (!this.active.has(job.id)) return;
            if (mediaAsked || !job.prepareMedia) {
                settle(errorResponse('invalid-response', 'The transform asked for media it was not given'));
                return;
            }
            mediaAsked = true;
            const prepStart = performance.now();
            try {
                const media = await job.prepareMedia(names, prep.signal);
                prepMs = performance.now() - prepStart;
                if (!this.active.has(job.id)) return;
                for (const item of media) inputBytes += item.data.byteLength;
                const reply: ParentMediaReply = { jobId: job.id, media };
                child?.process.send(reply);
            } catch (err) {
                settle({ ok: false, error: toTransformError(err) });
            }
        };
        this.active.set(job.id, { kill, settle, admissionCostMs: job.admissionCostMs });

        const timer = setTimeout(() => kill('timeout'), job.deadlineMs);
        // Spawning and sending can throw at once, such as a failed spawn or a DataCloneError on a detached buffer.
        // Unhandled, that would hold the only slot until the deadline.
        try {
            child = this.takeSpare() ?? this.startChild(job.deadlineMs);
            const { process: started } = child;
            child.onMessage = (message) => {
                if (message?.ack === true) {
                    acked = true;
                    return;
                }
                if (message?.mediaNames) {
                    void provideMedia(message.mediaNames);
                    return;
                }
                if (!message?.response) {
                    settle(errorResponse('invalid-response', 'The transform sent a message that is no reply'));
                    return;
                }
                transformMs = message.transformMs;
                peakRssBytes = message.peakRssBytes;
                settle(message.response);
            };
            child.onEnd = () => settle(failed(childOutcome(started.signalCode, killedBy, acked), acked));
            const envelope: ChildRequestEnvelope = {
                jobId: job.id,
                request: job.request,
                deadlineAt: startedAt + job.deadlineMs,
            };
            started.send(envelope);
        } catch (err) {
            console.error(`[transform] job=${job.id} child start failed:`, err);
            settle(failed('crashed', acked));
        }
        this.startSpare();
    }

    private takeSpare(): Child | undefined {
        const spare = this.spare;
        this.spare = undefined;
        return spare;
    }

    // Only keepSpare and a job start one, so a child that dies as it starts or waits is never started in a loop.
    private startSpare(): void {
        if (!this.keepsSpare || !this.preload || this.spare || this.closing) return;
        try {
            const spare = this.startChild(TRANSFORM_LIMITS[this.preload].deadlineMs);
            spare.onEnd = () => {
                if (this.spare !== spare) return;
                this.spare = undefined;
                console.warn(`[transform] the spare child ended signal=${spare.process.signalCode}`);
            };
            this.spare = spare;
        } catch (err) {
            console.error('[transform] spare child start failed:', err);
        }
    }

    private startChild(deadlineMs: number): Child {
        let disconnected = false;
        const ended = () => {
            if (child.exited && disconnected) child.onEnd();
        };
        const command = [process.execPath, this.entry, ...(this.preload ? [this.preload] : [])];
        const child: Child = {
            process: Bun.spawn(limitedCommand(command, deadlineMs, this.memoryLimitKiB), {
                // What the transform graph reads. The time zone is the parent's, which bun test sets without TZ.
                env: {
                    PATH: process.env['PATH'],
                    TMPDIR: process.env['TMPDIR'],
                    NODE_ENV: process.env['NODE_ENV'],
                    TZ: Intl.DateTimeFormat().resolvedOptions().timeZone,
                    BUN_JSC_jitMemoryReservationSize: JIT_RESERVATION_BYTES,
                },
                stdio: ['ignore', 'inherit', 'inherit'],
                serialization: 'advanced',
                ipc: (message: ChildMessage) => child.onMessage(message),
                onExit: () => {
                    child.exited = true;
                    ended();
                },
                onDisconnect: () => {
                    disconnected = true;
                    ended();
                },
            }),
            exited: false,
            onMessage: () => {},
            onEnd: () => {},
        };
        return child;
    }
}

export const documentTransformRunner = new DocumentTransformRunner();

// Apart from the documents, so an export never holds up a message.
export const mailTransformRunner = new DocumentTransformRunner({
    maxActiveChildren: 2,
    memoryLimitKiB: 2 * 1024 * 1024,
    preload: 'mail-body',
});

// Apart from both, so a file that is slow to render holds up only other text files. Two children, so one such file
// doesn't.
export const textTransformRunner = new DocumentTransformRunner({
    maxActiveChildren: 2,
    memoryLimitKiB: 2 * 1024 * 1024,
});
