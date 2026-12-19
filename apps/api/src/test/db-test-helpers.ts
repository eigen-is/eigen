// What tests share to reach a SQLite file past the domain code: a transaction that rolls back on purpose, a file
// as an older build left it, and reads of its stamp, its rows and what a statement wrote. They boot no server
// themselves.

import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseConfig, SchemaType } from '../lib/core/managed-database';

// The one failure a blob write has left: the transaction carrying it rolls back. The throw goes inside the
// callback, so SQLite really does undo the statements — a throw before it would prove nothing. The first `passing`
// transactions still commit, so a later chunk can fail after an earlier one landed. Returns the undo.
export function breakTransaction(domain: { db: unknown }, passing = 0): () => void {
    const db = domain.db as { transaction: (cb: (tx: unknown) => unknown) => unknown };
    const original = db.transaction;
    let calls = 0;
    db.transaction = (cb) =>
        calls++ < passing
            ? original.call(db, cb)
            : original.call(db, (tx: unknown) => {
                  cb(tx);
                  throw new Error('transaction boom');
              });
    return () => {
        db.transaction = original;
    };
}

// A database file as an older build left it: the config's migrations up to `version`, that stamp, and then the rows
// the test seeds. Later migrations then meet a file the existing ones wrote, not a hand-drawn table.
export function writeDatabaseAt<S extends SchemaType>(
    config: DatabaseConfig<S>,
    version: number,
    filePath: string,
    seed?: (db: Database) => void,
): void {
    mkdirSync(dirname(filePath), { recursive: true });
    const db = new Database(filePath, { create: true });
    try {
        db.run('PRAGMA journal_mode = WAL');
        // As ManagedDatabase opens a file, so a migration that leans on a cascade builds the same older file.
        db.run('PRAGMA foreign_keys = ON');
        db.exec(
            'CREATE TABLE __schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL DEFAULT 0)',
        );
        migrateUpTo(db, config, version);
        db.run('INSERT INTO __schema_version (id, version) VALUES (1, ?)', [version]);
        seed?.(db);
    } finally {
        db.close();
    }
}

// The stamp of a database file, read with no migration.
export function schemaVersionAt(filePath: string): number {
    return readRows<{ version: number }>(filePath, 'SELECT version FROM __schema_version WHERE id = 1')[0].version;
}

// Rows of a database file, read with no migration. A server that closes the file takes it whole for a moment to
// remove its journal, so the read waits for that as the server's own reads do.
export function readRows<Row>(filePath: string, query: string): Row[] {
    const db = new Database(filePath, { readwrite: true, create: false });
    try {
        db.run('PRAGMA busy_timeout = 5000');
        return db.query<Row, []>(query).all();
    } finally {
        db.close();
    }
}

// The config an older build had: the migrations up to `version` and nothing after.
export function configAt<S extends SchemaType>(config: DatabaseConfig<S>, version: number): DatabaseConfig<S> {
    return {
        ...config,
        currentVersion: version,
        migrations: config.migrations.filter((migration) => migration.version <= version),
    };
}

// Runs a config's migrations up to `version` on an open database, as an older build left it, so a test can seed
// rows in that shape and then run the next migration itself.
export function migrateUpTo<S extends SchemaType>(db: Database, config: DatabaseConfig<S>, version: number): void {
    for (const migration of configAt(config, version).migrations) migration.up(db);
}

// One statement straight on a database file, such as a stamp put back.
export function runOn(filePath: string, statement: string): void {
    const db = new Database(filePath, { readwrite: true, create: false });
    try {
        db.run(statement);
    } finally {
        db.close();
    }
}

// Rows a statement wrote, its triggers' writes included, such as a search index a migration's trigger keeps.
export function rowsWrittenBy(db: Database, statement: string): number {
    const total = () => db.query<{ n: number }, []>('SELECT total_changes() AS n;').get()?.n ?? 0;
    const before = total();
    db.exec(statement);
    return total() - before;
}
