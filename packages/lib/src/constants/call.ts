// The numbers of a call that the API and the browser share: the limits the API enforces and a form's field keeps to,
// and how often a call page asks, from which the API tells that one went silent.

export const CALL_MAX_PEOPLE = 25;
// The most Meetings of one owner a question names. A list asks for no more, and the rest shows without who is there.
export const MAX_MEETINGS_ASKED = 100;
export const MEETING_TITLE_MAX_LENGTH = 200;
export const VISITOR_NAME_MAX_LENGTH = 60;
// How often a page that is in a call asks whether it may stay, which is also how fast lost access ends the call.
export const CALL_ASK_INTERVAL_MS = 15_000;
// A page that waits to be let in asks more often, and loses its place when it stops.
export const KNOCK_ASK_INTERVAL_MS = 5000;
