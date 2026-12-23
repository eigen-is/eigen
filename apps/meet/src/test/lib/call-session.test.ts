// A call page asks the API on a clock and acts on each answer. Until the person clicks it only looks, which must leave
// a call in another tab alone. After that it joins as soon as it may, and stays until it is told otherwise.

import { afterEach, expect, jest, spyOn, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { CallAnswer } from '@workspace/lib/types/call';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import {
    blocked,
    COME_IN,
    gate,
    installCallDoubles,
    isLocked,
    MEETING,
    nthQuestion,
    questions,
    ready,
    rooms,
    tracks,
    world,
} from '../call-doubles';

installHappyDom();
await installCallDoubles();

const { CallSession } = await import('../../lib/call-session');
const { markInstant } = await import('../../lib/visitor');
const { DisconnectReason, RoomEvent } = await import('livekit-client');

const stops: (() => void)[] = [];
afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    jest.useRealTimers();
});

function open(meeting = MEETING) {
    const session = new CallSession(meeting, true);
    stops.push(session.start());
    const reaches = (phase: string) => waitUntil(() => session.getSnapshot().phase === phase, phase);
    return { session, reaches };
}

async function looking(answer: CallAnswer) {
    const page = open();
    (await nthQuestion(1)).answer(answer);
    await page.reaches(answer.status);
    return page;
}

async function inCall() {
    const page = await looking(ready());
    void page.session.join();
    (await nthQuestion(2)).answer(COME_IN);
    await page.reaches('in-call');
    const [room] = rooms;
    if (!room) throw new Error('No room');
    await waitUntil(() => room.published.length === onCount(page.session), 'what is on in the call');
    return { ...page, room };
}

type Session = Awaited<ReturnType<typeof looking>>['session'];
const isOn = (session: Session) => {
    const { microphone, camera } = session.getSnapshot();
    return { microphone: microphone.on, camera: camera.on };
};
const onCount = (session: Session) => Object.values(isOn(session)).filter(Boolean).length;
// What the others see of the person: one line for each thing they published.
const seen = (room: (typeof rooms)[number]) =>
    room.published.map(({ track, muted }) => `${track.source} ${muted ? 'off' : 'on'}`).sort();
const stopCounts = () => tracks.map(({ stops }) => stops);
// The doubles answer within a turn of the event loop each, and no work here takes more than a few of them.
async function settled(): Promise<void> {
    for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve));
}

test('looking takes no lock and no place, and looks again after five seconds', async () => {
    jest.useFakeTimers();
    open();
    questions[0]?.answer(ready(['Tom']));
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    jest.advanceTimersByTime(4999);
    expect(questions).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(questions.map(({ asked }) => asked.join)).toEqual([false, false]);
    expect(questions.map(({ asked }) => asked.knock)).toEqual([false, false]);
    expect(isLocked()).toBe(false);
});

test('a call that has not started is asked about every 15 seconds, and given up after an hour', async () => {
    jest.useFakeTimers();
    const { session } = open();
    const early = async () => {
        questions.at(-1)?.answer({ status: 'not-started' });
        for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    };
    const pass = async (minutes: number) => {
        for (let quarter = 0; quarter < minutes * 4; quarter++) {
            jest.advanceTimersByTime(15_000);
            await early();
        }
    };
    await early();
    jest.advanceTimersByTime(14_999);
    expect(questions).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(questions).toHaveLength(2);
    await early();
    expect(session.getSnapshot().waitsLong).toBe(false);
    await pass(5);
    expect(session.getSnapshot()).toMatchObject({ phase: 'not-started', waitsLong: true });
    expect(tracks.map(({ live }) => live)).toEqual([true, true]);

    await pass(55);
    expect(session.getSnapshot().phase).toBe('never-started');
    expect(tracks.map(({ live }) => live)).toEqual([false, false]);
    const asked = questions.length;
    jest.advanceTimersByTime(60_000);
    expect(questions).toHaveLength(asked);
});

