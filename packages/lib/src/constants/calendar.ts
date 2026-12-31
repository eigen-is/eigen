// Calendar limits, defaults and words the API and the apps share, such as the largest `.ics` a surface accepts, how
// long a new event starts and the label of each share permission.

import type { CalendarShare } from '../types/calendar';
import { ACCESS_ROLE_LABELS } from '../types/drive-access';

// A whole `.ics`, shared FE/BE so a surface refuses an oversize file before uploading it.
export const ICS_MAX_BYTES = 5 * 1024 * 1024;

// One stored event, a series with all its dates. CalDAV advertises it as C:max-resource-size.
export const EVENT_MAX_BYTES = 5 * 1024 * 1024;

// Shared FE/BE: `createCalendar` / `updateCalendar` hold the rule, so REST, MKCALENDAR and PROPPATCH inherit it.
export const CALENDAR_NAME_MAX_LENGTH = 200;
export const DEFAULT_CALENDAR_COLOR = '#4285f4';

// As Google Calendar: how long a new event lasts wherever it is made, and how far past a moved start the end goes
// when that start leaves it less than 15 minutes, in New event and Edit event alike.
export const NEW_EVENT_MINUTES = 60;

// The most dates a repeat may end after, ten years of a daily one. The server refuses a picked rule past it, and keeps
// an event from a file without its repeats.
export const MAX_RECURRENCE_COUNT = 3650;

// The rarest date, a 29 February on a given weekday, comes back within 40 years, 2100 included.
export const LONGEST_REPEAT_GAP_YEARS = 40;

// In the order a person picks from.
export const CALENDAR_PERMISSION_LABELS: Record<CalendarShare['permission'], string> = {
    ...ACCESS_ROLE_LABELS,
    'free-busy': 'Free/busy',
};
