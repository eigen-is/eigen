// A small IMAP client, so the soak reaches Dovecot as a mail client does: LOGIN, SELECT, APPEND, UID MOVE and LOGOUT
// over TLS. APPEND sends its message as a LITERAL+, so a batch of them goes out at once without waiting for the
// server's go-ahead, and each command settles on its own tagged answer. Mail appends the heavy run's messages through
// it and races its moves against flag changes in Eigen.

const CRLF = '\r\n';
const IDLE_S = 300;
// The greeting comes before any command, so it waits under the untagged tag.
const GREETING = '*';

type Answer = { text: string; untagged: string[] };
type Waiter = { tag: string; untagged: string[]; done: (answer: Answer) => void; fail: (error: Error) => void };

// A tagged NO or BAD: the server answered and refused, so unlike a dropped connection the session still holds. `code`
// is the response code the text opens with, such as EXPUNGEISSUED.
export class ImapRefusal extends Error {
    public readonly status: string;
    public readonly code?: string;

    public constructor(tag: string, status: string, text: string) {
        super(`IMAP ${tag}: ${status} ${text}`);
        this.status = status;
        this.code = text.match(/^\[([A-Z-]+)/)?.[1];
    }
}

export const quoted = (text: string): string => `"${text.replace(/["\\]/g, (c) => `\\${c}`)}"`;

export function appendCommand(tag: string, mailbox: string, message: string): string {
    return `${tag} APPEND ${quoted(mailbox)} {${Buffer.byteLength(message)}+}${CRLF}${message}${CRLF}`;
}

// The UID Dovecot gave an appended message, from UIDPLUS's [APPENDUID <validity> <uid>].
export function appendedUid(answer: Answer): number | undefined {
    const match = answer.text.match(/\[APPENDUID \d+ (\d+)\]/);
    return match ? Number(match[1]) : undefined;
}

// The source UIDs a UID MOVE took, from the [COPYUID <validity> <source set> <target set>] it sends first.
export function movedUids(answer: Answer): number[] {
    const match = [...answer.untagged, answer.text].join('\n').match(/\[COPYUID \d+ ([\d:,]+) [\d:,]+\]/);
    if (!match) return [];
    return match[1].split(',').flatMap((range) => {
        const [lo, hi = lo] = range.split(':').map(Number);
        return Array.from({ length: Math.abs(hi - lo) + 1 }, (_, k) => Math.min(lo, hi) + k);
    });
}

// Matches the server's lines to the commands waiting on them: a tagged line settles its command, and any other line
// goes to the oldest command still waiting. None of the answers the soak asks for carries a literal.
export function lineReader() {
    const waiting: Waiter[] = [];
    let partial = '';
    function line(text: string): void {
        const match = text.match(/^(\S+) (OK|NO|BAD|BYE)\b ?(.*)$/);
        const at = match ? waiting.findIndex((w) => w.tag === match[1]) : -1;
        if (!match || at < 0) {
            waiting[0]?.untagged.push(text);
            return;
        }
        const [waiter] = waiting.splice(at, 1);
        if (match[2] === 'OK') waiter.done({ text: match[3], untagged: waiter.untagged });
        else waiter.fail(new ImapRefusal(waiter.tag, match[2], match[3]));
    }
    return {
        expect: (tag: string) =>
            new Promise<Answer>((done, fail) => {
                waiting.push({ tag, untagged: [], done, fail });
            }),
        push(chunk: string): void {
            const lines = (partial + chunk).split(CRLF);
            partial = lines.pop() ?? '';
            for (const text of lines) line(text);
        },
        failAll(error: Error): void {
            for (const waiter of waiting.splice(0)) waiter.fail(error);
        },
    };
}

export type Imap = Awaited<ReturnType<typeof imapLogin>>;

// Dovecot's certificate is the install's own, so the client does not check it.
export async function imapLogin(port: number, user: string, password: string) {
    const reader = lineReader();
    const queue: Uint8Array[] = [];
    let open = true;
    const greeted = reader.expect(GREETING);
    // A connect that fails may reject the greeting before anything awaits it; the connect's own error is thrown.
    greeted.catch(() => undefined);
    const socket = await Bun.connect({
        hostname: '127.0.0.1',
        port,
        tls: { rejectUnauthorized: false },
        socket: {
            data: (_, chunk) => reader.push(chunk.toString('latin1')),
            drain: () => flush(),
            timeout: (s) => {
                s.end();
            },
            close: () => {
                open = false;
                reader.failAll(new Error('IMAP connection closed'));
            },
            error: (_, error) => reader.failAll(error),
        },
    });
    socket.timeout(IDLE_S);
    // A write may take only part of the bytes; the rest goes when the socket drains.
    function flush(): void {
        while (queue.length > 0) {
            const written = socket.write(queue[0]);
            if (written < queue[0].length) {
                queue[0] = queue[0].subarray(written);
                return;
            }
            queue.shift();
        }
    }
    let n = 0;
    function command(frame: (tag: string) => string): Promise<Answer> {
        const tag = `a${++n}`;
        const answer = reader.expect(tag);
        queue.push(new TextEncoder().encode(frame(tag)));
        flush();
        return answer;
    }
    try {
        await greeted;
        await command((tag) => `${tag} LOGIN ${quoted(user)} ${quoted(password)}${CRLF}`);
    } catch (error) {
        socket.end();
        throw error;
    }
    return {
        select: (mailbox: string) => command((tag) => `${tag} SELECT ${quoted(mailbox)}${CRLF}`),
        append: async (mailbox: string, message: string) =>
            appendedUid(await command((tag) => appendCommand(tag, mailbox, message))),
        uidMove: async (uids: readonly number[], to: string) =>
            movedUids(await command((tag) => `${tag} UID MOVE ${uids.join(',')} ${quoted(to)}${CRLF}`)),
        // A session the server still holds signs out, so Dovecot ends it now; a LOGOUT that fails is past caring.
        close: async () => {
            if (open) await command((tag) => `${tag} LOGOUT${CRLF}`).catch(() => undefined);
            socket.end();
        },
    };
}
