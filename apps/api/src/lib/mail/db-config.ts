// The migrations of a home's mail.db, the index over its Maildir: the message rows, their full-text index and the
// triggers that keep the two in step. The mail index runs the ones a file lacks when it opens it. The files stay the
// truth, so a column a migration adds is filled from them by the next sync.

import type { DatabaseConfig } from '../core/managed-database';
import * as schema from './schema';

// Spelled once: v6 and v7 drop it and put it back. Only an update of an indexed column re-tokenises the row, so
// a flag change or a received-time backfill costs no full-text work.
const EMAILS_AU_TRIGGER = `CREATE TRIGGER IF NOT EXISTS emails_au
                AFTER UPDATE OF subject, fromShort, fromAddress, toShort, toAddress, recipientsAll, textShort ON emails BEGIN
                    INSERT INTO emails_fts(emails_fts, rowid, subject, fromShort, fromAddress, toShort, toAddress, recipientsAll, textShort)
                    VALUES ('delete', old.rowid, old.subject, old.fromShort, old.fromAddress, old.toShort, old.toAddress, old.recipientsAll, old.textShort);
                    INSERT INTO emails_fts(rowid, subject, fromShort, fromAddress, toShort, toAddress, recipientsAll, textShort)
                    VALUES (new.rowid, new.subject, new.fromShort, new.fromAddress, new.toShort, new.toAddress, new.recipientsAll, new.textShort);
                END;`;

