// Join with a link opens whatever somebody pasted only when it is the link of a call on this server, by its parsed
// address, and never the text itself.
import { afterAll, expect, test } from 'bun:test';
import { installHappyDom } from '../../happy-dom';

installHappyDom();

const previous = process.env.VITE_APP_MEET_URL;
process.env.VITE_APP_MEET_URL = 'http://localhost:3000/meet';
afterAll(() => {
    if (previous === undefined) delete process.env.VITE_APP_MEET_URL;
    else process.env.VITE_APP_MEET_URL = previous;
});

const { parseCallLink } = await import('../../../core/call');

test.each([
    ['http://localhost:3000/meet/anna/weekly'],
    ['localhost:3000/meet/anna/weekly'],
    ['  http://localhost:3000/meet/anna/weekly?from=mail  '],
    ['http://localhost:3000/meet/anna/weekly/'],
])('%s names its Meeting', (link) => {
    expect(parseCallLink(link)).toEqual({ ownerId: 'anna', meetingId: 'weekly' });
});

test.each([
    ['another server', 'https://evil.example/meet/anna/weekly'],
    ['a server named like this one', 'http://localhost:3000.evil.example/meet/anna/weekly'],
    ['another port', 'http://localhost:4000/meet/anna/weekly'],
    ['another app', 'http://localhost:3000/chat/anna/weekly'],
    ['a way out of Meet', 'http://localhost:3000/meet/../drive/weekly'],
    ['one part too few', 'http://localhost:3000/meet/anna'],
    ['one part too many', 'http://localhost:3000/meet/anna/weekly/more'],
    ['a script', 'javascript:alert(1)//localhost:3000/meet/anna/weekly'],
    ['a plain word', 'weekly'],
])('%s is no link of a call here', (_what, link) => {
    expect(parseCallLink(link)).toBeNull();
});
