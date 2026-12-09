import { expect, test } from 'bun:test';
import type { Found, Mailbox } from '../mail';
import { compare, deleted, flagged, markerOf, moved, newMailbox, sent, unsureMarks } from '../mail';

function boxes(): Mailbox[] {
    return [newMailbox(0), newMailbox(1), newMailbox(2)];
}
const found = (marker: string, folder: string, read = false, flag = false): Found => ({
    marker,
    folder,
    read,
    flagged: flag,
});

test('a marker sits in the subject', () => {
    expect(markerOf('[soak] soak-u3-57')).toBe('soak-u3-57');
    expect(markerOf('Re: [soak] soak-u12-1')).toBe('soak-u12-1');
    expect(markerOf('[canary] cnry0a1b2c3d4e5f6a7b')).toBe('cnry0a1b2c3d4e5f6a7b');
    expect(markerOf('Welcome to Eigen')).toBeUndefined();
});

test('a send puts the marker in the sender Sent and in each recipient INBOX, unread', () => {
    const b = boxes();
    sent(b, 0, [1, 2], 'soak-u0-1');
    expect(b[0].marks['soak-u0-1']).toEqual({ folder: 'Sent', read: true, flagged: false });
    expect(b[1].marks['soak-u0-1']).toEqual({ folder: 'INBOX', read: false, flagged: false });
    expect(b[2].marks['soak-u0-1'].folder).toBe('INBOX');
    expect(compare(b[1], [found('soak-u0-1', 'INBOX')])).toEqual([]);
    expect(compare(b[0], [found('soak-u0-1', 'Sent')])).toEqual([]);
});

test('moves, flags and deletes change only what did not fail', () => {
    const b = boxes();
    sent(b, 0, [1], 'm1');
    sent(b, 0, [1], 'm2');
    moved(b[1], ['m1', 'm2'], 'Archive', ['m2']);
    flagged(b[1], ['m1'], { flagged: true }, []);
    flagged(b[1], ['m2'], { read: true }, []);
    expect(compare(b[1], [found('m1', 'Archive', false, true), found('m2', 'INBOX', true, false)])).toEqual([]);
    moved(b[1], ['m1'], 'Trash', []);
    deleted(b[1], ['m1'], []);
    expect(compare(b[1], [found('m2', 'INBOX', true)])).toEqual([]);
});

test('compare names a missing marker, one in the wrong folder, in two folders, of wrong flags, unknown or not gone', () => {
    const b = boxes();
    for (const m of ['a', 'b', 'c', 'd', 'e']) sent(b, 0, [1], m);
    moved(b[1], ['e'], 'Trash', []);
    deleted(b[1], ['e'], []);
    const problems = compare(b[1], [
        found('b', 'Trash'),
        found('c', 'INBOX'),
        found('c', 'Archive'),
        found('d', 'INBOX', true),
        found('e', 'Trash'),
        found('zz', 'INBOX'),
    ]);
    expect(problems.map((p) => [p.what, p.detail])).toEqual([
        ['mail markers', 'u1 a believed in INBOX, missing'],
        ['mail markers', 'u1 b in Trash, believed in INBOX'],
        ['mail markers', 'u1 c in two folders: INBOX, Archive'],
        ['mail markers', 'u1 d in INBOX read true flagged false, believed read false flagged false'],
        ['mail markers', 'u1 e believed deleted for good, in Trash'],
        ['mail markers', 'u1 zz in INBOX, never believed'],
    ]);
});

test('Sent is compared by presence alone', () => {
    const b = boxes();
    sent(b, 0, [1], 'a');
    expect(compare(b[0], [found('a', 'Sent', false, true)])).toEqual([]);
});

test('an uncertain marker may be anywhere or gone, but never in two folders', () => {
    const b = boxes();
    sent(b, 0, [1], 'a');
    sent(b, 0, [1], 'b');
    unsureMarks(b[1], ['a', 'b']);
    const problems = compare(b[1], [found('a', 'Drafts'), found('b', 'INBOX'), found('b', 'Trash')]);
    expect(problems.map((p) => [p.what, p.tolerated])).toEqual([
        ['uncertain', true],
        ['mail markers', false],
        ['uncertain', true],
    ]);
});
