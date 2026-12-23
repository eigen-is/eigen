// The links from one Eigen app to another. The web server answers an app's bare path, `/mail`, with a redirect to
// `/mail/`, so a link to an app's own page ends in the slash and an app switch costs no extra round trip.
import { afterAll, expect, test } from 'bun:test';

const previous = process.env.VITE_APP_MAIL_URL;
afterAll(() => {
    if (previous === undefined) delete process.env.VITE_APP_MAIL_URL;
    else process.env.VITE_APP_MAIL_URL = previous;
});

// The app URLs are read as the module loads, so each query makes bun load it anew with Mail's URL set.
async function getMailAppUrlWith(mailUrl: string): Promise<(path?: string) => string> {
    process.env.VITE_APP_MAIL_URL = mailUrl;
    const freshApi = `../../core/api?mail-url=${encodeURIComponent(mailUrl)}`;
    const { getMailAppUrl }: typeof import('../../core/api') = await import(freshApi);
    return getMailAppUrl;
}

test.each([
    ['production, a path', '/mail', '/mail/'],
    ['dev, an origin per app', 'http://localhost:3001/mail', 'http://localhost:3001/mail/'],
    ['a URL that ends in a slash already', '/mail/', '/mail/'],
    ['no URL, the start page of this origin', '', '/'],
])('%s', async (_, mailUrl, start) => {
    const getMailAppUrl = await getMailAppUrlWith(mailUrl);
    expect(getMailAppUrl()).toBe(start);
    expect(getMailAppUrl('ada/inbox?mailId=1')).toBe(`${start}ada/inbox?mailId=1`);
    expect(getMailAppUrl('/ada/inbox')).toBe(`${start}ada/inbox`);
});
