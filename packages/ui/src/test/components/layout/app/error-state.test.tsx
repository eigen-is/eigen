import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { LoadStatus } = await import('../../../../components/layout/app/error-state');

let unmount = async () => {};
afterEach(() => unmount());

test('a failed load is announced once, with what failed and why, and without its button', async () => {
    let fail = (_error: Error) => {};
    function Page() {
        const [error, setError] = useState<Error | null>(null);
        fail = setError;
        return createElement(LoadStatus, { what: 'emails', error, onRetry: () => {} });
    }
    ({ unmount } = await renderInDocument(createElement(Page)));
    const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent);
    expect(alerts()).toEqual([]);

    await act(async () => fail(new Error('Server error (500)')));
    expect(alerts()).toEqual([expect.stringMatching(/Could not load emails\. Server error \(500\)$/)]);
    expect(document.querySelector('button')?.textContent).toBe('Try again');
});
