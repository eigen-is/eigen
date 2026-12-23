// The call of a calendar event. The event's file names a Meeting in the calendar's Home, and its Location or
// description holds the Meeting's link, which any calendar app and any invitation carries. The event writes ask here
// what a save does to the Meeting, let it be made before the write that names it or deleted after the one that stops
// naming it, and hand over a file's edits with the link kept, put in or taken out. Who of the event's guests may walk in
// is another module's question.

import { linkOfMeeting, meetingOfLink, withoutLinkLine } from '@workspace/lib/call/call-link';
import { MEETING_TITLE_MAX_LENGTH } from '@workspace/lib/constants/call';
import type { EventCallInput } from '@workspace/lib/types/calendar';
import type { Meeting, MeetingAccess } from '@workspace/lib/types/call';
import { findWebLinks, truncateText } from '@workspace/lib/validation';
import type ICAL from 'ical.js';
import { getPublicAppUrl } from '../config/env';
import { applyEdits, rewriteTexts, setCallId } from '../ical';
import type { EventText, VEventEdit, WriteContext } from '../ical/ical-component';
import type { User } from '../user';
import { referenceOfUser } from '../user/references';
import type { Calendar } from './calendar';
import type { Edits } from './series-edit';
import type { Series } from './types';

// What a write does to the call of one file, and the Meeting it is about. Null leaves the file as it is.
type FileCall = { does: 'keep' | 'add' | 'remove'; callId: string } | null;

// `live` is the event's Meeting while that exists. `removes` names one that is gone too, since its line and link go.
type CallPlan = {
    split: boolean;
    live: Meeting | null;
    removes: string | null;
    makes?: MeetingAccess;
    retypes?: MeetingAccess;
};

// `held` is the Meeting the event's file names. A split's later half never shares it, and once it is gone the dead link
// stays until a save asks for a call or for none.
export async function planCall(
    calendar: Calendar,
    held: string | null,
    asked: EventCallInput | undefined,
    split: boolean,
): Promise<CallPlan> {
    const live = held ? await calendar.home.calls.getMeeting(held) : null;
    const makes = split && asked === undefined ? live?.access : split || !live ? asked?.access : undefined;
    const retypes = makes || asked?.access === live?.access ? undefined : asked?.access;
    return { split, live, removes: asked === null ? held : null, makes, retypes };
}

// What the write does to the series' file and to that of a split's later half, given the new Meeting.
export function fileCalls(
    { split, live, removes }: CallPlan,
    made: string | null,
): { series: FileCall; later: FileCall } {
    const kept = keptCall(live);
    let next: FileCall = null;
    if (made) next = { does: 'add', callId: made };
    else if (removes) next = { does: 'remove', callId: removes };
    return split ? { series: kept, later: next } : { series: next ?? kept, later: null };
}

export function keptCall(live: Meeting | null): FileCall {
    return live && { does: 'keep', callId: live.id };
}

// Makes the Meeting before the event is written and deletes one after it, so a write that fails takes back only the new
// one. A split's Meeting stays with the earlier half.
export async function withCall<T>(
    calendar: Calendar,
    { split, removes, makes }: CallPlan,
    title: string,
    user: User | undefined,
    write: (made: string | null) => Promise<T>,
): Promise<T> {
    const { calls, user: owner } = calendar.home;
    const name = truncateText(title.trim(), MEETING_TITLE_MAX_LENGTH);
    const made = makes ? await calls.createMeeting(name, makes, referenceOfUser(user ?? owner)) : null;
    // What is left behind is a Meeting that no event names.
    const drop = (id: string) =>
        calls.deleteMeeting(id).catch((err) => console.error(`calendar: deleting Meeting ${id} failed:`, err));
    let written: T;
    try {
        written = await write(made?.id ?? null);
    } catch (error) {
        if (made) await drop(made.id);
        throw error;
    }
    if (removes && !split) await drop(removes);
    return written;
}

// Whether the Meeting has a new type now. A live call hears nothing from here: the next question of a colleague in it
// reads the Meeting again, and a deleted one ends the call.
export async function retypeCall(calendar: Calendar, { live, retypes }: CallPlan): Promise<boolean> {
    if (!live || !retypes) return false;
    return !!(await calendar.home.calls.updateMeeting(live.id, { access: retypes }));
}

// Makes the edits and sees to the link in every VEVENT, whatever text the save typed over it, so a form that doesn't
// show the link can't lose it. `series` holds the rows of the file as it was.
export function applyWithCall(
    calendar: Calendar,
    file: ICAL.Component,
    edits: Edits,
    series: Series,
    call: FileCall,
    ctx: WriteContext,
): void {
    if (!call) {
        applyEdits(file, edits);
        return;
    }
    const rewrite = (text: EventText) => textWithCall(calendar, text, call);
    const rows = new Map([series.master, ...series.dates].map((row) => [row.recurrenceDate, row]));
    // A date with its own Location has the link in its description, and still follows that of its series. A link to
    // another call is somebody's own text, unless a new call takes its place.
    const link = linkOfCall(calendar, call);
    const said = (text: string) => (call.does === 'add' ? replaceLinks(text, '') : text.replaceAll(link, '')).trim();
    applyEdits(file, new Map([...edits].map(([key, edit]) => [key, withTexts(edit, rows.get(key), rewrite)])), said);
    // Last, since a date that follows its series takes a text without the link.
    rewriteTexts(file, rewrite, ctx);
    setCallId(file, call.does === 'remove' ? null : call.callId);
}

// A new call takes the place of every link to a call here that the text holds already, such as that of a series a
// phone split.
export function textWithCall(calendar: Calendar, text: EventText, call: NonNullable<FileCall>): EventText {
    const link = linkOfCall(calendar, call);
    const swap = { keep: (held: string | null) => held, add: withLink, remove: withoutLink }[call.does];
    const [location, description] = [swap(text.location, link), swap(text.description, link)];
    if (call.does === 'remove' || location?.includes(link) || description?.includes(link))
        return { location, description };
    if (!location?.trim()) return { location: link, description };
    return { location, description: description ? `${link}\n${description}` : link };
}

function linkOfCall(calendar: Calendar, { callId }: NonNullable<FileCall>): string {
    return linkOfMeeting(meetHome(), { ownerId: calendar.home.user.id, meetingId: callId });
}

function meetHome(): string {
    return `${getPublicAppUrl('VITE_APP_MEET_URL', '/meet')}/`;
}

function withLink(text: string | null, link: string): string | null {
    return text && replaceLinks(text, link);
}

// The text with `link` in place of every link to a call here.
function replaceLinks(text: string, link: string): string {
    const home = meetHome();
    let replaced = '';
    let at = 0;
    for (const { start, end, href } of findWebLinks(text)) {
        if (!meetingOfLink(home, href)) continue;
        replaced += text.slice(at, start) + link;
        at = end;
    }
    return replaced + text.slice(at);
}

function withoutLink(text: string | null, link: string): string | null {
    return withoutLinkLine(text, link).replaceAll(link, '') || null;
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
