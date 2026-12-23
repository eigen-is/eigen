// After a call: someone with an account goes back to Meet's home by themselves after a minute, a visitor has no home
// here and stays, and Rejoin opens "Ready to join?" again.

import { afterAll, afterEach, beforeEach, expect, jest, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import { installCallDoubles, MEETING } from '../call-doubles';

const previousUrl = process.env.VITE_APP_MEET_URL;
process.env.VITE_APP_MEET_URL = 'http://localhost:3000/meet';
installHappyDom();
await installCallDoubles();

const auth: { user: { id: string; name: string } | null } = { user: null };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => auth }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    if (previousUrl === undefined) delete process.env.VITE_APP_MEET_URL;
    else process.env.VITE_APP_MEET_URL = previousUrl;
});

const { act } = await import('react');
const { AfterCall } = await import('../../components/after-call');
const { CallSession } = await import('../../lib/call-session');

const opened: string[] = [];
beforeEach(() => {
    opened.length = 0;
    jest.useFakeTimers();
    Object.defineProperty(window.location, 'href', {
        configurable: true,
        get: () => 'http://localhost:3000/meet/anna/weekly',
        set: (url: string) => void opened.push(url),
    });
});
afterEach(() => {
    jest.useRealTimers();
    Reflect.deleteProperty(window.location, 'href');
});

type Phase = Parameters<typeof AfterCall>[0]['phase'];
async function after(phase: Phase, user: typeof auth.user) {
    auth.user = user;
    const session = new CallSession(MEETING, user !== null);
    await renderInDocument(<AfterCall session={session} phase={phase} />);
    return session;
}

async function pass(seconds: number) {
    for (let passed = 0; passed < seconds; passed++) await act(async () => void jest.advanceTimersByTime(1000));
}

const text = () => document.body.textContent ?? '';
const actions = () => [...document.querySelectorAll('button, a')].map((action) => action.textContent);

test('after a minute the page goes back to the home screen', async () => {
    await after('left', { id: 'anna', name: 'Anna' });
    expect(text()).toContain('60Returning to home screen');
    await pass(59);
    expect(text()).toContain('1Returning to home screen');
    expect(opened).toEqual([]);
    await pass(1);
    expect(opened).toEqual(['http://localhost:3000/meet']);
});

test('a visitor can only rejoin, and nothing counts down', async () => {
    await after('left', null);
    expect(actions()).toEqual(['Rejoin']);
    await pass(61);
    expect(text()).not.toContain('Returning');
    expect(opened).toEqual([]);
});

test.each<[Phase, string, string[]]>([
    ['left', "You've left the meeting", ['Rejoin', 'Return to home screen']],
    ['moved', 'You joined this call in another tab', ['Rejoin', 'Return to home screen']],
    ['ended', 'You are no longer in this call', ['Rejoin', 'Return to home screen']],
    ['never-started', 'Check the link and the time', ['Try again', 'Return to home screen']],
    ['refused', 'Someone in the call denied your request.', ['Return to home screen']],
])('%s offers what makes sense', async (phase, words, offered) => {
    await after(phase, { id: 'anna', name: 'Anna' });
    expect(text()).toContain(words);
    expect(actions()).toEqual(offered);
    expect(text().includes('Returning to home screen')).toBe(phase === 'left');
});

test('Rejoin looks at the call first', async () => {
    const session = await after('left', { id: 'anna', name: 'Anna' });
    await act(async () => document.querySelector('button')?.click());
    expect(session.getSnapshot()).toMatchObject({ phase: 'asking', wantsIn: false, lobby: true });
});
