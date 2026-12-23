// How a calendar or contacts app finds what a user has, starting from nothing but the server's address. /dav/ names the
// signed-in user's principal, the principal names their calendar and address book homes, and the calendar home lists
// the calendars. The CalDAV router calls it.

import type { CalendarCollection } from '../calendar/resource-store';
import { calendarHomeHref, encodePathSegment, principalHref } from '../dav/href';
import type { PropfindRequest } from '../dav/propfind';
import { selectProps } from '../dav/propfind';
import { currentUserPrincipalProp, multistatusResponse, principalProps, propstatOk, response } from '../dav/xml';
import { calendarCollectionProps, homeCollectionProps } from './xml-builder';

// Both the calendar id and the resource name are client-chosen and may carry accents, so each is encoded.
export const calendarHref = (ownerId: string, calendarId: string) =>
    `${calendarHomeHref(ownerId)}${encodePathSegment(calendarId)}/`;
export const eventHref = (ownerId: string, calendarId: string, uri: string) =>
    `${calendarHref(ownerId, calendarId)}${encodePathSegment(uri)}`;

// PROPFIND /dav/: Thunderbird stops looking for calendars when the answer names no resource type.
export function handleRootPropfind(userId: string): Response {
    const props = ['<D:resourcetype><D:collection/></D:resourcetype>', currentUserPrincipalProp(userId)];
    return multistatusResponse([response('/dav/', [propstatOk(props)])]);
}

// PROPFIND /dav/principals/{userId}/ — returns calendar-home-set + principal props
export function handlePrincipalPropfind(userId: string): Response {
    return multistatusResponse([response(principalHref(userId), [propstatOk(principalProps(userId))])]);
}

// PROPFIND /dav/calendars/{ownerId}/ — list calendars (Depth: 0 or 1)
export function handleCalendarHomePropfind(
    ownerId: string,
    calendars: CalendarCollection[],
    depth: string,
    request: PropfindRequest,
    brief: boolean,
): Response {
    const responses: string[] = [
        // The home collection itself
        response(calendarHomeHref(ownerId), selectProps(homeCollectionProps(ownerId), request, brief)),
    ];

    if (depth === '1') {
        // Each calendar as a child collection
        for (const cal of calendars) {
            responses.push(
                response(
                    calendarHref(ownerId, cal.id),
                    selectProps(calendarCollectionProps(cal, ownerId), request, brief),
                ),
            );
        }
    }

    return multistatusResponse(responses);
}
