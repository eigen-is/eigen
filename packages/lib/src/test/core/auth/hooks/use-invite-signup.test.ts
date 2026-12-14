// A username someone else has is the invite form's to show under its field, so the hook raises no toast for it. Any
// other refusal, such as an invite that expired meanwhile, is a toast in the server's words.
import { afterAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

const toasts: string[] = [];
const realSonner = { ...(await import('sonner')) };
mock.module('sonner', () => ({
    ...realSonner,
    toast: { ...realSonner.toast, error: (message: string) => toasts.push(message) },
}));
let answer = () => new Response();
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => answer(), { preconnect: fetch.preconnect }),
);
afterAll(() => {
    mock.module('sonner', () => realSonner);
    fetchSpy.mockRestore();
});
beforeEach(() => {
    toasts.length = 0;
});

const { isUsernameTaken, useInviteRegister } = await import('../../../../core/auth/hooks/use-invite-signup');

async function refusedWith(status: number, message: string): Promise<unknown> {
    answer = () => new Response(message, { status });
    const { latest, unmount } = await renderHook(() => useInviteRegister('invite-token'), new QueryClient());
    const error = await latest
        .mutateAsync({ name: 'Ada', username: 'ada', password: 'long-enough-password' })
        .catch((caught: unknown) => caught);
    await unmount();
    return error;
}

test('a taken username raises no toast, and says why for its field', async () => {
    const error = await refusedWith(409, 'Username is already taken');
    expect(isUsernameTaken(error) && error.message).toBe('Username is already taken');
    expect(toasts).toEqual([]);
});

test('an invite that expired is a toast', async () => {
    const error = await refusedWith(400, 'Invalid or expired invite link');
    expect(isUsernameTaken(error)).toBe(false);
    expect(toasts).toEqual(['Invalid or expired invite link']);
});
