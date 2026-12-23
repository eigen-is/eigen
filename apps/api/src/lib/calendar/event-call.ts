// The call of a calendar event. The event's file names a Meeting in the calendar's Home, and its Location or
// description holds the Meeting's link, which any calendar app and any invitation carries. The event writes ask here
// for a new Meeting that goes again when the save fails, and for a file's edits with the link kept, replaced or taken
// out. Who of the event's guests may walk in is another module's question.

import { MEETING_TITLE_MAX_LENGTH } from '@workspace/lib/constants/call';
import type { EventCallInput } from '@workspace/lib/types/calendar';
import type { MeetingAccess } from '@workspace/lib/types/call';
import { meetingKey } from '@workspace/lib/types/call';
import { truncateText } from '@workspace/lib/validation';
import type ICAL from 'ical.js';
import { getPublicAppUrl } from '../config/env';
import { applyEdits, rewriteTexts, setCallId } from '../ical';
import type { EventText, VEventEdit, WriteContext } from '../ical/ical-component';
import type { User } from '../user';
import { referenceOfUser } from '../user/references';
import type { Calendar } from './calendar';
import type { Edits } from './series-edit';
import type { Series } from './types';

// The Meeting a file named and the one it names after the write, the same one when the event keeps its call. Null
// leaves the file as it is.
type CallChange = { from: string | null; to: string | null } | null;

type CallPlan = {
    // The type of the Meeting the save has to make first.
    makes: MeetingAccess | undefined;
    // Whether the event changes for its call alone. A new type is only the Meeting's.
    writes: boolean;
    // For the series and for a split's later half, given the new Meeting.
    changes: (made: string | null) => { series: CallChange; later: CallChange };
    // Changes the stored Meeting, once the event is stored.
    settle: () => Promise<void>;
};

// What a save does to the call of an event whose file names the Meeting `held`. A split's later half never shares the
// Meeting of the earlier one, and an event whose Meeting was deleted from the call itself keeps the dead link until a
// save asks for a call or for none.
export async function planCall(
    calendar: Calendar,
    held: string | null,
    asked: EventCallInput | undefined,
    split: boolean,
): Promise<CallPlan> {
    const { calls } = calendar.home;
    const live = held ? await calls.getMeeting(held) : null;
    const makes = split && asked === undefined ? live?.access : split || !live ? asked?.access : undefined;
    const removes = asked === null && held !== null;
    return {
        makes,
        writes: asked !== undefined && (!!makes || removes),
        changes: (made) => {
            const kept = live && { from: held, to: held };
            const next = made || removes ? { from: held, to: made } : null;
            return split ? { series: kept, later: next } : { series: next ?? kept, later: null };
        },
        // A live call hears nothing from here: the next question of a colleague in it, 15 seconds later at most, reads
        // the Meeting again, and a deleted one ends the call.
        settle: async () => {
            if (!live || split || asked === undefined) return;
            if (!asked) await calls.deleteMeeting(live.id);
            else if (asked.access !== live.access) await calls.updateMeeting(live.id, { access: asked.access });
        },
    };
}

// The Meeting is made before the event that names it is stored, so a save that fails takes it away again.
export async function withNewMeeting<T>(
    calendar: Calendar,
    title: string,
    access: MeetingAccess,
    user: User | undefined,
    save: (callId: string) => Promise<T>,
): Promise<T> {
    const { home } = calendar;
    const name = truncateText(title.trim(), MEETING_TITLE_MAX_LENGTH);
    const { id } = await home.calls.createMeeting(name, access, referenceOfUser(user ?? home.user));
    try {
        return await save(id);
    } catch (error) {
        await home.calls.deleteMeeting(id);
        throw error;
    }
}

// Makes the edits and leaves the link in every VEVENT that had it, whatever text the save typed over it, so a form that
// doesn't show the link can't lose it. `series` holds the rows of the file as it was.
export function applyWithCall(
    calendar: Calendar,
    file: ICAL.Component,
    edits: Edits,
    series: Series,
    change: CallChange,
    ctx: WriteContext,
): void {
    if (!change) {
        applyEdits(file, edits);
        return;
    }
    const rewrite = (text: EventText) => textWithCall(calendar, text, change);
    const rows = new Map([series.master, ...series.dates].map((row) => [row.recurrenceDate, row]));
    applyEdits(file, new Map([...edits].map(([key, edit]) => [key, withTexts(edit, rows.get(key), rewrite)])));
    // Last, since a date follows its series only while both hold the same text, and can lose the link that way.
    rewriteTexts(file, rewrite, ctx);
    setCallId(file, change.to);
}

export function textWithCall(calendar: Calendar, text: EventText, { from, to }: NonNullable<CallChange>): EventText {
    const ownerId = calendar.home.user.id;
    const linkOf = (meetingId: string) =>
        `${getPublicAppUrl('VITE_APP_MEET_URL', '/meet')}/${meetingKey({ ownerId, meetingId })}`;
    const { location, description } = from && from !== to ? replaceLink(text, linkOf(from), to && linkOf(to)) : text;
    if (!to || [location, description].some((held) => held?.includes(linkOf(to)))) return { location, description };
    if (!location?.trim()) return { location: linkOf(to), description };
    return { location, description: description ? `${linkOf(to)}\n${description}` : linkOf(to) };
}

// A line that held only the link goes with it.
function replaceLink({ location, description }: EventText, link: string, next: string | null): EventText {
    const replaced = (text: string | null) => {
        if (!text?.includes(link)) return text;
        if (next) return text.replaceAll(link, next);
        const lines = text.split('\n').filter((line) => line.trim() !== link);
        return lines.join('\n').replaceAll(link, '') || null;
    };
    return { location: replaced(location), description: replaced(description) };
}

// The edit with its texts as they are stored. A text the save didn't name is written only when the other one's change
// moves the link into it.
function withTexts(edit: VEventEdit, row: EventText | undefined, rewrite: (text: EventText) => EventText): VEventEdit {
    if (edit.kind === 'override') return { ...edit, event: { ...edit.event, ...rewrite(edit.event) } };
    if (edit.kind === 'exclusion' || !row) return edit;
    const { patch } = edit;
    const was = rewrite(row);
    const { location, description } = rewrite({
        location: patch.location === undefined ? was.location : patch.location,
        description: patch.description === undefined ? was.description : patch.description,
    });
    return {
        ...edit,
        patch: {
            ...patch,
            location: patch.location === undefined && location === was.location ? undefined : location,
            description: patch.description === undefined && description === was.description ? undefined : description,
        },
    };
}
