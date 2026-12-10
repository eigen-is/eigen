// The notifications of a user's Home, kept in their own SQLite database. Other code adds one, such as an access
// request or a calendar invitation, and the user lists, reads and removes them in the app. A repeat with the same
// tag always replaces the older notification, instead of piling up. One that asks to coalesce and comes within a
// short time of it raises no new live alert, only a refresh of the bell.

import type { Notification, NotificationPersistInput } from '@workspace/lib/types/notification';
import { and, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { PATHS } from '../config/paths';
import type { ManagedDatabase } from '../core';
import type { Home } from '../home';
import { NOTIFICATION_CENTER_DB_CONFIG } from './db-config';
import * as schema from './schema';
import { buildNotificationChangedEvent, buildNotificationCreatedEvent } from './sse-events';

const COALESCE_WINDOW_MS = 30_000;

export class NotificationCenter {
    private managedDb!: ManagedDatabase<typeof schema>;
    private db!: BunSQLiteDatabase<typeof schema>;

    public constructor(private readonly home: Home) {}

    public async init(): Promise<void> {
        this.managedDb = await this.home.getLocalDatabase(NOTIFICATION_CENTER_DB_CONFIG, PATHS.NOTIFICATIONS.DB);
        this.db = this.managedDb.db;
    }

    public async destruct(): Promise<void> {
        if (this.managedDb) {
            await this.managedDb.close();
        }
    }

    public persist(input: NotificationPersistInput): Notification {
        const now = new Date();
        // The earlier row is read before the upsert, because the upsert sets its createdAt to now.
        const prior =
            input.coalesce && input.tag
                ? this.db.select().from(schema.notifications).where(eq(schema.notifications.tag, input.tag)).get()
                : undefined;
        const row = {
            id: crypto.randomUUID(),
            type: input.type,
            actor: input.actor ?? null,
            title: input.title,
            body: input.body ?? null,
            tag: input.tag ?? null,
            read: false,
            createdAt: now,
            details: input.details ?? null,
        };

        this.db
            .insert(schema.notifications)
            .values(row)
            .onConflictDoUpdate({
                target: schema.notifications.tag,
                set: {
                    type: row.type,
                    actor: row.actor,
                    title: row.title,
                    body: row.body,
                    read: false,
                    createdAt: now,
                    details: row.details,
                },
            })
            .run();

        const coalesced = prior && now.getTime() - prior.createdAt.getTime() < COALESCE_WINDOW_MS;
        this.home.broadcast(coalesced ? buildNotificationChangedEvent() : buildNotificationCreatedEvent(input));
        return row;
    }

    // The first page also holds every unread row, however old, so chat's unread dots can read this one list.
    public list(limit = 50, before?: Date): Notification[] {
        const { notifications } = schema;
        const newestFirst = desc(notifications.createdAt);
        const query = this.db.select().from(notifications).orderBy(newestFirst).$dynamic();
        if (before) return query.where(lt(notifications.createdAt, before)).limit(limit).all();

        const newest = this.db.select({ id: notifications.id }).from(notifications).orderBy(newestFirst).limit(limit);
        return query.where(or(eq(notifications.read, false), inArray(notifications.id, newest))).all();
    }

    public unreadCount(): number {
        const result = this.db
            .select({ count: sql<number>`count(*)` })
            .from(schema.notifications)
            .where(eq(schema.notifications.read, false))
            .get();
        return result?.count ?? 0;
    }

    public markRead(id: string): void {
        this.db.update(schema.notifications).set({ read: true }).where(eq(schema.notifications.id, id)).run();
        this.home.broadcast(buildNotificationChangedEvent());
    }

    public markReadByTag(tag: string): void {
        const marked = this.db
            .update(schema.notifications)
            .set({ read: true })
            .where(and(eq(schema.notifications.tag, tag), eq(schema.notifications.read, false)))
            .returning({ id: schema.notifications.id })
            .all();
        if (marked.length > 0) this.home.broadcast(buildNotificationChangedEvent());
    }

    public markAllRead(): void {
        this.db.update(schema.notifications).set({ read: true }).where(eq(schema.notifications.read, false)).run();
        this.home.broadcast(buildNotificationChangedEvent());
    }

    public dismiss(id: string): void {
        this.db.delete(schema.notifications).where(eq(schema.notifications.id, id)).run();
        this.home.broadcast(buildNotificationChangedEvent());
    }
}
