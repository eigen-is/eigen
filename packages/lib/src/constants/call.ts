// The limits of a call that the API enforces and the call window or a form reads too.

export const CALL_MAX_PEOPLE = 25;
export const MEETING_TITLE_MAX_LENGTH = 200;
export const VISITOR_NAME_MAX_LENGTH = 60;
// How often a window that is in a call asks whether it may stay, which is also how fast lost access ends the call.
export const CALL_ASK_INTERVAL_MS = 15_000;
// A window that waits to be let in asks more often, and loses its place when it stops.
export const KNOCK_ASK_INTERVAL_MS = 5000;