test('a page the browser brings back as it kept it looks again, with its devices on', async () => {
    const { session } = await looking(ready());
    await waitUntil(() => tracks.length === 2, 'the preview');
    window.dispatchEvent(new Event('pagehide'));
    await waitUntil(() => tracks.every(({ live }) => !live), 'the devices to stop');
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect((await nthQuestion(2)).asked.join).toBe(false);
    await waitUntil(() => tracks.length === 4, 'the preview again');
    expect(session.getSnapshot().camera.track?.mediaStreamTrack.id).toBe(tracks[3]?.mediaStreamTrack.id);
});

test('opening the page of a call that goes on in another tab leaves that call alone until the click', async () => {
    const first = await inCall();
    const second = open();
    (await nthQuestion(3)).answer(ready([], true));
    await second.reaches('ready');
    expect(first.session.getSnapshot().phase).toBe('in-call');

    void second.session.join();
    await first.reaches('moved');
    (await nthQuestion(4)).answer(COME_IN);
    await second.reaches('in-call');
    expect(first.room.state).toBe('disconnected');
});

test('a click joins, and a look that was still on its way changes nothing', async () => {
    const { session, reaches } = await looking(ready());
    void session.ask();
    const look = await nthQuestion(2);
    void session.join();
    look.answer(ready(['Tom']));
    const joining = await nthQuestion(3);
    expect(session.getSnapshot()).toMatchObject({ wantsIn: true, ready: { call: { people: [] } } });
    expect(joining.asked).toMatchObject({ join: true, knock: true });
    expect(isLocked()).toBe(true);
    joining.answer(COME_IN);
    await reaches('in-call');
});

test('being let in after a knock joins at once', async () => {
    const { session, reaches } = await looking({ status: 'ask-first' });
    void session.join();
    (await nthQuestion(2)).answer({ status: 'waiting' });
    await reaches('waiting');
    void session.ask();
    const next = await nthQuestion(3);
    expect(next.asked.join).toBe(true);
    next.answer(COME_IN);
    await reaches('in-call');
});

test('someone who was refused keeps no lock, so another call can be joined', async () => {
    const { session, reaches } = await looking({ status: 'ask-first' });
    void session.join();
    (await nthQuestion(2)).answer({ status: 'refused' });
    await reaches('refused');
    await waitUntil(() => !isLocked(), 'the lock to go');
});

test('an instant meeting is joined without a click, once', async () => {
    markInstant(MEETING);
    const { session } = open();
    expect((await nthQuestion(1)).asked.join).toBe(true);
    expect(session.getSnapshot().lobby).toBe(false);
    questions[0]?.answer(COME_IN);
    await waitUntil(() => rooms[0]?.published.length === 2, 'both devices');

    // The same page loaded again.
    open();
    expect((await nthQuestion(2)).asked.join).toBe(false);
});

test('the call takes over the devices of "Ready to join?", and leaving stops them once', async () => {
    const { session, room } = await inCall();
    expect(seen(room)).toEqual(['camera on', 'microphone on']);
    expect(stopCounts()).toEqual([0, 0]);
    await session.leave();
    await settled();
    expect(stopCounts()).toEqual([1, 1]);
    expect(tracks.some((track) => track.live)).toBe(false);
});

test('the devices stay on when others are in the call already', async () => {
    world.others = 1;
    const { room } = await inCall();
    expect(seen(room)).toEqual(['camera on', 'microphone on']);
    expect(stopCounts()).toEqual([0, 0]);
});

test('a device that was off or blocked before the click stays off in the call', async () => {
    blocked.add('camera');
    const { session, reaches } = await looking(ready());
    await waitUntil(() => session.getSnapshot().camera.problem !== undefined, 'the refusal');
    session.microphone.toggle();
    void session.join();
    (await nthQuestion(2)).answer(COME_IN);
    await reaches('in-call');
    await settled();
    expect(isOn(session)).toEqual({ microphone: false, camera: false });
    expect(rooms[0]?.published).toHaveLength(0);
});

