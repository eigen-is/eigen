// "Ready to join?": what its one button says for each answer of the API, who it says is in the call, and that the
// camera and the microphone it opened are off again once it goes without joining.

import { afterAll, expect, mock, test } from 'bun:test';
import type { CallAnswer } from '@workspace/lib/types/call';
import { expectFormContract, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import { api, blocked, installCallDoubles, MEETING, nthQuestion, person, ready, tracks } from '../call-doubles';

installHappyDom();
await installCallDoubles();

const auth: { user: { id: string; name: string; email: string } | null } = { user: null };
const anna = { id: 'anna', name: 'Anna', email: 'anna@test.eigen.is' };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => auth, useMyReference: () => undefined }));
const realRouter = { ...(await import('@tanstack/react-router')) };
mock.module('@tanstack/react-router', () => ({ ...realRouter, useNavigate: () => () => {} }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@tanstack/react-router', () => realRouter);
});

const { act } = await import('react');
const { CallPage } = await import('../../components/call-page');
const { whoIsThere } = await import('../../components/who-is-there');

const text = () => document.body.textContent ?? '';
const joinButton = () => document.querySelector<HTMLButtonElement>('button[type="submit"]');
const click = (button: HTMLButtonElement | null) => act(async () => button?.click());
const labelled = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

async function answer(count: number, given: CallAnswer) {
    const question = await nthQuestion(count);
    await act(async () => question.answer(given));
}

async function lobby(first: CallAnswer, user: typeof auth.user = anna) {
    auth.user = user;
    const page = await renderInDocument(<CallPage meeting={MEETING} />);
    await answer(1, first);
    return page;
}

test.each<[string, CallAnswer, string]>([
    ['someone who may walk in', ready(['Tom']), 'Join now'],
    ['someone in the call elsewhere', ready([], true), 'Switch here'],
    ['someone who knocks', { status: 'ask-first' }, 'Ask to join'],
    ['someone early', { status: 'not-started' }, 'Wait to join'],
    ['a full call', { status: 'full' }, 'Try again'],
])('the button for %s', async (_who, given, label) => {
    await lobby(given);
    expect(joinButton()?.textContent).toBe(label);
});

test.each([
    [[], 'No one else is here'],
    [['Tom'], 'Tom is in this call'],
    [['Tom', 'Kim'], 'Tom and Kim are in this call'],
    [['Tom', 'Kim', 'Ada', 'Bob', 'Eve'], 'Tom, Kim and 3 more are in this call'],
])('%j reads as "%s"', (names, words) => {
    expect(whoIsThere(names.map(person))).toBe(words);
});

test('someone who is not told who is there reads nothing about it', async () => {
    await lobby({ status: 'ready', alreadyIn: false });
    expect(joinButton()?.textContent).toBe('Join now');
    expect(text()).not.toContain('this call');
    expect(text()).not.toContain('No one else');
});

test('someone early reads that they join by themselves only once they clicked to', async () => {
    await lobby({ status: 'not-started' });
    expect(text()).toContain("The call hasn't started yet.");
    expect(text()).not.toContain('You join as soon as it starts.');
    await click(joinButton());
    await answer(2, { status: 'not-started' });
    expect(text()).toContain("The call hasn't started yet. You join as soon as it starts.");
});

test('waiting to be let in keeps the picture, and its buttons still work', async () => {
    await lobby({ status: 'ask-first' });
    await click(joinButton());
    await answer(2, { status: 'waiting' });
    expect(text()).toContain('Asking to be let in...');
    expect(joinButton()).toBeNull();
    await click(labelled('Turn off microphone'));
    expect(tracks.map(({ stops }) => stops)).toEqual([1, 0]);
});

test('leaving the page stops what it opened', async () => {
    const { unmount } = await lobby(ready());
    expect(tracks).toHaveLength(2);
    await unmount();
    expect(tracks.map(({ stops }) => stops)).toEqual([1, 1]);
});

test('a refusal right after the click stops the camera and the microphone, once', async () => {
    const { unmount } = await lobby({ status: 'ask-first' });
    await click(joinButton());
    await answer(2, { status: 'refused' });
    expect(text()).toContain("You can't join this call");
    expect(tracks.map(({ stops }) => stops)).toEqual([1, 1]);
    await unmount();
    expect(tracks.map(({ stops }) => stops)).toEqual([1, 1]);
});

test('a blocked camera says so, and costs neither the microphone nor the button', async () => {
    blocked.add('camera');
    await lobby(ready());
    expect(text()).toContain('Camera is off');
    expect(text()).toContain('Your browser blocks the camera for this page.');
    expect(labelled('Turn off microphone')).not.toBeNull();
    expect(joinButton()?.getAttribute('aria-busy')).toBeNull();
});

test('with five people in the call the microphone starts off', async () => {
    await lobby(ready(['Tom', 'Kim', 'Ada', 'Bob', 'Eve']));
    expect(labelled('Turn on microphone')).not.toBeNull();
    expect(labelled('Turn off camera')).not.toBeNull();
});

test('a visitor types a name before they ask to join, and the form keeps the rules of every form', async () => {
    auth.user = null;
    const onJoin = mock((): unknown => undefined);
    api.answers = async ({ join }) => {
        if (!join) return { status: 'ask-first' };
        await onJoin();
        return { status: 'cant-knock', reason: 'too-many' };
    };
    await expectFormContract({
        kind: 'page',
        noDraft: true,
        render: () => <CallPage meeting={MEETING} />,
        submitLabel: 'Ask to join',
        firstField: 'Your name',
        onSubmit: onJoin,
        makeChanged: () => type('Your name', 'Vera'),
        makeInvalid: () => type('Your name', ''),
        invalidField: 'Your name',
    });
    expect(JSON.parse(localStorage.getItem('eigen-call-visitor') ?? '{}').name).toBe('Vera');
});
