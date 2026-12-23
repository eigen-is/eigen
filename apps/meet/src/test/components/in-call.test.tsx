// The call itself: the card of a meeting nobody else came to yet, what a screen reader is told, letting someone in,
// removing someone, the devices under More, and that Float's window goes with the call.

import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { CallAnswer, CallKnock } from '@workspace/lib/types/call';
import { closingDialog, holdClosingDialogs } from '@workspace/ui/test/closing-dialog';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressTrigger } from '@workspace/ui/test/pointer-press';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { PersonInCall } from '../../lib/call-session';
import { COME_IN, installCallDoubles, MEETING, person } from '../call-doubles';

const previousUrl = process.env.VITE_APP_MEET_URL;
process.env.VITE_APP_MEET_URL = 'http://localhost:3000/meet';
installHappyDom();
await installCallDoubles();

// The API's answer to what someone does in the call, which the test gives when it wants to.
const sent: unknown[] = [];
let reply = () => {};
const post = (body: unknown) => {
    sent.push(body);
    return new Promise((resolve) => {
        reply = () => resolve({ data: null, error: null, status: 200 });
    });
};
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: 'anna', name: 'Anna' } }),
    useMyReference: () => undefined,
}));
const realApi = { ...(await import('@workspace/lib/api')) };
mock.module('@workspace/lib/api', () => ({
    ...realApi,
    callsApi: () => ({ answer: { post }, remove: { post }, show: { post } }),
}));
const realPicker = { ...(await import('@workspace/ui/components/drive/drive-file-picker')) };
mock.module('@workspace/ui/components/drive/drive-file-picker', () => ({ ...realPicker, DriveFilePicker: () => null }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/api', () => realApi);
    mock.module('@workspace/ui/components/drive/drive-file-picker', () => realPicker);
    if (previousUrl === undefined) delete process.env.VITE_APP_MEET_URL;
    else process.env.VITE_APP_MEET_URL = previousUrl;
});

const { act, useState } = await import('react');
const { InCall } = await import('../../components/in-call');
const { CallSession } = await import('../../lib/call-session');

type ComeIn = Extract<CallAnswer, { status: 'come-in' }>;
const inCall = (name: string, more: Partial<PersonInCall> = {}): PersonInCall => ({
    ...person(name),
    isMe: name === 'Anna',
    speaking: false,
    muted: false,
    ...more,
});
const ANNA = inCall('Anna');
const TOM = inCall('Tom', { kind: 'visitor' });
const VERA: CallKnock = { identity: 'vera', name: 'Vera', kind: 'visitor' };

beforeEach(() => {
    sent.length = 0;
});

async function call(people: PersonInCall[], change: Partial<ComeIn> = {}) {
    const session = new CallSession(MEETING, true);
    const ask = mock(async () => {});
    Object.assign(session, { ask });
    let show = (_people: PersonInCall[], _change?: Partial<ComeIn>) => {};
    function Page() {
        const [now, setNow] = useState({ people, change });
        show = (nextPeople, nextChange = {}) => setNow({ people: nextPeople, change: nextChange });
        const snapshot = { ...session.getSnapshot(), phase: 'in-call' as const, people: now.people };
        return <InCall meeting={MEETING} session={session} call={snapshot} answer={{ ...COME_IN, ...now.change }} />;
    }
    const { unmount } = await renderInDocument(<Page />);
    const update = (...next: Parameters<typeof show>) => act(async () => show(...next));
    return { ask, unmount, update };
}

const text = () => document.body.textContent ?? '';
const named = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label);
const click = (element: HTMLElement | null | undefined) =>
    act(async () => {
        if (!element) throw new Error('nothing to click');
        element.click();
    });
const card = () => document.querySelector('[aria-label="Your meeting is ready"]');

test.each<[ComeIn['access'], string]>([
    ['open', 'Send this link. Anyone with the link can join.'],
    ['trusted', 'Send this link. Colleagues and invited people can join. Others ask first.'],
    ['restricted', 'Send this link. Only invited people can join. Others ask first.'],
])('the card of a new %s meeting says who can join', async (access, words) => {
    await call([ANNA], { access });
    expect(card()?.querySelector('p')?.textContent).toBe(words);
});