test('a call server out of reach is told on "Ready to join?", and tried again with the devices as set', async () => {
    const complaint = spyOn(console, 'error').mockImplementation(() => {});
    world.unreachable = true;
    const { session } = await looking(ready());
    await waitUntil(() => tracks.length === 2, 'the preview');
    jest.useFakeTimers();
    void session.join();
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    questions[1]?.answer(COME_IN);
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
    expect(session.getSnapshot()).toMatchObject({ phase: 'connecting', lobby: true, wantsIn: true });
    expect(session.getSnapshot().problem).toContain("Can't reach the call server");
    expect(tracks.map(({ live }) => live)).toEqual([true, true]);
    expect(questions).toHaveLength(2);

    session.camera.toggle();
    world.unreachable = false;
    jest.advanceTimersByTime(5000);
    jest.useRealTimers();
    (await nthQuestion(3)).answer(COME_IN);
    await waitUntil(() => rooms[1]?.published.length === 1, 'the microphone in the call');
    expect(seen(rooms[1] ?? rooms[0])).toEqual(['microphone on']);
    expect(session.getSnapshot()).toMatchObject({ phase: 'in-call', problem: undefined });
    complaint.mockRestore();
});

test('what is turned off while the connection is made again shows at once and stays off', async () => {
    const { session, reaches, room } = await inCall();
    room.drop();
    expect(session.getSnapshot().phase).toBe('reconnecting');
    session.microphone.toggle();
    session.camera.toggle();
    expect(session.getSnapshot().people.map(({ muted }) => muted)).toEqual([true]);
    expect(isOn(session)).toEqual({ microphone: false, camera: false });
    (await nthQuestion(3)).answer(COME_IN);
    await reaches('in-call');
    await settled();
    expect(isOn(session)).toEqual({ microphone: false, camera: false });
    expect(seen(rooms[1] ?? room)).toEqual([]);
    expect(stopCounts()).toEqual([1, 1]);
});

test('what is turned off while LiveKit itself reconnects stays off, and comes back on one click', async () => {
    const { session, reaches, room } = await inCall();
    room.reconnecting();
    session.camera.toggle();
    expect(isOn(session)).toEqual({ microphone: true, camera: false });
    room.reconnected();
    await reaches('in-call');
    await waitUntil(() => seen(room).includes('camera off'), 'the camera to go off');
    expect(tracks.map(({ source, live }) => [source, live])).toContainEqual(['camera', false]);
    session.camera.toggle();
    await waitUntil(() => seen(room).includes('camera on'), 'the camera to come back');
    expect(seen(room)).toEqual(['camera on', 'microphone on']);
    expect(tracks).toHaveLength(2);
});

test('toggling while a device is still on its way into the call publishes it once, as the person left it', async () => {
    const { session } = await looking(ready());
    await waitUntil(() => tracks.length === 2, 'the preview');
    world.publishing = gate();
    void session.join();
    (await nthQuestion(2)).answer(COME_IN);
    await waitUntil(() => session.getSnapshot().phase === 'in-call', 'the call');
    await settled();
    session.microphone.toggle();
    session.camera.toggle();
    session.camera.toggle();
    // Nobody hears it, though LiveKit doesn't know yet that it is off.
    expect(tracks.find(({ source }) => source === 'microphone')?.mediaStreamTrack.enabled).toBe(false);
    world.publishing.open();
    const [room] = rooms;
    if (!room) throw new Error('No room');
    await waitUntil(() => room.published.length === 2, 'both devices');
    await settled();
    expect(seen(room)).toEqual(['camera on', 'microphone off']);
    expect(isOn(session)).toEqual({ microphone: false, camera: true });
    expect(tracks).toHaveLength(2);
});

test('a publish that a dropped connection cut short is done again, and is no problem of the device', async () => {
    const { session, reaches } = await looking(ready());
    world.publishing = gate();
    void session.join();
    (await nthQuestion(2)).answer(COME_IN);
    await reaches('in-call');
    await settled();
    const [room] = rooms;
    room?.reconnecting();
    world.publishing.open();
    await settled();
    room?.reconnected();
    await waitUntil(() => room?.published.length === 2, 'both devices');
    expect(session.getSnapshot().microphone).toMatchObject({ on: true, problem: undefined });
});

