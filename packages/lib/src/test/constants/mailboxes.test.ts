import { describe, expect, test } from 'bun:test';
import {
    canonicalMailbox,
    encodeModifiedUtf7,
    isInFolder,
    isStandardMailbox,
    MAILBOX_ARCHIVE,
    MAILBOX_INBOX,
    MAILBOX_NAME_MAX_LENGTH,
    MAILBOX_SENT,
    mailboxDisplayName,
    mailboxHasChildren,
    mailboxListFlags,
    mailboxRouteSegment,
} from '../../constants/mailboxes';

describe('canonicalMailbox', () => {
    test('a standard name in any case is that mailbox', () => {
        expect(canonicalMailbox('archive')).toBe(MAILBOX_ARCHIVE);
        expect(canonicalMailbox('SENT')).toBe(MAILBOX_SENT);
    });

    test('INBOX in any case is the inbox, spelled the way IMAP spells it', () => {
        expect(canonicalMailbox('inbox')).toBe('INBOX');
        expect(canonicalMailbox('Inbox')).toBe('INBOX');
        expect(canonicalMailbox(MAILBOX_INBOX)).toBe('INBOX');
    });

    test('a folder outside the standard set keeps its own name', () => {
        expect(canonicalMailbox('Projects')).toBe('Projects');
        expect(canonicalMailbox('projects')).toBe('projects');
    });

    test('either delimiter names one folder, and the dotted form is the one that travels', () => {
        expect(canonicalMailbox('Clients/Acme')).toBe('Clients.Acme');
        expect(canonicalMailbox('Clients/Acme/2026')).toBe('Clients.Acme.2026');
        expect(canonicalMailbox('Clients.Acme')).toBe('Clients.Acme');
    });
});

describe('isStandardMailbox', () => {
    test('a folder whose name folds onto a standard one is not a folder of its own', () => {
        expect(isStandardMailbox('archive')).toBe(true);
        expect(isStandardMailbox('SENT')).toBe(true);
        expect(isStandardMailbox('INBOX')).toBe(true);
        expect(isStandardMailbox('inbox')).toBe(true);
    });

    test('a folder the user made is its own mailbox', () => {
        expect(isStandardMailbox('Projects')).toBe(false);
        expect(isStandardMailbox('Clients.Acme')).toBe(false);
    });
});

describe('mailboxRouteSegment', () => {
    test('a standard mailbox lowercases, because the server case-folds it back', () => {
        expect(mailboxRouteSegment(MAILBOX_INBOX)).toBe('inbox');
        expect(mailboxRouteSegment(MAILBOX_SENT)).toBe('sent');
    });

    test('a custom folder keeps its case, because the server takes its name literally', () => {
        expect(mailboxRouteSegment('Projects')).toBe('Projects');
        expect(mailboxRouteSegment('Clients.Acme')).toBe('Clients.Acme');
    });
});

describe('isInFolder', () => {
    test.each([
        ['Clients', 'Clients', true],
        ['Clients.Acme', 'Clients', true],
        ['Clients.Acme.2026', 'Clients', true],
        ['ClientsOld', 'Clients', false],
        ['Clients', 'Clients.Acme', false],
        ['Projects', 'Clients', false],
    ])('%p in %p is %p', (mailbox, folder, inside) => {
        expect(isInFolder(mailbox, folder)).toBe(inside);
    });
});

describe('mailboxDisplayName', () => {
    test('the Maildir++ delimiter reads as nesting', () => {
        expect(mailboxDisplayName('Clients.Acme')).toBe('Clients/Acme');
    });

    test('a name Dovecot spelled in modified UTF-7 reads as the letters it stands for', () => {
        expect(mailboxDisplayName('&AMQ-rger')).toBe('Ärger');
        expect(mailboxDisplayName('R&-D')).toBe('R&D');
        expect(mailboxDisplayName('&U,BTFw-')).toBe('台北');
        expect(mailboxDisplayName('Clients.&U,BTFw-')).toBe('Clients/台北');
    });

    test('a name that is not modified UTF-7 is shown as it stands', () => {
        expect(mailboxDisplayName('R&D')).toBe('R&D');
        expect(mailboxDisplayName('A&B-C')).toBe('A&B-C');
    });
});

describe('mailboxListFlags', () => {
    test('a custom folder carries no special-use flag', () => {
        expect(mailboxListFlags('Projects', ['Projects'])).toEqual(['\\HasNoChildren']);
    });

    test('a folder with one nested under it has children, a sibling sharing its prefix does not count', () => {
        const all = ['Clients', 'Clients.Acme', 'ClientsOld'];
        expect(mailboxListFlags('Clients', all)).toEqual(['\\HasChildren']);
        expect(mailboxListFlags('Clients.Acme', all)).toEqual(['\\HasNoChildren']);
        expect(mailboxListFlags('ClientsOld', all)).toEqual(['\\HasNoChildren']);
    });
});

describe('encodeModifiedUtf7', () => {
    test('a name is written the way Dovecot writes it', () => {
        expect(encodeModifiedUtf7('Ärger')).toBe('&AMQ-rger');
        expect(encodeModifiedUtf7('R&D')).toBe('R&-D');
        expect(encodeModifiedUtf7('&Ä')).toBe('&-&AMQ-');
        expect(encodeModifiedUtf7('台北')).toBe('&U,BTFw-');
        expect(encodeModifiedUtf7('plain')).toBe('plain');
        expect(encodeModifiedUtf7('Q1 plans')).toBe('Q1 plans');
    });

    test.each(['Ärger', 'R&D', '日本語', 'a😀b', '&&', 'x & y', 'é~*%', '&Ä'])('%p reads back as typed', (name) => {
        expect(mailboxDisplayName(encodeModifiedUtf7(name))).toBe(name);
    });

    // The store refuses a segment over 200 characters, and a lone non-ASCII letter between ASCII ones encodes longest.
    test.each([
        ['letters', 'Äa'.repeat(MAILBOX_NAME_MAX_LENGTH / 2)],
        ['letters, starting with ASCII', 'aÄ'.repeat(MAILBOX_NAME_MAX_LENGTH / 2)],
        ['emoji', 'a😀'.repeat(MAILBOX_NAME_MAX_LENGTH / 3)],
    ])('a name of the longest length in %s fits the store', (_kind, name) => {
        expect(encodeModifiedUtf7(name).length).toBeLessThanOrEqual(200);
    });
});

describe('mailboxHasChildren', () => {
    test('a folder with a folder nested under it has children', () => {
        const all = ['Clients', 'Clients.Acme'];
        expect(mailboxHasChildren(mailboxListFlags('Clients', all))).toBe(true);
        expect(mailboxHasChildren(mailboxListFlags('Clients.Acme', all))).toBe(false);
    });
});
