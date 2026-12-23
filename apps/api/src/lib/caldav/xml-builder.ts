// The XML properties the CalDAV server answers about a calendar, the home that holds a user's calendars, and one
// event's data. Handlers such as PROPFIND and REPORT build their responses from these.

import { EVENT_MAX_BYTES } from '@workspace/lib/constants/calendar';
import { escapeXml, escapeXmlText } from '@workspace/lib/xml';
import type { CalendarCollection } from '../calendar/resource-store';
import { calendarHomeHref } from '../dav/href';
import type { PropMap } from '../dav/propfind';
import { formatSyncToken } from '../dav/sync-token';
import { currentUserPrincipalProp, ownershipProps, propMap } from '../dav/xml';

export function calendarCollectionProps(cal: CalendarCollection, ownerId: string): PropMap {
    return propMap([
        `<D:resourcetype><D:collection/><C:calendar/></D:resourcetype>`,
        `<D:displayname>${escapeXml(cal.name)}</D:displayname>`,
        ...ownershipProps(ownerId),
        `<ICAL:calendar-color>${escapeXml(cal.color)}</ICAL:calendar-color>`,
        `<CS:getctag>${cal.ctag}</CS:getctag>`,
        `<D:sync-token>${formatSyncToken(cal)}</D:sync-token>`,
        `<C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>`,
        // RFC 4791 § 5.2.5: the ceiling a PUT is held to, so a client can size a resource first.
        `<C:max-resource-size>${EVENT_MAX_BYTES}</C:max-resource-size>`,
        // macOS Calendar keys on supported-report-set to pick sync-collection and does not fall back when it is missing.
        `<D:supported-report-set><D:supported-report><D:report><C:calendar-query/></D:report></D:supported-report><D:supported-report><D:report><C:calendar-multiget/></D:report></D:supported-report><D:supported-report><D:report><D:sync-collection/></D:report></D:supported-report></D:supported-report-set>`,
    ]);
}

export function calendarDataProp(icsData: string): string {
    return `<C:calendar-data>${escapeXmlText(icsData)}</C:calendar-data>`;
}

// Thunderbird reads the discovery properties from the home at Depth: 0.
export function homeCollectionProps(userId: string): PropMap {
    return propMap([
        `<D:resourcetype><D:collection/></D:resourcetype>`,
        currentUserPrincipalProp(userId),
        `<C:calendar-home-set><D:href>${calendarHomeHref(userId)}</D:href></C:calendar-home-set>`,
        `<D:displayname>Calendars</D:displayname>`,
        ...ownershipProps(userId),
    ]);
}