test('toggling while the browser still asks for a permission asks once, and the last click counts', async () => {
    world.permission = gate();
    const { session, reaches } = await looking(ready());
    void session.join();
    (await nthQuestion(2)).answer(COME_IN);
    await reaches('in-call');
    session.microphone.toggle();
    expect(isOn(session)).toEqual({ microphone: false, camera: true });
    session.camera.toggle();
    session.camera.toggle();
    world.permission.open();
    const [room] = rooms;
    await waitUntil(() => room?.published.length === 1, 'the camera');
    await settled();
    expect(room && seen(room)).toEqual(['camera on']);
    expect(tracks.map(({ source, stops }) => `${source} ${stops}`).sort()).toEqual(['camera 0', 'microphone 1']);
});

test('leaving while the browser still asks for a permission turns nothing on', async () => {
    world.permission = gate();
    const { session, reaches } = await looking(ready());
    void session.join();
    (await nthQuestion(2)).answer(COME_IN);
    await reaches('in-call');
    await session.leave();
    world.permission.open();
    await waitUntil(() => tracks.length === 2, 'the late answer');
    await settled();
    expect(stopCounts()).toEqual([1, 1]);
});

test('with five others in the call a visitor starts muted, which nobody told them before', async () => {
    world.others = 5;
    const { session, reaches } = await looking({ status: 'ready', alreadyIn: false });
    void session.join();
    (await nthQuestion(2)).answer(COME_IN);
    await reaches('in-call');
    const [room] = rooms;
    await waitUntil(() => room?.published.length === 1, 'the camera');
    await settled();
    expect(room && seen(room)).toEqual(['camera on']);
    expect(isOn(session)).toEqual({ microphone: false, camera: true });
});

test('a full call mutes nobody who chose to speak, nor anyone whose connection comes back', async () => {
    const { session, reaches, room } = await inCall();
    world.others = 5;
    room.drop();
    (await nthQuestion(3)).answer(COME_IN);
    await reaches('in-call');
    await waitUntil(() => rooms[1]?.published.length === 2, 'both devices back');
    expect(isOn(session).microphone).toBe(true);

    await session.leave();
    session.microphone.toggle();
    session.microphone.toggle();
    void session.join();
    (await nthQuestion(4)).answer(COME_IN);
    await waitUntil(() => rooms[2]?.published.length === 2, 'both devices again');
    expect(isOn(session).microphone).toBe(true);
});

test('Rejoin opens the devices again as the person had them, and joins with those', async () => {
    const { session, reaches, room } = await inCall();
    session.camera.toggle();
    await waitUntil(() => seen(room).includes('camera off'), 'the camera to go off');
    await session.leave();
    void session.look();
    (await nthQuestion(3)).answer(ready());
    await reaches('ready');
    await waitUntil(() => session.getSnapshot().microphone.track !== undefined, 'the microphone');
    expect(isOn(session)).toEqual({ microphone: true, camera: false });
    void session.join();
    (await nthQuestion(4)).answer(COME_IN);
    await waitUntil(() => rooms[1]?.published.length === 1, 'the microphone in the call');
    expect(isOn(session)).toEqual({ microphone: true, camera: false });
    expect(stopCounts()).toEqual([1, 1, 0]);
});

test('a call that sends the person back to "Ready to join?" previews the devices again', async () => {
    const { session, reaches } = await inCall();
    void session.ask();
    (await nthQuestion(3)).answer(ready());
    await reaches('ready');
    await waitUntil(() => tracks.length === 4, 'the preview');
    session.microphone.toggle();
    await settled();
    expect(session.getSnapshot().camera.track?.mediaStreamTrack.id).toBe(tracks[3]?.mediaStreamTrack.id);
    expect(tracks.filter(({ live }) => live).map(({ source }) => source)).toEqual(['camera']);
});

