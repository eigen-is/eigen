import { expect, test } from 'bun:test';
import { isTolerated } from '../lib';
import type { Found, Mailbox } from '../mail-beliefs';
import { compareMail, flagged, mailMarkerOf, moved, newMailbox, sent, unsureMarks } from '../mail-beliefs';

// As an IMAP move racing a flag change in Eigen leaves them.
function raced(box: Mailbox, markers: readonly string[]): void {
    unsureMarks(box, markers);
    for (const marker of markers) box.marks[marker].raced = true;
}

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
    expect(mailMarkerOf('[soak] soak-u3-57')).toBe('soak-u3-57');
    expect(mailMarkerOf('Re: [soak] soak-u12-1')).toBe('soak-u12-1');
    expect(mailMarkerOf('[canary] cnry0a1b2c3d4e5f6a7b')).toBe('cnry0a1b2c3d4e5f6a7b');
    expect(mailMarkerOf('Welcome to Eigen')).toBeUndefined();
});

test('a send puts the marker in the sender Sent and in each recipient INBOX, unread', () => {
    const b = boxes();
    sent(b, 0, [1, 2], 'soak-u0-1');
    expect(b[0].marks['soak-u0-1']).toEqual({ folder: 'Sent', read: true, flagged: false });
    expect(b[1].marks['soak-u0-1']).toEqual({ folder: 'INBOX', read: false, flagged: false });
    expect(b[2].marks['soak-u0-1'].folder).toBe('INBOX');
    expect(compareMail(b[1], [found('soak-u0-1', 'INBOX')])).toEqual([]);
    expect(compareMail(b[0], [found('soak-u0-1', 'Sent')])).toEqual([]);
});

test('moves, flags and deletes change what they name', () => {
    const b = boxes();
    sent(b, 0, [1], 'm1');
    sent(b, 0, [1], 'm2');
    moved(b[1], ['m1'], 'Archive');
    flagged(b[1], ['m1'], { flagged: true });
    flagged(b[1], ['m2'], { read: true });
    expect(compareMail(b[1], [found('m1', 'Archive', false, true), found('m2', 'INBOX', true, false)])).toEqual([]);
    moved(b[1], ['m1'], 'Trash');
    moved(b[1], ['m1'], 'gone');
    expect(compareMail(b[1], [found('m2', 'INBOX', true)])).toEqual([]);
});

test('compare names a missing marker, one in the wrong folder, in two folders, of wrong flags, unknown or not gone', () => {
    const b = boxes();
    for (const m of ['a', 'b', 'c', 'd', 'e']) sent(b, 0, [1], m);
    moved(b[1], ['e'], 'gone');
    const problems = compareMail(b[1], [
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
    expect(compareMail(b[0], [found('a', 'Sent', false, true)])).toEqual([]);
});

test('an uncertain marker may be in any one folder, but never in two', () => {
    const b = boxes();
    sent(b, 0, [1], 'a');
    sent(b, 0, [1], 'b');
    unsureMarks(b[1], ['a', 'b']);
    const problems = compareMail(b[1], [found('a', 'Drafts'), found('b', 'INBOX'), found('b', 'Trash')]);
    expect(problems.map((p) => p.what)).toEqual(['uncertain', 'mail markers', 'uncertain']);
});

test('only an uncertain send or delete for good may leave a marker nowhere', () => {
    const b = boxes();
    sent(b, 0, [1], 'a');
    sent(b, 0, [1], 'b');
    unsureMarks(b[1], ['a']);
    unsureMarks(b[1], ['b'], true);
    const problems = compareMail(b[1], []);
    expect(problems.map((p) => p.what)).toEqual(['uncertain', 'mail markers', 'uncertain']);
});

test('a message an IMAP move raced with a flag change may sit in either folder, and in two only by name', () => {
    const b = boxes();
    for (const m of ['a', 'b', 'c']) sent(b, null, [1], m);
    raced(b[1], ['a', 'b']);
    const problems = compareMail(b[1], [
        found('a', 'Archive', false, true),
        found('b', 'INBOX'),
        found('b', 'Archive'),
        found('c', 'INBOX'),
        found('c', 'Archive'),
    ]);
    expect(problems.map((p) => [p.what, p.detail])).toEqual([
        ['uncertain', 'u1 mail a'],
        ['DOVECOT_TWO_FOLDERS', 'u1 b in two folders: INBOX, Archive'],
        ['uncertain', 'u1 mail b'],
        ['mail markers', 'u1 c in two folders: INBOX, Archive'],
    ]);
    expect(problems.filter(isTolerated).map((p) => p.what)).toEqual(['uncertain', 'DOVECOT_TWO_FOLDERS', 'uncertain']);
});

test('a raced message still has to be somewhere', () => {
    const b = boxes();
    sent(b, null, [1], 'a');
    raced(b[1], ['a']);
    expect(compareMail(b[1], []).map((p) => p.detail)).toEqual([
        'u1 mail a',
        'u1 a uncertain but not gone for good, missing',
    ]);
});
