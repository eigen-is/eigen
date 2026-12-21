// Calls is the part of a user's or a team's Home that keeps its Meetings, the links somebody can send for a call that
// belongs to no document or chat. The calls routes make and change them here, and a call that is asked for reads its
// Meeting through the home relay. The live calls themselves are not in it.

import * as path from 'node:path';
import type { Meeting, MeetingAccess } from '@workspace/lib/types/call';
import type { Reference } from '@workspace/lib/types/owner';
import { desc, eq } from 'drizzle-orm';
import { PATHS } from '../config/paths';
import type { ManagedDatabase } from '../core';
import { ApiError } from '../core';
import type { Home } from '../home';
import { CALLS_DB_CONFIG } from './db-config';
import * as schema from './schema';

const MEETINGS_SHOWN = 50;

export class Calls {
    private readonly home: Home;

    public constructor(home: Home) {
        this.home = home;
    }

    public async listMeetings(): Promise<Meeting[]> {
        const managed = await this.openIfMade();
        if (!managed) return [];
        const rows = managed.db.select().from(schema.meetings);
        return rows.orderBy(desc(schema.meetings.createdAt)).limit(MEETINGS_SHOWN).all().map(this.toMeeting);
    }

    public async getMeeting(id: string): Promise<Meeting | null> {
        const managed = await this.openIfMade();
        const row = managed?.db.select().from(schema.meetings).where(eq(schema.meetings.id, id)).get();
        return row ? this.toMeeting(row) : null;
    }

    public async createMeeting(title: string, access: MeetingAccess, createdBy: Reference): Promise<Meeting> {
        const { db } = await this.open();
        const values = { id: crypto.randomUUID(), title, access, createdBy };
        return this.toMeeting(db.insert(schema.meetings).values(values).returning().get());
    }

    public async updateMeeting(id: string, change: { title?: string; access?: MeetingAccess }): Promise<Meeting> {
        const { db } = await this.open();
        const row = db.update(schema.meetings).set(change).where(eq(schema.meetings.id, id)).returning().get();
        if (!row) throw new ApiError(404, 'Meeting not found');
        return this.toMeeting(row);
    }

    public async deleteMeeting(id: string): Promise<void> {
        const { db } = await this.open();
        db.delete(schema.meetings).where(eq(schema.meetings.id, id)).run();
    }

    private open(): Promise<ManagedDatabase<typeof schema>> {
        return this.home.getLocalDatabase(CALLS_DB_CONFIG, PATHS.CALLS.DB);
    }

    // A home that never made a Meeting has no file, and a read makes none.
    private async openIfMade(): Promise<ManagedDatabase<typeof schema> | null> {
        const made = await Bun.file(path.join(this.home.homeDir, PATHS.CALLS.DB)).exists();
        return made ? this.open() : null;
    }

    private readonly toMeeting = (row: typeof schema.meetings.$inferSelect): Meeting => ({
        ...row,
        ownerId: this.home.user.id,
    });
}
