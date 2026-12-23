// Every call is the call of a Meeting, a small stored row with a link. These are the shapes the API and the browser
// share: the Meeting, who is in its call, and the answer to the one question a call page keeps asking, whether it may
// be in this call.

import type { DrivePathRef, DrivePathType } from './drive';
import type { Reference } from './owner';

// What a Meeting's link holds: whose Home keeps it, and which one it is.
export type MeetingRef = { ownerId: string; meetingId: string };

export function meetingKey({ ownerId, meetingId }: MeetingRef): string {
    return `${ownerId}/${meetingId}`;
}

// Open: anyone with the link walks in. Trusted: colleagues and whoever is invited. Restricted: only its owner and
// whoever is invited. Everyone else knocks. The guests of a Meeting's calendar event are invited.
export const MEETING_ACCESS = ['open', 'trusted', 'restricted'] as const;
export type MeetingAccess = (typeof MEETING_ACCESS)[number];

export const DEFAULT_MEETING_ACCESS: MeetingAccess = 'trusted';

export const MEETING_ACCESS_LABELS: Record<MeetingAccess, string> = {
    open: 'Open',
    trusted: 'Trusted',
    restricted: 'Restricted',
};

export const MEETING_ACCESS_HINTS: Record<MeetingAccess, string> = {
    open: 'Anyone with the link can join',
    trusted: 'Colleagues and invited people can join',
    restricted: 'Only invited people can join',
};

export type Meeting = {
    id: string;
    ownerId: string;
    title: string;
    access: MeetingAccess;
    createdBy: Reference;
    createdAt: Date;
};

type CallPersonKind = 'colleague' | 'guest' | 'visitor';

// What the others in a call learn of a person. Only a colleague has a reference, which finds their photo.
export type CallPerson = { identity: string; name: string; kind: CallPersonKind; ref?: Reference };

// Someone waiting to be let in. The address is a guest's or a colleague's proven one.
export type CallKnock = CallPerson & { email?: string };

// The document somebody shows. Its name is there only for a reader who may open it.
export type ShownDocument = DrivePathRef & { type: DrivePathType; by: string; name?: string };

// Someone without a login, by the random key their browser keeps and the name they typed.
export type CallVisitor = { key: string; name: string };

// What a call page sends each time it asks: whether it joins or only looks, a knock it wants to make, its pass, and the
// room it is in now.
export type CallQuestion = { visitor?: CallVisitor; join?: boolean; knock?: boolean; pass?: string; room?: string };

export type CallAnswer =
    // `ask-first` is someone who may knock and has not yet.
    | { status: 'not-started' | 'sign-in' | 'ask-first' | 'waiting' | 'refused' | 'full' | 'ended' }
    | { status: 'cant-knock'; reason: 'nobody-lets-in' | 'too-many' }
    // For someone who may walk in and only looks. A guest or a visitor isn't told what the call is or who is there.
    | { status: 'ready'; alreadyIn: boolean; call?: { title: string; people: CallPerson[] } }
    | {
          status: 'come-in';
          room: string;
          identity: string;
          token: string;
          title: string;
          access: MeetingAccess;
          // Lets this person back in without knocking while the call goes on.
          pass: string;
          // The Meeting's owner or a member of the team that owns it, who may also remove a colleague.
          ownsMeeting: boolean;
          knocks: CallKnock[];
          showing: ShownDocument | null;
      };

export const KNOCK_ANSWERS = ['let-in', 'refuse'] as const;
export type KnockAnswer = (typeof KNOCK_ANSWERS)[number];
