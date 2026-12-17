// The mail index of a user's Home: one SQLite database with a row for each message, and full-text search over it.
// The message itself stays in the maildir. The index keeps what lists and search need, such as the sender, the
// subject, the flags and the text. The Maildir store uses it for everything it reads and writes there.

import { Database } from 'bun:sqlite';
import * as fs from 'node:fs';
import { MAIL_PREVIEW_MAX_LENGTH } from '@workspace/lib/constants/mail';
import { MAILBOX_JUNK, MAILBOX_TRASH } from '@workspace/lib/constants/mailboxes';
import type { EmailFlags, EmailSummary } from '@workspace/lib/types/mail';
import { wireAddress } from '@workspace/lib/validation';
import type { SQL } from 'drizzle-orm';
import { and, count, desc, eq, getTableColumns, gte, inArray, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { PATHS } from '../config/paths';
import { sanitizeFtsQuery } from '../core';
import type { ManagedDatabase } from '../core/managed-database';
import type { Home } from '../home';
import { MAIL_DB_CONFIG } from './db-config';
import type { MailSearchOptions } from './mail-store';
import * as schema from './schema';

const TOTAL_SIZE = 'SELECT COALESCE(SUM(size), 0) AS total FROM emails';

// What MailDB.size() answers, for a mail.db nobody has opened. Read-write on purpose: a WAL database nobody holds open
// has no -shm beside it, and a read-only open of one fails outright.
export function readMailIndexSize(dbPath: string): number {
    if (!fs.existsSync(dbPath)) return 0;
    const db = new Database(dbPath, { readwrite: true, create: false });
    try {
        db.run('PRAGMA busy_timeout = 5000;');
        const row = db.query<{ total: number }, []>(TOTAL_SIZE).get();
        return row?.total ?? 0;
    } finally {
        db.close();
    }
}

// Left out of a default search. A search can still name them.
const SEARCH_EXCLUDED_MAILBOXES = [MAILBOX_TRASH, MAILBOX_JUNK];

// A row's received time until a sync reads it from the file. Every stored time is at least a second later, so a file
// stamped in 1970's first second can't pass for a row still waiting.
export const RECEIVED_AT_MISSING = new Date(0);
const EARLIEST_RECEIVED_AT = new Date(1000);

function storedReceivedAt(receivedAt: Date): Date {
    return receivedAt < EARLIEST_RECEIVED_AT ? EARLIEST_RECEIVED_AT : receivedAt;
}

type EmailRecord = typeof schema.emails.$inferSelect;

// A message's list row and the name of its file, which carries its flags. The name never leaves the server.
export type EmailFileRow = EmailSummary & Pick<EmailRecord, 'filename'>;

// A message as a list, a search and a mail event carry it. The row keeps the whole body for full-text search, and only
// its preview leaves the database.
const {
    textShort,
    filename: _filename,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...summaryColumns
} = getTableColumns(schema.emails);
const SUMMARY = { ...summaryColumns, textShort: sql<string>`substr(${textShort}, 1, ${MAIL_PREVIEW_MAX_LENGTH})` };
const FILE_ROW = { ...SUMMARY, filename: schema.emails.filename };

export class MailDB {
    // Unset until init, which a home that fails to open never finishes.
    private managedDb?: ManagedDatabase<typeof schema>;

    public constructor(private readonly home: Home) {}

    private get db(): BunSQLiteDatabase<typeof schema> {
        if (!this.managedDb) throw new Error('mail.db is not open');
        return this.managedDb.db;
    }

    public async init(): Promise<void> {
        this.managedDb = await this.home.getLocalDatabase(MAIL_DB_CONFIG, PATHS.MAIL.DB);
    }

    public async destruct(): Promise<void> {
        await this.managedDb?.close();
    }

    // By name, because callers hand in a full parsed message, whose extra fields have no column here.
    private toRecord(email: EmailFileRow): EmailRecord {
        const now = new Date();
        return {
            id: email.id,
            filename: email.filename,
            subject: email.subject,
            fromShort: email.fromShort,
            fromAddress: email.fromAddress,
            toShort: email.toShort,
            toAddress: email.toAddress,
            recipientsAll: email.recipientsAll,
            textShort: email.textShort,
            date: email.date,
            receivedAt: storedReceivedAt(email.receivedAt),
            size: email.size,
            isRead: email.isRead,
            isFlagged: email.isFlagged,
            isDraft: email.isDraft,
            isReplied: email.isReplied,
            hasAttachments: email.hasAttachments,
            mailbox: email.mailbox,
            createdAt: now,
            updatedAt: now,
        };
    }

    // Upsert, because a file whose id already has a row, such as a re-saved draft, would otherwise roll the whole chunk
    // back on every sync. The caller credits what it replaces.
    public insertEmails(emails: readonly EmailFileRow[]): void {
        if (emails.length === 0) return;
        this.db.transaction((tx) => {
            for (const email of emails) {
                const record = this.toRecord(email);
                const { id: _id, ...rest } = record;
                tx.insert(schema.emails)
                    .values(record)
                    .onConflictDoUpdate({ target: schema.emails.id, set: rest })
                    .run();
            }
        });
    }

    public size(): number {
        return this.db.all<{ total: number }>(sql.raw(TOTAL_SIZE)).at(0)?.total ?? 0;
    }

    public getEmailsCount(mailbox: string): number {
        return (
            this.db.select({ count: count() }).from(schema.emails).where(eq(schema.emails.mailbox, mailbox)).get()
                ?.count ?? 0
        );
    }

    // A row's existence, not a count, so the question costs one index probe at any mailbox size.
    public hasEmails({ mailbox, unread }: { mailbox: string; unread?: boolean }): boolean {
        return (
            this.db
                .select({ one: sql`1` })
                .from(schema.emails)
                .where(and(eq(schema.emails.mailbox, mailbox), unread ? eq(schema.emails.isRead, false) : undefined))
                .limit(1)
                .get() !== undefined
        );
    }

    public getEmailsCountUnread(mailbox: string): number {
        return (
            this.db
                .select({ count: count() })
                .from(schema.emails)
                .where(and(eq(schema.emails.mailbox, mailbox), eq(schema.emails.isRead, false)))
                .get()?.count ?? 0
        );
    }

    // An id with no row is left out.
    public getSummaries(ids: readonly string[]): EmailSummary[] {
        if (ids.length === 0) return [];
        return this.db
            .select(SUMMARY)
            .from(schema.emails)
            .where(inArray(schema.emails.id, [...ids]))
            .all();
    }

    public getFileRows(ids: readonly string[]): EmailFileRow[] {
        if (ids.length === 0) return [];
        return this.db
            .select(FILE_ROW)
            .from(schema.emails)
            .where(inArray(schema.emails.id, [...ids]))
            .all();
    }

    public deleteEmails(ids: readonly string[]): void {
        if (ids.length === 0) return;
        this.db
            .delete(schema.emails)
            .where(inArray(schema.emails.id, [...ids]))
            .run();
    }

    // One transaction for a batch, because a commit per row dominates a bulk move or flag change.
    public updateFiles(rows: readonly (Pick<EmailFileRow, 'id' | 'mailbox' | 'filename'> & EmailFlags)[]): void {
        if (rows.length === 0) return;
        this.db.transaction((tx) => {
            for (const { id, mailbox, filename, isRead, isFlagged, isDraft, isReplied } of rows) {
                tx.update(schema.emails)
                    .set({ mailbox, filename, isRead, isFlagged, isDraft, isReplied })
                    .where(eq(schema.emails.id, id))
                    .run();
            }
        });
    }

    // A `SELECT *` would carry every row's `textShort`, the whole body kept for FTS, just to compare filenames.
    public listReconcileRows(mailbox: string): Pick<EmailRecord, 'id' | 'filename' | 'size' | 'receivedAt'>[] {
        return this.db
            .select({
                id: schema.emails.id,
                filename: schema.emails.filename,
                size: schema.emails.size,
                receivedAt: schema.emails.receivedAt,
            })
            .from(schema.emails)
            .where(eq(schema.emails.mailbox, mailbox))
            .all();
    }

    public indexedMailboxes(): string[] {
        return this.db
            .selectDistinct({ mailbox: schema.emails.mailbox })
            .from(schema.emails)
            .all()
            .map((row) => row.mailbox);
    }

    public hasRowsWithoutReceivedAt(mailbox: string): boolean {
        return (
            this.db
                .select({ id: schema.emails.id })
                .from(schema.emails)
                .where(and(eq(schema.emails.mailbox, mailbox), eq(schema.emails.receivedAt, RECEIVED_AT_MISSING)))
                .limit(1)
                .get() !== undefined
        );
    }

    public setReceivedAt(rows: readonly { id: string; receivedAt: Date }[]): void {
        if (rows.length === 0) return;
        this.db.transaction((tx) => {
            for (const { id, receivedAt } of rows) {
                tx.update(schema.emails)
                    .set({ receivedAt: storedReceivedAt(receivedAt) })
                    .where(eq(schema.emails.id, id))
                    .run();
            }
        });
    }

    // Keyset pagination, newest first. `id` breaks a tie, because `receivedAt` has duplicates in practice.
    public listMessages(
        mailbox: string,
        opts: { limit: number; before?: { receivedAt: Date; id: string } },
    ): EmailSummary[] {
        const conditions: (SQL | undefined)[] = [eq(schema.emails.mailbox, mailbox)];
        if (opts.before) {
            conditions.push(
                or(
                    lt(schema.emails.receivedAt, opts.before.receivedAt),
                    and(eq(schema.emails.receivedAt, opts.before.receivedAt), lt(schema.emails.id, opts.before.id)),
                ),
            );
        }
        return this.db
            .select(SUMMARY)
            .from(schema.emails)
            .where(and(...conditions))
            .orderBy(desc(schema.emails.receivedAt), desc(schema.emails.id))
            .limit(opts.limit)
            .all();
    }

    public searchMail(opts: MailSearchOptions): EmailSummary[] {
        const match = sanitizeFtsQuery(opts.q);

        // A structured filter narrows to candidate ids first and FTS ranks within them, for exact recall at any
        // selectivity.
        let candidateIds: string[] | undefined;
        if (opts.from || opts.to) {
            const conditions = [];
            if (opts.from) {
                const needle = `%${opts.from.toLowerCase()}%`;
                conditions.push(
                    sql`(lower(${schema.emails.fromShort}) LIKE ${needle} OR lower(${schema.emails.fromAddress}) LIKE ${needle})`,
                );
            }
            if (opts.to) {
                const needle = `%${opts.to.toLowerCase()}%`;
                conditions.push(sql`lower(${schema.emails.recipientsAll}) LIKE ${needle}`);
            }
            const rows = this.db
                .select({ id: schema.emails.id })
                .from(schema.emails)
                .where(and(...conditions))
                .all();
            candidateIds = rows.map((r) => r.id);
            if (candidateIds.length === 0) return [];
        }

        const inMailboxes =
            opts.mailboxes && opts.mailboxes.length > 0
                ? inArray(schema.emails.mailbox, opts.mailboxes)
                : notInArray(schema.emails.mailbox, SEARCH_EXCLUDED_MAILBOXES);
        const inCandidates = candidateIds && inArray(schema.emails.id, candidateIds);

        // from: or to: with no text term has no FTS query to score against, so recency ranks.
        if (!match) {
            if (!inCandidates) return [];
            return this.db
                .select(SUMMARY)
                .from(schema.emails)
                .where(and(inCandidates, inMailboxes))
                .orderBy(desc(schema.emails.receivedAt), desc(schema.emails.id))
                .limit(opts.limit)
                .all();
        }

        // Ids only: a raw `sql` result gets no Drizzle column-mode conversion, so the rows come in the next query.
        const ranked = this.db.all<{ id: string }>(sql`
            SELECT emails.id AS id
            FROM emails_fts
            JOIN emails ON emails.rowid = emails_fts.rowid
            WHERE emails_fts MATCH ${match} AND ${and(inMailboxes, inCandidates)}
            ORDER BY bm25(emails_fts), emails.receivedAt DESC, emails.id DESC
            LIMIT ${opts.limit}
        `);
        if (ranked.length === 0) return [];

        const byId = new Map(this.getSummaries(ranked.map((r) => r.id)).map((r) => [r.id, r]));
        return ranked.map((r) => byId.get(r.id)).filter((r): r is EmailSummary => r !== undefined);
    }

    // Whether mail from this sender to one of the addresses, in To or Cc, arrived since then outside Junk. The index
    // finds the sender's words in order, which an address that only starts the same matches too, so the rows decide.
    public hasMailFromSince(fromAddress: string, since: Date, ownAddresses: ReadonlySet<string>): boolean {
        const words = fromAddress.split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => word.length > 0);
        if (words.length === 0) throw new Error(`No word of ${fromAddress} is in the index`);
        const rows = this.db.all<{ fromAddress: string; recipientsAll: string }>(sql`
            SELECT emails.fromAddress AS fromAddress, emails.recipientsAll AS recipientsAll
            FROM emails_fts
            JOIN emails ON emails.rowid = emails_fts.rowid
            WHERE emails_fts MATCH ${`fromAddress: "${words.join(' ')}"`}
                AND ${and(gte(schema.emails.receivedAt, since), ne(schema.emails.mailbox, MAILBOX_JUNK))}
        `);
        const sender = wireAddress(fromAddress);
        // A recipient's line is its name and then its address.
        return rows.some(
            (row) =>
                wireAddress(row.fromAddress) === sender &&
                row.recipientsAll
                    .split('\n')
                    .some((line) => ownAddresses.has(wireAddress(line.split(' ').at(-1) ?? ''))),
        );
    }
}
