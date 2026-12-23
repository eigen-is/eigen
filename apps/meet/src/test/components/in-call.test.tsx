// The call itself: the card of a meeting nobody else came to yet, what a screen reader is told, letting someone in,
// removing someone, the devices under More, what Share offers, that the people never dock on a phone, and that Float's
// window goes with the call.

import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { CallAnswer, CallKnock } from '@workspace/lib/types/call';
import { closingDialog, holdClosingDialogs } from '@workspace/ui/test/closing-dialog';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, menuRows } from '@workspace/ui/test/menu-rows';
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
const { LayoutContext, useLayout } = await import('@workspace/ui/components/layout/app/layout-context');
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

const { mediaDevices } = navigator;
const giveDevices = (more: object) =>
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { ...mediaDevices, ...more } });

beforeEach(() => {
    sent.length = 0;
});
afterEach(() => {
    giveDevices({});
    Reflect.deleteProperty(window, 'documentPictureInPicture');
});

async function call(people: PersonInCall[], change: Partial<ComeIn> = {}) {
    const session = new CallSession(MEETING, true);
    const ask = mock(async () => {});
    Object.assign(session, { ask });
    let show = (_people: PersonInCall[], _change?: Partial<ComeIn>, _isMobile?: boolean) => {};
    function Page() {
        const [now, setNow] = useState({ people, change, isMobile: false });
        show = (nextPeople, nextChange = {}, isMobile = false) =>
            setNow({ people: nextPeople, change: nextChange, isMobile });
        const snapshot = { ...session.getSnapshot(), phase: 'in-call' as const, people: now.people };
        return (
            <LayoutContext value={{ ...useLayout(), isMobile: now.isMobile }}>
                <InCall meeting={MEETING} session={session} call={snapshot} answer={{ ...COME_IN, ...now.change }} />
            </LayoutContext>
        );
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
const openMenu = async (label: string) => {
    const trigger = named(label);
    if (!trigger) throw new Error(`no ${label}`);
    await pressTrigger(trigger);
};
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
        await openMenu('More actions for Tom');
        await clickRow('Remove from call');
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
    giveDevices({
        enumerateDevices: async () => [device('audioinput', 'headset'), device('audioinput', 'desk mic')],
    });
    localStorage.setItem('eigen-call-devices', '{"audioinput":"desk mic"}');
    await call([ANNA]);
    await openMenu('More');
    expect(document.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe('The desk mic');
    await clickRow('The headset');
    expect(localStorage.getItem('eigen-call-devices')).toBe('{"audioinput":"headset"}');
});

const SHOWING: ComeIn['showing'] = {
    ownerId: 'anna',
    mountId: 'default',
    pathId: 'plan',
    type: 'doc',
    by: 'Tom',
    name: 'Plan',
};

test('Share offers the screen only where the browser can share it, and goes when it is left with nothing', async () => {
    const { unmount } = await call([ANNA]);
    await openMenu('Share');
    expect(menuRows()).toEqual(['Share a document']);
    await unmount();
    const guest = await call([inCall('Anna', { kind: 'guest' })]);
    expect(named('Share')).toBeNull();
    await guest.unmount();
    giveDevices({ getDisplayMedia: async () => {} });
    await call([ANNA]);
    await openMenu('Share');
    expect(menuRows()).toEqual(['Share a document', 'Share your screen']);
});

test('the people beside a document float again on a phone, which offers no sidebar', async () => {
    const { update } = await call([ANNA, TOM], { showing: SHOWING });
    await openMenu('More');
    await clickRow('People in the sidebar');
    expect(named('Float')).not.toBeNull();
    await update([ANNA, TOM], { showing: SHOWING }, true);
    expect(named('Float')).toBeNull();
    expect(named('Hide')).not.toBeNull();
    expect(named('Move to the sidebar')).toBeNull();
    await openMenu('More');
    expect(menuRows()).toEqual(['Back to the people', 'Copy link']);
});

test.each([
    ['a computer docks', false],
    ['a phone does not dock', true],
])('%s the people that are dropped at an edge', async (_what, isMobile) => {
    const { update } = await call([ANNA, TOM], { showing: SHOWING });
    await update([ANNA, TOM], { showing: SHOWING }, isMobile);
    // Nothing is laid out here, so every point is at the edge.
    const panel = document.querySelector('aside[aria-label="People"]');
    const pointer = (type: string, clientX = 0) =>
        new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX });
    await act(async () => panel?.dispatchEvent(pointer('pointerdown')));
    for (const type of ['pointermove', 'pointerup']) await act(async () => document.dispatchEvent(pointer(type, -20)));
    expect(named('Float') !== null).toBe(!isMobile);
});

test("leaving the call closes Float's window", async () => {
    const floating = new Window();
    const close = mock(() => {});
    Object.defineProperty(window, 'documentPictureInPicture', {
        configurable: true,
        value: { requestWindow: async () => ({ document: floating.document, addEventListener: () => {}, close }) },
    });
    const { unmount } = await call([ANNA]);
    await openMenu('More');
    await clickRow('Float above other programs');
    expect(text()).toContain('The call floats in a small window.');
    expect(close).not.toHaveBeenCalled();
    await unmount();
    expect(close).toHaveBeenCalledTimes(1);
});
