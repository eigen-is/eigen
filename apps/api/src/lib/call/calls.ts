// Calls is the part of a user's or a team's Home that keeps its Meetings, each a link somebody can send for a call. The
// calls routes and the saves of a calendar event make and change them here, and a call that is asked for reads its
// Meeting through the home relay. The live calls themselves are not in it.

import * as path from 'node:path';
import type { Meeting, MeetingAccess } from '@workspace/lib/types/call';
import type { Reference } from '@workspace/lib/types/owner';
import { eq } from 'drizzle-orm';
import { PATHS } from '../config/paths';
import type { ManagedDatabase } from '../core';
import type { Home } from '../home';
import { CALLS_DB_CONFIG } from './db-config';
import * as schema from './schema';

export class Calls {
    private readonly home: Home;

    public constructor(home: Home) {
        this.home = home;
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

    // Null once the Meeting is gone.
    public async updateMeeting(
        id: string,
        change: { title?: string; access?: MeetingAccess },
    ): Promise<Meeting | null> {
        const { db } = await this.open();
        const row = db.update(schema.meetings).set(change).where(eq(schema.meetings.id, id)).returning().get();
        return row ? this.toMeeting(row) : null;
    }

    public async deleteMeeting(id: string): Promise<Meeting | null> {
        const { db } = await this.open();
        const row = db.delete(schema.meetings).where(eq(schema.meetings.id, id)).returning().get();
        return row ? this.toMeeting(row) : null;
    }

    // Puts back what deleteMeeting took, under the same link.
    public async restoreMeeting(meeting: Meeting): Promise<void> {
        const { db } = await this.open();
        db.insert(schema.meetings).values(meeting).run();
    }

    private open(): Promise<ManagedDatabase<typeof schema>> {
        return this.home.getLocalDatabase(CALLS_DB_CONFIG, PATHS.CALLS.DB);
    }

    // A home that never made a Meeting has no file, and a read makes none.
    private async openIfMade(): Promise<ManagedDatabase<typeof schema> | null> {
        const made = await Bun.file(path.join(this.home.homeDir, PATHS.CALLS.DB)).exists();
        return made ? this.open() : null;
    }

    private toMeeting(row: typeof schema.meetings.$inferSelect): Meeting {
        return { ...row, ownerId: this.home.user.id };
    }
}
