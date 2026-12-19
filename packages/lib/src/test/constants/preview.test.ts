import { describe, expect, test } from 'bun:test';
import type { TextPreviewMode } from '../../constants/preview';
import {
    getBytesTextPreviewMode,
    getTextPreviewMode,
    isInlineEditable,
    isSearchableTextFile,
} from '../../constants/preview';

describe('isSearchableTextFile', () => {
    test('plaintext + markdown + code are searchable', () => {
        expect(isSearchableTextFile('text/plain', 'notes.txt')).toBe(true);
        expect(isSearchableTextFile('text/markdown', 'README.md')).toBe(true);
        expect(isSearchableTextFile('application/json', 'data.json')).toBe(true);
    });
    // An .eml renders as the message it holds, so its raw body is not what a search would read either.
    test('a saved message is not content-indexed, whatever its mime', () => {
        expect(isSearchableTextFile('message/rfc822', 'notes.eml')).toBe(false);
        expect(isSearchableTextFile('text/plain', 'notes.eml')).toBe(false);
    });
    test('eigen container mimes are NOT plaintext-searchable (handled via onSync)', () => {
        expect(isSearchableTextFile('application/eigendoc', 'doc.eigendoc')).toBe(false);
        expect(isSearchableTextFile('application/eigensheets', 's.eigensheets')).toBe(false);
        expect(isSearchableTextFile('application/eigenvector', 'plan.eigenvector')).toBe(false);
        expect(isSearchableTextFile('application/eigenstickies', 'plan.eigenstickies')).toBe(false);
    });
    test('binary is not searchable', () => {
        expect(isSearchableTextFile('image/png', 'photo.png')).toBe(false);
    });
    // The extractor indexes the cards a .vcf holds, not its raw body — which is mostly base64 photo.
    test('a vCard is searchable, on every mime its exporters spell', () => {
        expect(isSearchableTextFile('text/vcard', 'team.vcf')).toBe(true);
        expect(isSearchableTextFile('text/x-vcard', 'team.vcf')).toBe(true);
        expect(isSearchableTextFile('application/octet-stream', 'team.vcf')).toBe(true);
    });
    // A calendar previews as its events, but its raw body carries the summaries and locations a search
    // is looking for, so it keeps being indexed as text.
    test('a calendar file is searchable, though it has no text preview', () => {
        expect(isSearchableTextFile('text/calendar', 'festival.ics')).toBe(true);
        expect(isSearchableTextFile('application/octet-stream', 'festival.ics')).toBe(true);
    });
});

describe('getTextPreviewMode', () => {
    test.each<[string, string, TextPreviewMode | null]>([
        ['application/eigendoc', 'x', 'eigendoc'],
        ['application/eigenslides', 'x', 'eigenslides'],
        ['application/eigensheets', 'x', 'eigensheets'],
        ['text/markdown', 'a.md', 'markdown'],
        ['', 'a.md', 'markdown'],
        ['text/plain', 'a.txt', 'plaintext'],
        ['', 'a.txt', 'plaintext'],
        ['', 'app.ts', 'code'],
        ['', 'data.csv', 'code'],
        ['', 'query.graphql', 'code'],
        ['text/x-anything', 'unknown.xyz', 'code'],
        ['image/png', 'photo.png', null],
    ])('"%s" named %s previews as %s', (mimeType, name, mode) => {
        expect(getTextPreviewMode(mimeType, name)).toBe(mode);
    });
    test('a vector drawing is a text preview — its body is the compositor page', () => {
        expect(getTextPreviewMode('application/eigenvector', 'plan.eigenvector')).toBe('eigenvector');
    });
    test('a board is a text preview — its body is the columns and their cards', () => {
        expect(getTextPreviewMode('application/eigenstickies', 'plan.eigenstickies')).toBe('eigenstickies');
    });
    test('a vCard has no text preview — the drive hero would render its base64 photo wall', () => {
        expect(getTextPreviewMode('text/vcard', 'team.vcf')).toBeNull();
        expect(getTextPreviewMode('text/x-vcard', 'team.vcf')).toBeNull();
        expect(getTextPreviewMode('application/octet-stream', 'team.vcf')).toBeNull();
    });
});

describe('getBytesTextPreviewMode', () => {
    // A mime is the uploader's or the sender's word, so bytes never claim a collab mode: they read as
    // what their name says, and are labelled with it.
    test('an eigen mime on loose bytes falls back to the name', () => {
        expect(getBytesTextPreviewMode('application/eigendoc', 'spoof.txt')).toBe('plaintext');
        expect(getBytesTextPreviewMode('application/eigensheets', 'spoof.md')).toBe('markdown');
        expect(getBytesTextPreviewMode('application/eigenvector', 'plan.eigenvector')).toBeNull();
        expect(getBytesTextPreviewMode('application/eigenstickies', 'plan.eigenstickies')).toBeNull();
    });
    test('everything else matches getTextPreviewMode', () => {
        expect(getBytesTextPreviewMode('text/plain', 'notes.txt')).toBe('plaintext');
        expect(getBytesTextPreviewMode('application/json', 'data.json')).toBe('code');
        expect(getBytesTextPreviewMode('text/vcard', 'team.vcf')).toBeNull();
    });
    // A message reads as the message it is, never as its raw body: the text route answers for neither
    // mime, so a path never carries two cached preview artifacts (pruneOldVersions is not format-scoped).
    test('a saved message has no text mode to be rendered under', () => {
        expect(getBytesTextPreviewMode('message/rfc822', 'notes.eml')).toBeNull();
        expect(getBytesTextPreviewMode('text/plain', 'notes.eml')).toBeNull();
        expect(getBytesTextPreviewMode('application/octet-stream', 'notes.eml')).toBeNull();
        expect(getTextPreviewMode('message/rfc822', 'notes.eml')).toBeNull();
    });
    // A calendar reads as its events, never as its raw body: same rule.
    test('a calendar file has no text mode to be rendered under', () => {
        expect(getBytesTextPreviewMode('text/calendar', 'festival.ics')).toBeNull();
        expect(getBytesTextPreviewMode('text/calendar; method=REQUEST', 'invite.ics')).toBeNull();
        expect(getBytesTextPreviewMode('application/octet-stream', 'festival.ics')).toBeNull();
        expect(getTextPreviewMode('text/calendar', 'festival.ics')).toBeNull();
    });
});

describe('isInlineEditable', () => {
    test('a file with a text preview from its bytes, by mime or by name', () => {
        expect(isInlineEditable('text/x-makefile', 'Makefile')).toBe(true);
        expect(isInlineEditable('text/tab-separated-values', 'table.tsv')).toBe(true);
        expect(isInlineEditable('application/octet-stream', 'script.ts')).toBe(true);
        expect(isInlineEditable('', 'readme.md')).toBe(true);
    });
    test('not a binary, an Eigen document, or a contact, calendar or message stored as text', () => {
        expect(isInlineEditable('image/png', 'photo.png')).toBe(false);
        expect(isInlineEditable('application/eigenvector', 'plan.eigenvector')).toBe(false);
        expect(isInlineEditable('text/plain', 'team.vcf')).toBe(false);
        expect(isInlineEditable('text/plain', 'festival.ics')).toBe(false);
        expect(isInlineEditable('text/plain', 'saved.eml')).toBe(false);
    });
});
