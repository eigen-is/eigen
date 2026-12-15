import { describe, expect, test } from 'bun:test';
import { zipFolderPaths, zipMessagePaths, zipSafeName } from '../../lib/mail/mail-export';

const STANDARD_DIRS = ['', '.Sent', '.Drafts', '.Trash', '.Junk', '.Archive'];

const pathsOf = (dirs: readonly string[]) => Object.fromEntries(zipFolderPaths(dirs));

describe('folder names in the zip', () => {
    test('the standard six take the labels Eigen shows', () => {
        expect(pathsOf(STANDARD_DIRS)).toEqual({
            '': 'Inbox',
            '.Sent': 'Sent',
            '.Drafts': 'Drafts',
            '.Trash': 'Trash',
            '.Junk': 'Spam',
            '.Archive': 'Archive',
        });
    });

    test('a dot in a folder name nests, also below a parent that is not on disk', () => {
        expect(pathsOf(['', '.Clients.Acme', '.Junk.Old'])).toEqual({
            '': 'Inbox',
            '.Clients.Acme': 'Clients/Acme',
            '.Junk.Old': 'Spam/Old',
        });
    });

    test('a name in modified UTF-7 is decoded', () => {
        expect(pathsOf(['.&AMQ-rger'])).toEqual({ '.&AMQ-rger': 'Ärger' });
    });

    test('a folder below INBOX goes into the Inbox, and a bare INBOX folder beside it', () => {
        expect(pathsOf(['', '.INBOX', '.INBOX.Sub'])).toEqual({
            '': 'Inbox',
            '.INBOX': 'Inbox (2)',
            '.INBOX.Sub': 'Inbox/Sub',
        });
    });

    test('a custom Inbox or Spam is numbered beside the standard one', () => {
        expect(pathsOf([...STANDARD_DIRS, '.Inbox', '.Spam'])).toMatchObject({
            '.Inbox': 'Inbox (2)',
            '.Spam': 'Spam (2)',
        });
    });

    test('names that differ only in case are numbered, and a child follows its renamed parent', () => {
        expect(pathsOf([...STANDARD_DIRS, '.archive', '.archive.Old'])).toMatchObject({
            '.Archive': 'Archive',
            '.archive': 'archive (2)',
            '.archive.Old': 'archive (2)/Old',
        });
    });

    test('names that fold alike on a Mac or in another normal form are numbered', () => {
        expect(pathsOf(['.Stra&AN8-e', '.STRASSE'])).toEqual({ '.Stra&AN8-e': 'Straße', '.STRASSE': 'STRASSE (2)' });
        expect(pathsOf(['.&AMQ-', '.A&Awg-'])).toEqual({ '.&AMQ-': 'Ä', '.A&Awg-': 'Ä (2)' });
    });

    test('an empty segment becomes a _', () => {
        expect(pathsOf(['.A..B'])).toEqual({ '.A..B': 'A/_/B' });
    });
});

describe('a name made safe for a zip', () => {
    test.each([
        ['a/b', 'a_b'],
        ['a\\b', 'a_b'],
        ['a:b*c?d"e<f>g|h', 'a_b_c_d_e_f_g_h'],
        ['a\tb\x7fc', 'a_b_c'],
        ['..', '_'],
        ['.', '_'],
        ['', '_'],
        ['a.', 'a'],
        ['a .. ', 'a'],
        ['CON', 'CON_'],
        ['nul.txt', 'nul_.txt'],
        ['com1', 'com1_'],
        ['Lpt9.a.b', 'Lpt9_.a.b'],
        ['CONSOLE', 'CONSOLE'],
        ['COM0', 'COM0'],
    ])('%p becomes %p', (name, safe) => {
        expect(zipSafeName(name)).toBe(safe);
    });

    test('is composed, and a lone surrogate becomes a replacement character', () => {
        expect(zipSafeName(`A${String.fromCharCode(0x308)}`)).toBe('Ä');
        expect(zipSafeName(`a${String.fromCharCode(0xd800)}`)).toBe(`a${String.fromCharCode(0xfffd)}`);
    });
});

describe('message names in the zip', () => {
    test('a message is named after its id, and a second one of that id is numbered', () => {
        const pathOf = zipMessagePaths();
        expect(pathOf('Inbox', '1.M2P3Q4.host')).toBe('Inbox/1.M2P3Q4.host.eml');
        expect(pathOf('Inbox', '1.M2P3Q4.HOST')).toBe('Inbox/1.M2P3Q4.HOST (2).eml');
        expect(pathOf('Sent', '1.M2P3Q4.host')).toBe('Sent/1.M2P3Q4.host.eml');
    });

    test('an id with a character a zip refuses is made safe', () => {
        expect(zipMessagePaths()('Inbox', '1.M2.my\\057host')).toBe('Inbox/1.M2.my_057host.eml');
    });
});
