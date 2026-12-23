// What a browser keeps for someone in a call: a visitor's random key and the name they typed, the pass that lets a
// person back in after they were let in, and the devices they picked last.

import type { MeetingRef } from '@workspace/lib/types/call';
import { meetingKey } from '@workspace/lib/types/call';

const VISITOR_KEY = 'eigen-call-visitor';
const DEVICES_KEY = 'eigen-call-devices';

export type Visitor = { key: string; name: string };
export type Devices = { audioinput?: string; videoinput?: string; audiooutput?: string };

export function readVisitor(): Visitor | null {
    const stored = localStorage.getItem(VISITOR_KEY);
    return stored ? JSON.parse(stored) : null;
}

export function saveVisitor(name: string): Visitor {
    const visitor = { key: readVisitor()?.key ?? crypto.randomUUID(), name };
    localStorage.setItem(VISITOR_KEY, JSON.stringify(visitor));
    return visitor;
}

export function readPass(meeting: MeetingRef): string | undefined {
    return sessionStorage.getItem(passKey(meeting)) ?? undefined;
}

export function savePass(meeting: MeetingRef, pass: string | undefined): void {
    if (pass) sessionStorage.setItem(passKey(meeting), pass);
    else sessionStorage.removeItem(passKey(meeting));
}

export function readDevices(): Devices {
    return JSON.parse(localStorage.getItem(DEVICES_KEY) ?? '{}');
}

export function saveDevice(kind: MediaDeviceKind, id: string): void {
    localStorage.setItem(DEVICES_KEY, JSON.stringify({ ...readDevices(), [kind]: id }));
}

function passKey(meeting: MeetingRef): string {
    return `eigen-call-pass:${meetingKey(meeting)}`;
}