export const MAIL_DB_CONFIG: DatabaseConfig<typeof schema> = {
    name: 'mail',
    currentVersion: 8,
    schema,
    // NORMAL: an index of the Maildir files, which the next sync fills again.
    synchronous: 'NORMAL',
    migrations: [
        {
            version: 1,
            up: (db) =>
                db.exec(`
                CREATE TABLE IF NOT EXISTS emails (
                    id TEXT PRIMARY KEY,
                    filename TEXT NOT NULL,
                    subject TEXT NOT NULL,
                    fromShort TEXT NOT NULL,
                    textShort TEXT NOT NULL,
                    size INTEGER NOT NULL DEFAULT 0,
                    date INTEGER NOT NULL,
                    isRead INTEGER NOT NULL DEFAULT 0,
                    isFlagged INTEGER NOT NULL DEFAULT 0,
                    isDraft INTEGER NOT NULL DEFAULT 0,
                    isReplied INTEGER NOT NULL DEFAULT 0,
                    hasAttachments INTEGER NOT NULL DEFAULT 0,
                    mailbox TEXT NOT NULL,
                    createdAt INTEGER DEFAULT (unixepoch()),
                    updatedAt INTEGER DEFAULT (unixepoch())
                );
                CREATE INDEX IF NOT EXISTS idx_emails_mailbox ON emails(mailbox);
                CREATE INDEX IF NOT EXISTS idx_emails_mailbox_isRead ON emails(mailbox, isRead);
                CREATE INDEX IF NOT EXISTS idx_emails_date ON emails(date);

                CREATE TABLE IF NOT EXISTS email_labels (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    color TEXT NOT NULL,
                    createdAt INTEGER DEFAULT (unixepoch()),
                    updatedAt INTEGER DEFAULT (unixepoch())
                );

                CREATE TABLE IF NOT EXISTS emails_to_labels (
                    emailId TEXT NOT NULL,
                    labelId TEXT NOT NULL,
                    PRIMARY KEY (emailId, labelId),
                    FOREIGN KEY (emailId) REFERENCES emails(id) ON DELETE CASCADE,
                    FOREIGN KEY (labelId) REFERENCES email_labels(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_emails_to_labels_labelId ON emails_to_labels(labelId);
            `),
        },
        {
            version: 2,
            up: (db) =>
                db.exec(`
                ALTER TABLE emails ADD COLUMN fromAddress TEXT NOT NULL DEFAULT '';
                ALTER TABLE emails ADD COLUMN toShort TEXT NOT NULL DEFAULT '';
                ALTER TABLE emails ADD COLUMN toAddress TEXT NOT NULL DEFAULT '';
                ALTER TABLE emails ADD COLUMN recipientsAll TEXT NOT NULL DEFAULT '';
            `),
        },
        {
            version: 3,
            up: (db) =>
                db.exec(`
                CREATE VIRTUAL TABLE IF NOT EXISTS emails_fts USING fts5(
                    subject, fromShort, fromAddress, toShort, toAddress, recipientsAll, textShort,
                    content='emails',
                    content_rowid='rowid',
                    tokenize='porter unicode61'
                );

                CREATE TRIGGER IF NOT EXISTS emails_ai AFTER INSERT ON emails BEGIN
                    INSERT INTO emails_fts(rowid, subject, fromShort, fromAddress, toShort, toAddress, recipientsAll, textShort)
                    VALUES (new.rowid, new.subject, new.fromShort, new.fromAddress, new.toShort, new.toAddress, new.recipientsAll, new.textShort);
                END;

                CREATE TRIGGER IF NOT EXISTS emails_ad AFTER DELETE ON emails BEGIN
                    INSERT INTO emails_fts(emails_fts, rowid, subject, fromShort, fromAddress, toShort, toAddress, recipientsAll, textShort)
                    VALUES ('delete', old.rowid, old.subject, old.fromShort, old.fromAddress, old.toShort, old.toAddress, old.recipientsAll, old.textShort);
                END;

                ${EMAILS_AU_TRIGGER}

                -- Fills the index from the rows an older file already holds.
                INSERT INTO emails_fts(rowid, subject, fromShort, fromAddress, toShort, toAddress, recipientsAll, textShort)
                SELECT rowid, subject, fromShort, fromAddress, toShort, toAddress, recipientsAll, textShort FROM emails;
            `),
        },
        {
            version: 4,
            up: (db) =>
                db.exec(`
                CREATE INDEX IF NOT EXISTS idx_emails_mailbox_date ON emails(mailbox, date DESC, id DESC);
            `),
        },
        {
            // Mailbox membership is the only organization mail has, so the label tables never gained a
            // reader. Child table first: the implicit DELETE behind DROP TABLE trips the foreign key.
            version: 5,
            up: (db) =>
                db.exec(`
                DROP TABLE IF EXISTS emails_to_labels;
                DROP TABLE IF EXISTS email_labels;
            `),
        },
        {
            // An index written before v6 names the inbox ''. The mailbox is not indexed text, so the
            // update trigger is lifted for it rather than re-tokenising every inbox row.
            version: 6,
            up: (db) =>
                db.exec(`
                DROP TRIGGER emails_au;
                UPDATE emails SET mailbox = 'INBOX' WHERE mailbox = '';
                ${EMAILS_AU_TRIGGER}
            `),
        },
        {
            // A row from before v7 has receivedAt 0, and the next sync of its mailbox reads it from the file.
            version: 7,
            up: (db) =>
                db.exec(`
                ALTER TABLE emails ADD COLUMN receivedAt INTEGER NOT NULL DEFAULT 0;
                CREATE INDEX IF NOT EXISTS idx_emails_mailbox_receivedAt ON emails(mailbox, receivedAt DESC, id DESC);
                DROP INDEX IF EXISTS idx_emails_mailbox_date;
                DROP INDEX IF EXISTS idx_emails_date;
                DROP TRIGGER emails_au;
                ${EMAILS_AU_TRIGGER}
            `),
        },
        {
            // The bare mailbox index goes: every read by mailbox finds it as the prefix of a wider one.
            version: 8,
            up: (db) =>
                db.exec(`
                CREATE INDEX IF NOT EXISTS idx_emails_size ON emails(size);
                CREATE INDEX IF NOT EXISTS idx_emails_reconcile ON emails(mailbox, id, filename, size, receivedAt);
                DROP INDEX IF EXISTS idx_emails_mailbox;
            `),
        },
    ],
};
