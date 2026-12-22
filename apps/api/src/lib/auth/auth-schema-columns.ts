// Gives users3.db the columns better-auth expects, the indexes its hot lookups and its rules need and the tables that
// came after setup's first ones, such as the former members and the team addresses. That database has no versioned
// migrations, so this runs at boot, before better-auth reads it, and in setup. A new column on one of setup's tables
// goes here, in the schema and in setup's DDL together. An index lives here alone, and a later table and its columns
// here and in the schema.

import type { Database } from 'bun:sqlite';

// The columns a hot read looks rows up by, such as a user's memberships on every collab frame and keepalive, or an
// app password's hash on every DAV request.
const LOOKUP_INDEXES = [
    ['member', 'user_id'],
    ['team_member', 'user_id'],
    ['team_member', 'team_id'],
    ['account', 'user_id'],
    ['session', 'user_id'],
    ['apikey', 'key'],
    ['apikey', 'reference_id'],
    ['verification', 'identifier'],
] as const;

export function ensureAuthSchemaColumns(db: Database): void {
    const columnsOf = (table: string) => db.query<{ name: string }, []>(`PRAGMA table_info("${table}")`).all();
    // A table that does not exist yet is skipped, because its CREATE TABLE has every column.
    const missing = (table: string, column: string): boolean => {
        const columns = columnsOf(table);
        return columns.length > 0 && !columns.some((existing) => existing.name === column);
    };
    if (missing('user', 'last_login_at')) {
        db.run(`ALTER TABLE "user" ADD COLUMN "last_login_at" integer`);
    }
    if (missing('user', 'deactivated_at')) {
        db.run(`ALTER TABLE "user" ADD COLUMN "deactivated_at" integer`);
    }
    // better-auth keeps a member count per team, so it is seeded from the rows that exist.
    if (missing('team', 'member_count')) {
        db.run(`ALTER TABLE "team" ADD COLUMN "member_count" integer NOT NULL DEFAULT 0`);
        db.run(`UPDATE "team" SET "member_count" =
            (SELECT count(*) FROM "team_member" WHERE "team_member"."team_id" = "team"."id")`);
    }
    // SQLite cannot add a UNIQUE column, so a unique index stands in. A row with a NULL key makes better-auth fall
    // back to the team and user pair.
    if (missing('team_member', 'membership_key')) {
        db.run(`ALTER TABLE "team_member" ADD COLUMN "membership_key" text`);
        db.run(
            `CREATE UNIQUE INDEX IF NOT EXISTS "team_member_membership_key_unique" ON "team_member" ("membership_key")`,
        );
    }
    if (missing('invitation', 'team_id')) {
        db.run(`ALTER TABLE "invitation" ADD COLUMN "team_id" text`);
        db.run(`ALTER TABLE "invitation" ADD COLUMN "created_at" integer`);
    }
    if (missing('two_factor', 'verified')) {
        db.run(`ALTER TABLE "two_factor" ADD COLUMN "verified" integer`);
        db.run(`ALTER TABLE "two_factor" ADD COLUMN "failed_verification_count" integer`);
        db.run(`ALTER TABLE "two_factor" ADD COLUMN "locked_until" integer`);
    }
    // better-auth reads a secret from before that column as in use, so a setup never finished then would refuse a new
    // one.
    if (columnsOf('two_factor').length > 0) {
        db.run(`UPDATE "two_factor" SET "verified" = 0 WHERE "verified" IS NULL
            AND "user_id" IN (SELECT "id" FROM "user" WHERE "two_factor_enabled" IS NOT 1)`);
    }
    if (missing('mail_address', 'mailbox')) {
        db.run(`ALTER TABLE "mail_address" ADD COLUMN "mailbox" integer NOT NULL DEFAULT 0`);
    }
    if (missing('mail_address', 'alias')) {
        db.run(`ALTER TABLE "mail_address" ADD COLUMN "alias" integer NOT NULL DEFAULT 0`);
    }
    if (columnsOf('user').length > 0) {
        db.run(`CREATE TABLE IF NOT EXISTS "former_member" (
            "id" text PRIMARY KEY NOT NULL,
            "name" text NOT NULL,
            "email" text NOT NULL,
            "deleted_at" integer NOT NULL
        )`);
        db.run(`CREATE TABLE IF NOT EXISTS "sso_provider" (
            "id" text PRIMARY KEY NOT NULL,
            "issuer" text NOT NULL,
            "oidc_config" text,
            "saml_config" text,
            "user_id" text REFERENCES "user"("id") ON DELETE CASCADE,
            "provider_id" text NOT NULL UNIQUE,
            "organization_id" text,
            "domain" text NOT NULL UNIQUE,
            "domain_verified" integer
        )`);
        db.run(`CREATE TABLE IF NOT EXISTS "mail_address" (
            "address" text PRIMARY KEY NOT NULL,
            "team_id" text REFERENCES "team"("id") ON DELETE CASCADE,
            "user_id" text REFERENCES "user"("id") ON DELETE CASCADE,
            "internal_only" integer NOT NULL DEFAULT 0,
            "mailbox" integer NOT NULL DEFAULT 0,
            "alias" integer NOT NULL DEFAULT 0,
            CHECK (("team_id" IS NULL) <> ("user_id" IS NULL)),
            CHECK ("address" = lower("address"))
        )`);
        // A team's unmarked row is its one main address; its aliases are marked.
        db.run(`CREATE UNIQUE INDEX IF NOT EXISTS "mail_address_team_main_unique" ON "mail_address" ("team_id")
            WHERE "alias" = 0`);
    }
    for (const [table, column] of LOOKUP_INDEXES) {
        if (columnsOf(table).length > 0) {
            db.run(`CREATE INDEX IF NOT EXISTS "${table}_${column}_idx" ON "${table}" ("${column}")`);
        }
    }
}
