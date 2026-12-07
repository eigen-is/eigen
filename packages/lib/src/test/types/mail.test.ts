import { describe, expect, test } from 'bun:test';
import { isIcsMime } from '../../types/file-kinds';
import { isCalendarPart, mailAttachmentName } from '../../types/mail';

describe('mailAttachmentName', () => {
    const named = (filename: string | undefined, index: number) =>
        mailAttachmentName({ filename, contentType: 'application/pdf' }, index);

    test('returns the part filename when it has one', () => {
        expect(named('invoice.pdf', 0)).toBe('invoice.pdf');
    });

    test('falls back to a 1-based hyphenated name when the part carries no filename', () => {
        expect(named(undefined, 0)).toBe('attachment-1');
        expect(named(undefined, 1)).toBe('attachment-2');
    });

    test('gives a filename-less calendar part the .ics extension, so a download or forward opens as an invitation', () => {
        expect(
            mailAttachmentName({ filename: undefined, contentType: 'text/calendar; charset=utf-8; method=REQUEST' }, 2),
        ).toBe('attachment-3.ics');
        expect(mailAttachmentName({ filename: 'talk.ics', contentType: 'text/calendar' }, 0)).toBe('talk.ics');
    });

    test('treats an empty filename as missing', () => {
        expect(named('', 2)).toBe('attachment-3');
    });

    test('keeps only the basename of a sender-supplied path', () => {
        expect(named('../../../etc/evil.txt', 0)).toBe('evil.txt');
        expect(named('C:\\Windows\\System32\\evil.dll', 0)).toBe('evil.dll');
    });

    test('falls back when the name is nothing but separators', () => {
        expect(named('///', 3)).toBe('attachment-4');
        expect(named('../../', 0)).toBe('attachment-1');
    });

    test('strips control characters that would forge a header line', () => {
        expect(named('in\r\nvoice.pdf', 0)).toBe('invoice.pdf');
        expect(named('\u007f', 0)).toBe('attachment-1');
    });
});

describe('isCalendarPart', () => {
    test('matches the bare type and a parameterized one', () => {
        expect(isCalendarPart({ contentType: 'text/calendar' })).toBe(true);
        expect(isCalendarPart({ contentType: 'text/calendar; method=REQUEST; charset=utf-8' })).toBe(true);
    });

    test('leaves every other part alone', () => {
        expect(isCalendarPart({ contentType: 'application/pdf' })).toBe(false);
        expect(isCalendarPart({ contentType: 'text/plain' })).toBe(false);
        expect(isCalendarPart({ contentType: 'application/ics' })).toBe(false);
    });

    // The same rule a stored .ics answers to (isIcsFile), so a part and a file can never disagree on
    // what iCalendar is: a media type that merely starts with those letters is another type.
    test('a type that merely starts with the letters is another media type', () => {
        expect(isCalendarPart({ contentType: 'text/calendarium' })).toBe(false);
        expect(isIcsMime('text/calendar')).toBe(true);
        expect(isIcsMime('text/calendar; method=REQUEST')).toBe(true);
        expect(isIcsMime('text/calendarium')).toBe(false);
    });
});
