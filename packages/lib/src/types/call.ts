// A call belongs to a place: a document or a chat, whose access list is its guest list, or a Meeting, a stored link.
// These are the shapes the API and the browser share: the place, a Meeting, who is in a call, and the answer to the one
// question a call window keeps asking, whether it may be in this call.

import type { DrivePathType } from './drive';
import type { Reference } from './owner';

export type CallPlace =
    | { ownerId: string; mountId: string; pathId: string; meetingId?: never }
    | { ownerId: string; meetingId: string; mountId?: never; pathId?: never };

export function callPlaceKey(place: CallPlace): string {
    return place.meetingId
        ? `${place.ownerId}/${place.meetingId}`
        : `${place.ownerId}/${place.mountId}/${place.pathId}`;
}

// Open: anyone with the link walks in. Trusted: colleagues walk in. Restricted: only its owner walks in. Everyone else
// knocks.
export const MEETING_ACCESS = ['open', 'trusted', 'restricted'] as const;
export type MeetingAccess = (typeof MEETING_ACCESS)[number];

export type Meeting = {
    id: string;
    ownerId: string;
    title: string;
    access: MeetingAccess;
    createdBy: Reference;
    createdAt: Date;
};

export type CallPersonKind = 'colleague' | 'guest' | 'visitor';

// What the others in a call learn of a person. Only a colleague has a reference, which finds their photo.
export type CallPerson = { identity: string; name: string; kind: CallPersonKind; ref?: Reference };

// Someone waiting to be let in. The address is a guest's or a colleague's proven one.
export type CallKnock = CallPerson & { email?: string };

// The document somebody shows. Its name is there only for a reader who may open it.
export type ShownDocument = {
    ownerId: string;
    mountId: string;
    pathId: string;
    type: DrivePathType;
    by: string;
    name?: string;
};

export type OngoingCall = { place: CallPlace; title: string; people: CallPerson[] };

export type CallAnswer =
    // `ask-first` is someone who may knock and has not yet.
    | { status: 'not-started' | 'sign-in' | 'ask-first' | 'waiting' | 'refused' | 'full' | 'ended' }
    | { status: 'cant-knock'; reason: 'nobody-can-share' | 'too-many' }
    | {
          status: 'come-in';
          room: string;
          identity: string;
          token: string;
          title: string;
          // A Meeting has none.
          type?: DrivePathType;
          // Lets this person back in without knocking while the call goes on. A document's call has none.
          pass?: string;
          letsIn: boolean;
          // The place's owner or a member of the team that owns it, who may also remove a colleague.
          ownsPlace: boolean;
          knocks: CallKnock[];
          showing: ShownDocument | null;
      };

export const KNOCK_ANSWERS = ['let-in', 'view', 'edit', 'refuse'] as const;
export type KnockAnswer = (typeof KNOCK_ANSWERS)[number];