test('another device is used and remembered, before the call and in it', async () => {
    const { session, reaches } = await looking(ready());
    await waitUntil(() => tracks.length === 2, 'the preview');
    session.pickDevice('videoinput', 'webcam');
    const camera = tracks.find(({ source }) => source === 'camera');
    await waitUntil(() => camera?.deviceId === 'webcam' && camera.live, 'the webcam');
    void session.join();
    (await nthQuestion(2)).answer(COME_IN);
    await reaches('in-call');
    session.pickDevice('audioinput', 'headset');
    const microphone = tracks.find(({ source }) => source === 'microphone');
    await waitUntil(() => microphone?.deviceId === 'headset' && microphone.live, 'the headset');
    expect(rooms[0] && seen(rooms[0])).toEqual(['camera on', 'microphone on']);
    expect(tracks).toHaveLength(2);

    await session.leave();
    void session.look();
    await waitUntil(() => tracks.length === 4, 'the devices again');
    expect(tracks.slice(2).map(({ deviceId }) => deviceId)).toEqual(['headset', 'webcam']);
});

test('a picked device that fails says so and is off for everyone, and another click tries it again', async () => {
    const { session, room } = await inCall();
    blocked.add('camera');
    session.pickDevice('videoinput', 'broken');
    await waitUntil(() => seen(room).includes('camera off'), 'the camera to go off');
    expect(session.getSnapshot().camera).toMatchObject({
        on: false,
        problem: 'Your browser blocks the camera for this page.',
    });
    blocked.clear();
    session.camera.toggle();
    await waitUntil(() => seen(room).includes('camera on'), 'the camera to come back');
    expect(session.getSnapshot().camera.problem).toBeUndefined();
});

test('a device that LiveKit muted because it is gone reads as off', async () => {
    const { session, room } = await inCall();
    await tracks.find(({ source }) => source === 'microphone')?.mute();
    expect(isOn(session).microphone).toBe(false);
    session.microphone.toggle();
    await waitUntil(() => seen(room).includes('microphone on'), 'the microphone to come back');
});

test.each<CallAnswer['status'] & ('ended' | 'refused' | 'sign-in')>(['ended', 'refused', 'sign-in'])(
    'the answer %s stops both devices once',
    async (status) => {
        const { session, reaches } = await inCall();
        void session.ask();
        (await nthQuestion(3)).answer({ status });
        await reaches(status);
        await settled();
        expect(stopCounts()).toEqual([1, 1]);
    },
);

test('opening the call somewhere else stops the devices here once', async () => {
    const { session, room } = await inCall();
    room.drop(DisconnectReason.DUPLICATE_IDENTITY);
    await settled();
    expect(session.getSnapshot().phase).toBe('moved');
    expect(stopCounts()).toEqual([1, 1]);
});

test('leaving while a question is on its way asks no other, which would take a place in the call again', async () => {
    const { session, room } = await inCall();
    void session.ask();
    // Somebody knocks meanwhile, so one more question is due after this one.
    room.emit(RoomEvent.DataReceived, new Uint8Array(), undefined);
    const last = await nthQuestion(3);
    await session.leave();
    last.answer(COME_IN);
    await waitUntil(() => room.state === 'disconnected', 'the room to close');
    await settled();

    expect(session.getSnapshot().phase).toBe('left');
    expect(questions).toHaveLength(3);
    expect(rooms).toHaveLength(1);
});

test('a failed question keeps the call going', async () => {
    const { session, room } = await inCall();
    const asked = session.ask();
    (await nthQuestion(3)).fail();
    await asked;
    expect(session.getSnapshot().phase).toBe('in-call');
    expect(room.state).toBe('connected');
});

test('someone who may no longer be in the call is told that it is over, and is not asked to knock', async () => {
    const { session, reaches, room } = await inCall();
    void session.ask();
    room.drop(DisconnectReason.PARTICIPANT_REMOVED);
    (await nthQuestion(3)).answer({ status: 'ended' });
    await reaches('ended');
    expect(questions).toHaveLength(3);
});

test('a second call asks before it takes the place of the first, which then reads as left', async () => {
    const first = await inCall();
    const second = open({ ownerId: 'anna', meetingId: 'other' });
    (await nthQuestion(3)).answer(ready());
    await second.reaches('ready');
    void second.session.join();
    await second.reaches('busy');
    expect(questions).toHaveLength(3);

    void second.session.join({ leaveOther: true });
    await first.reaches('left');
    expect((await nthQuestion(4)).asked.join).toBe(true);
});
