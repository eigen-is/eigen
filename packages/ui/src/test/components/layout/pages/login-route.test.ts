// The /login route every app builds: its `redirect` param is the page a sign-in goes on to, the full URL the `_auth`
// guard wrote, so a script URL or another site in it becomes the start page, and a visitor who already has a session
// lands on a page of Eigen's own.
import { expect, test } from 'bun:test';
import { isRedirect } from '@tanstack/react-router';
import { installHappyDom } from '../../../happy-dom';

installHappyDom();

const { createLoginRouteOptions } = await import('../../../../components/layout/pages/login-route');

const options = createLoginRouteOptions('/box/inbox');
const search = (redirect?: string, error?: string) => options.validateSearch.parse({ redirect, error });

const signedInRedirect = (redirect?: string, error?: string) =>
    options
        .beforeLoad({ context: { auth: { isAuthenticated: true } }, search: search(redirect, error) })
        .catch((caught: unknown) => caught);

for (const target of ['javascript:alert(1)', '//evil.example', 'https://evil.example', '/\\evil.example']) {
    test(`a redirect of ${JSON.stringify(target)} becomes the start page`, () => {
        expect(search(target).redirect).toBe('/');
    });
}

test('a page of Eigen, or a path on this origin, stays the way back', () => {
    expect(search('http://localhost:3000/mail/box/sent?page=2').redirect).toBe(
        'http://localhost:3000/mail/box/sent?page=2',
    );
    expect(search('/box/sent?page=2').redirect).toBe('/box/sent?page=2');
});

test('a signed-in visitor goes back to the full URL by a page load, basepath and all', async () => {
    const back = await signedInRedirect('http://localhost:3000/mail/box/inbox');
    expect(isRedirect(back) && back.options).toMatchObject({
        href: 'http://localhost:3000/mail/box/inbox',
        reloadDocument: true,
    });
});

test('a signed-in visitor goes on to a path in the app, or with none to the app start page', async () => {
    const back = await signedInRedirect('/box/sent');
    expect(isRedirect(back) && back.options.to).toBe('/box/sent');
    const start = await signedInRedirect();
    expect(isRedirect(start) && start.options.to).toBe('/box/inbox');
    const refused = await signedInRedirect('https://evil.example');
    expect(isRedirect(refused) && refused.options.to).toBe('/');
});

test("a signed-in visitor goes on without a failed sign-in's code", async () => {
    const back = await signedInRedirect('http://localhost:3000/space/services?tab=1', 'access_denied');
    expect(isRedirect(back) && back.options.href).toBe('http://localhost:3000/space/services?tab=1');
    const inApp = await signedInRedirect('/box/sent', 'access_denied');
    expect(isRedirect(inApp) && inApp.options).toMatchObject({ to: '/box/sent' });
    expect(isRedirect(inApp) && inApp.options.search).toBeUndefined();
});

test("a failed sign-in's code stays in the search, and its free-text description does not", () => {
    expect(
        options.validateSearch.parse({ redirect: '/box/sent', error: 'account not linked', error_description: 'x' }),
    ).toEqual({ redirect: '/box/sent', error: 'account not linked' });
});
