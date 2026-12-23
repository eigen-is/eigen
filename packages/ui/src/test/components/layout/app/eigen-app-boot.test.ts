// What every app asks the server for before it draws. A built page preloads the same two URLs with the cookies, and the
// browser reuses a preload only for a request that matches it.
import { expect, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { createElement } from 'react';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

// The auth client keeps the fetch it finds as it loads. No request is ever answered, so none waited for another.
const requests: Request[] = [];
globalThis.fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(new Request(input, init));
        return new Promise<Response>(() => {});
    },
    { preconnect: () => {} },
);

const { API_HOST } = await import('@workspace/lib/api');
const { EigenApp } = await import('../../../../components/layout/app/eigen-app');

test('the config is asked for beside the session, not after it', async () => {
    const { unmount } = await renderInDocument(createElement(EigenApp, null, 'the app'));
    await waitUntil(() => requests.length === 2, 'the session and the config');
    for (const url of [`${API_HOST}/auth/get-session`, `${API_HOST}/p/config`]) {
        expect(requests.filter((request) => request.url === url)).toMatchObject([
            { method: 'GET', credentials: 'include' },
        ]);
    }
    await unmount();
});
