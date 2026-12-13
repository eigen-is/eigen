import { expect, test } from 'bun:test';
import { appendCommand, appendedUid, lineReader, movedUids, quoted } from '../imap';

test('a quoted string escapes its quotes and backslashes', () => {
    expect(quoted('soak0@eigen.test')).toBe('"soak0@eigen.test"');
    expect(quoted('pa"ss\\word')).toBe('"pa\\"ss\\\\word"');
});

test('an APPEND carries its message as a LITERAL+ of its byte length', () => {
    const message = 'Subject: [soak] soak-u1-7\r\n\r\nHé\r\n';
    expect(appendCommand('a3', 'INBOX', message)).toBe(`a3 APPEND "INBOX" {34+}\r\n${message}\r\n`);
});

test('the greeting, then each command, settles on its own lines, even split across chunks', async () => {
    const reader = lineReader();
    const greeting = reader.expect('*');
    reader.push('* OK [CAPABILITY IMAP4rev1 LITERAL+ UIDPLUS MOVE] Dovecot ready.\r\n');
    expect((await greeting).text).toBe('[CAPABILITY IMAP4rev1 LITERAL+ UIDPLUS MOVE] Dovecot ready.');
    const first = reader.expect('a1');
    const second = reader.expect('a2');
    reader.push('a1 OK [APPENDUID 1733 41] Append completed.\r\na2 OK [APPENDUID 1733 4');
    reader.push('2] Append completed.\r\n');
    expect(appendedUid(await first)).toBe(41);
    expect(appendedUid(await second)).toBe(42);
});

test('a UID MOVE answers the source UIDs from COPYUID, ranges spelled out', async () => {
    const reader = lineReader();
    const move = reader.expect('a4');
    reader.push('* OK [COPYUID 1733 3:5,9 101:104] Moved UIDs.\r\n* 3 EXPUNGE\r\n* 3 EXPUNGE\r\n');
    reader.push('a4 OK Move completed (0.002 + 0.000 secs).\r\n');
    expect(movedUids(await move)).toEqual([3, 4, 5, 9]);
});

test('a UID MOVE of UIDs that are gone moves nothing', async () => {
    const reader = lineReader();
    const move = reader.expect('a5');
    reader.push('a5 OK No messages found.\r\n');
    expect(movedUids(await move)).toEqual([]);
});

test('a NO or BAD fails its command, and a closed connection fails every one waiting', async () => {
    const reader = lineReader();
    const login = reader.expect('a1');
    reader.push('a1 NO [UNAVAILABLE] Temporary authentication failure.\r\n');
    await expect(login).rejects.toThrow('IMAP a1: NO [UNAVAILABLE] Temporary authentication failure.');
    await expect(login).rejects.toMatchObject({ status: 'NO', code: 'UNAVAILABLE' });
    const plain = reader.expect('a9');
    reader.push('a9 NO Mailbox does not exist.\r\n');
    await expect(plain).rejects.toMatchObject({ status: 'NO', code: undefined });
    const select = reader.expect('a2');
    const append = reader.expect('a3');
    reader.failAll(new Error('IMAP connection closed'));
    await expect(select).rejects.toThrow('closed');
    await expect(append).rejects.toThrow('closed');
});
