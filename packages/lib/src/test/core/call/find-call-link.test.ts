// An event's Join comes from text anybody may have written, such as an invitation's, so only this server's calls,
// Google Meet, Microsoft Teams and Zoom count, by their parsed host. A line that holds nothing but the link can be left out
// of the text, and a sentence around the link stays whole.
import { afterAll, expect, test } from 'bun:test';
import { installHappyDom } from '../../happy-dom';

installHappyDom();

const previous = process.env.VITE_APP_MEET_URL;
process.env.VITE_APP_MEET_URL = 'http://localhost:3000/meet';
afterAll(() => {
    if (previous === undefined) delete process.env.VITE_APP_MEET_URL;
    else process.env.VITE_APP_MEET_URL = previous;
});

const { findCallLink, placeWithoutCall, withoutLinkLine } = await import('../../../core/call');

const HERE = 'http://localhost:3000/meet/anna/weekly';
const GOOGLE = 'https://meet.google.com/abc-defg-hij';
const ZOOM = 'https://us02web.zoom.us/j/85499630183?pwd=ZHJ2.1';
const TEAMS =
    'https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0?context=%7b%22Tid%22%3a%221%22%7d';

test.each([
    ["this server's call", HERE, undefined],
    ['Google Meet', GOOGLE, 'Google Meet'],
    ['Google Meet for one account', `${GOOGLE}?authuser=0`, 'Google Meet'],
    ['Teams', TEAMS, 'Teams'],
    ['a short Teams link', 'https://teams.microsoft.com/meet/2345?p=abc', 'Teams'],
    ['Teams for a personal account', 'https://teams.live.com/meet/9345?p=abc', 'Teams'],
    ['Zoom', 'https://zoom.us/j/85499630183', 'Zoom'],
    ["a company's Zoom", ZOOM, 'Zoom'],
    ["a person's own Zoom room", 'https://zoom.us/my/anna', 'Zoom'],
])('%s is found in the location and in the description', (_what, link, service) => {
    expect(findCallLink(link, null)).toEqual({ written: link, href: link, service });
    expect(findCallLink('Room 1', `Agenda\nJoin: ${link}.\nBye`)?.href).toBe(link);
});

test.each([
    ['a host that starts as Google Meet', 'https://meet.google.com.evil.example/abc-defg-hij'],
    ['a host that ends as Google Meet', 'https://evilmeet.google.com/abc-defg-hij'],
    ['Google Meet as a user name', 'https://meet.google.com@evil.example/abc-defg-hij'],
    ['Google Meet inside another address', `https://evil.example/?u=${GOOGLE}`],
    ['Google Meet without https', 'http://meet.google.com/abc-defg-hij'],
    ['Google Meet on another port', 'https://meet.google.com:8443/abc-defg-hij'],
    ["Google Meet's own page", 'https://meet.google.com/landing'],
    ['a host that starts as Teams', 'https://teams.microsoft.com.evil.example/meet/2345'],
    ['a chat in Teams', 'https://teams.microsoft.com/l/chat/0/0'],
    ['a host that ends as Zoom', 'https://evilzoom.us/j/85499630183'],
    ['a host that starts as Zoom', 'https://zoom.us.evil.example/j/85499630183'],
    ["Zoom's own page", 'https://zoom.us/pricing'],
    ["another server's call", 'https://eigen.example/meet/anna/weekly'],
    ['another app of this server', 'http://localhost:3000/drive/anna/weekly'],
    ['a script', 'javascript:alert(1)//meet.google.com/abc-defg-hij'],
    ['a plain word', 'meet.google.com/abc-defg-hij'],
])('%s is no call', (_what, text) => {
    expect(findCallLink(text, text)).toBeNull();
});

test('an HTML description gives the address itself', () => {
    const html = `<p>Join<br><a href="${TEAMS}&amp;anon=true" target="_blank">Join the meeting</a></p>`;
    expect(findCallLink(null, html)?.href).toBe(`${TEAMS}&anon=true`);
    expect(findCallLink(null, `<a href="https://evil.example/">${GOOGLE}</a>`)?.href).toBe(GOOGLE);
});

test('the first link wins, and the location comes before the description', () => {
    expect(findCallLink(GOOGLE, HERE)?.href).toBe(GOOGLE);
    expect(findCallLink('https://maps.example/x', `${HERE}\n${GOOGLE}`)?.href).toBe(HERE);
    expect(findCallLink(null, null)).toBeNull();
});

test.each([
    [HERE, ''],
    [ZOOM, 'Zoom'],
    [`${GOOGLE}\nRoom 1`, 'Room 1'],
    [`Room 1 or ${HERE}`, `Room 1 or ${HERE}`],
    ['https://maps.example/room', 'https://maps.example/room'],
    [null, ''],
])('the place in %j is %j', (location, place) => {
    expect(placeWithoutCall(location)).toBe(place);
});

test('only a line that holds just the link is left out', () => {
    expect(withoutLinkLine(HERE, HERE)).toBe('');
    expect(withoutLinkLine(`${HERE}\nAgenda\n`, HERE)).toBe('Agenda\n');
    expect(withoutLinkLine(`Room 1 or ${HERE}`, HERE)).toBe(`Room 1 or ${HERE}`);
    expect(withoutLinkLine(`${HERE}-2`, HERE)).toBe(`${HERE}-2`);
    expect(withoutLinkLine(null, HERE)).toBe('');
});