test('the card goes when somebody comes, and stays away when they leave again', async () => {
    const { update } = await call([ANNA]);
    expect(card()).not.toBeNull();
    await update([ANNA, TOM]);
    expect(card()).toBeNull();
    await update([ANNA]);
    expect(card()).toBeNull();
});

test('a guest who is left alone in a call gets no card, and removes nobody', async () => {
    const guest = inCall('Anna', { kind: 'guest' });
    const { update } = await call([guest]);
    expect(card()).toBeNull();
    await update([guest, TOM]);
    expect(named('More actions for Tom')).toBeNull();
});

test('a knock and a notice are said in a region that was there before them', async () => {
    const { update } = await call([ANNA]);
    const region = document.querySelector('[aria-live="polite"]');
    expect(region?.textContent).toBe('');
    await update([ANNA], { knocks: [VERA] });
    expect(region?.textContent).toContain('Vera wants to join.');
});

test('Let in waits for its answer, and the call asks again after it', async () => {
    const { ask } = await call([ANNA], { knocks: [VERA] });
    const letIn = button('Let in');
    await click(letIn);
    expect(sent).toEqual([{ meetingId: 'weekly', identity: 'vera', answer: 'let-in' }]);
    await waitUntil(() => letIn?.getAttribute('aria-busy') === 'true', 'the spinner');
    expect(button('Refuse')?.disabled).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    await act(async () => reply());
    await waitUntil(() => button('Let in')?.getAttribute('aria-busy') === null, 'the button to be free');
    expect(ask).toHaveBeenCalledTimes(1);
});

test('the question before a removal keeps the name while it closes', async () => {
    const letGo = holdClosingDialogs();
    try {
        await call([ANNA, TOM]);
        const menu = named('More actions for Tom');
        if (!menu) throw new Error('Tom has no menu');
        await pressTrigger(menu);
        await click(document.querySelector<HTMLElement>('[role="menuitem"]'));
        await click(button('Remove'));
        await act(async () => reply());
        expect(sent).toEqual([{ meetingId: 'weekly', identity: 'Tom' }]);
        expect(closingDialog()?.textContent).toContain('Remove Tom from the call?');
    } finally {
        letGo();
    }
});

test('More lists the devices, checks the one in use, and remembers a pick', async () => {
    const device = (kind: MediaDeviceKind, id: string) => ({ kind, deviceId: id, label: `The ${id}` });
    const { mediaDevices } = navigator;
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
            ...mediaDevices,
            enumerateDevices: async () => [device('audioinput', 'headset'), device('audioinput', 'desk mic')],
        },
    });
    localStorage.setItem('eigen-call-devices', '{"audioinput":"desk mic"}');
    await call([ANNA]);
    const checked = () => document.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent;
    const more = named('More');
    if (!more) throw new Error('no More');
    await pressTrigger(more);
    expect(checked()).toBe('The desk mic');
    await click(document.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="false"]'));
    expect(localStorage.getItem('eigen-call-devices')).toBe('{"audioinput":"headset"}');
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: mediaDevices });
});

test("leaving the call closes Float's window", async () => {
    const floating = new Window();
    const close = mock(() => {});
    Object.defineProperty(window, 'documentPictureInPicture', {
        configurable: true,
        value: { requestWindow: async () => ({ document: floating.document, addEventListener: () => {}, close }) },
    });
    const { unmount } = await call([ANNA]);
    const more = named('More');
    if (!more) throw new Error('no More');
    await pressTrigger(more);
    const row = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((r) =>
        r.textContent?.includes('Float above'),
    );
    await click(row);
    expect(text()).toContain('The call floats in a small window.');
    expect(close).not.toHaveBeenCalled();
    await unmount();
    expect(close).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(window, 'documentPictureInPicture');
});
