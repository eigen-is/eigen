import { describe, expect, test } from 'bun:test';
import type { PaletteResult } from '@workspace/lib/types/command-palette';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { EmailSummary } from '@workspace/lib/types/mail';
import { CircleHelp, File, Mail, Search } from 'lucide-react';
import { buildSections } from '../../../core/command-palette/engine';

function action(id: string, title: string, rank: number): PaletteResult {
    return {
        kind: 'action',
        id,
        title,
        icon: Search,
        group: 'actions',
        rank,
        run: () => {},
    };
}

function mailResult(id: string, title: string, rank: number): PaletteResult {
    return {
        kind: 'mail',
        id,
        title,
        icon: Mail,
        group: 'mail',
        rank,
        payload: {} as EmailSummary,
        run: () => {},
    };
}

function fileResult(id: string, title: string, rank: number, name = title): PaletteResult {
    return {
        kind: 'file',
        id,
        title,
        icon: File,
        group: 'file',
        rank,
        payload: { name } as DrivePath,
        run: () => {},
    };
}

function helpResult(id: string, title: string, rank: number): PaletteResult {
    return {
        kind: 'help',
        id,
        title,
        icon: CircleHelp,
        group: 'help',
        rank,
        payload: { url: `/support/${id}`, excerpt: '', meta: { title } },
        run: () => {},
    };
}

function docHit(id: string, title: string, rank: number): PaletteResult {
    return {
        kind: 'doc-hit',
        id,
        title,
        icon: Search,
        group: 'doc-content',
        rank,
        payload: { id, label: title },
        run: () => {},
    };
}

function smart(id: string, title: string, opts: { deterministic?: boolean } = {}): PaletteResult {
    return {
        kind: 'smart',
        id,
        title,
        icon: Mail,
        group: 'top-hit',
        rank: 0,
        deterministic: opts.deterministic,
        run: () => {},
    };
}

describe('buildSections', () => {
    test('caps each section at 6 items', () => {
        const actions = Array.from({ length: 10 }, (_, i) => action(`a${i}`, `Action ${i}`, -i));
        const mails = Array.from({ length: 10 }, (_, i) => mailResult(`m${i}`, `Mail ${i}`, -i));
        const files = Array.from({ length: 10 }, (_, i) => fileResult(`f${i}`, `File ${i}`, -i));
        const sections = buildSections({
            action: actions,
            contact: [],
            smart: [],
            mail: mails,
            file: files,
            help: [],
            recent: [],
            input: 'foo',
            scope: undefined,
        });
        expect(sections.groups.find((g) => g.id === 'actions')?.items.length).toBe(6);
        expect(sections.groups.find((g) => g.id === 'mail')?.items.length).toBe(6);
        expect(sections.groups.find((g) => g.id === 'file')?.items.length).toBe(6);
    });

    test('empty sections collapse', () => {
        const sections = buildSections({
            action: [action('a1', 'A1', 0)],
            contact: [],
            smart: [],
            mail: [],
            file: [],
            help: [],
            recent: [],
            input: 'foo',
            scope: undefined,
        });
        expect(sections.groups.map((g) => g.id)).toEqual(['actions']);
    });

    test('a deterministic smart parse claims the Top Hit', () => {
        const det = smart('smart.mail-to', 'Mail to alice@example.com', { deterministic: true });
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [det],
            mail: [],
            file: [],
            help: [],
            recent: [],
            input: 'alice@example.com',
            scope: undefined,
        });
        expect(sections.topHit?.id).toBe('smart.mail-to');
    });

    test('an exact title match becomes the Top Hit', () => {
        const exact = action('a.exact', 'New document', 0);
        const sections = buildSections({
            action: [exact],
            contact: [],
            smart: [],
            mail: [mailResult('m1', 'something else', 0)],
            file: [],
            help: [],
            recent: [],
            input: 'new document',
            scope: undefined,
        });
        expect(sections.topHit?.id).toBe('a.exact');
    });

    test('no Top Hit when nothing clears the structural bar', () => {
        const sections = buildSections({
            action: [action('a1', 'New document', 0)],
            contact: [],
            smart: [],
            mail: [mailResult('m1', 'thing', 0)],
            file: [fileResult('f1', 'thing', 0)],
            help: [],
            recent: [],
            input: 'xyz',
            scope: undefined,
        });
        expect(sections.topHit).toBeUndefined();
    });

    test('scope=mail keeps only the mail group', () => {
        const sections = buildSections({
            action: [action('a1', 'A1', 0)],
            contact: [],
            smart: [],
            mail: [mailResult('m1', 'M1', 0)],
            file: [fileResult('f1', 'F1', 0)],
            help: [],
            recent: [],
            input: 'foo',
            scope: 'mail',
        });
        expect(sections.groups.map((g) => g.id)).toEqual(['mail']);
    });

    test('scope=file keeps only the files group', () => {
        const sections = buildSections({
            action: [action('a1', 'A1', 0)],
            contact: [],
            smart: [],
            mail: [mailResult('m1', 'M1', 0)],
            file: [fileResult('f1', 'F1', 0)],
            help: [],
            recent: [],
            input: 'foo',
            scope: 'file',
        });
        expect(sections.groups.map((g) => g.id)).toEqual(['file']);
    });

    test('scope=actions keeps only the actions group', () => {
        const sections = buildSections({
            action: [action('a1', 'A1', 0)],
            contact: [],
            smart: [],
            mail: [mailResult('m1', 'M1', 0)],
            file: [fileResult('f1', 'F1', 0)],
            help: [],
            recent: [],
            input: 'foo',
            scope: 'actions',
        });
        expect(sections.groups.map((g) => g.id)).toEqual(['actions']);
    });

    test('scope=help keeps only the help group', () => {
        const sections = buildSections({
            action: [action('a1', 'A1', 0)],
            contact: [],
            smart: [],
            mail: [mailResult('m1', 'M1', 0)],
            file: [fileResult('f1', 'F1', 0)],
            help: [helpResult('h1', 'H1', 0)],
            recent: [],
            input: 'foo',
            scope: 'help',
        });
        expect(sections.groups.map((g) => g.id)).toEqual(['help']);
    });

    test('Files section renders above Mail when both have results', () => {
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [],
            mail: [mailResult('m1', 'M1', 0)],
            file: [fileResult('f1', 'F1', 0)],
            help: [],
            recent: [],
            input: 'foo',
            scope: undefined,
        });
        expect(sections.groups.map((g) => g.id)).toEqual(['file', 'mail']);
    });

    test('Help renders below Files/Mail and above Actions', () => {
        const sections = buildSections({
            action: [action('a1', 'A1', 0)],
            contact: [],
            smart: [],
            mail: [mailResult('m1', 'M1', 0)],
            file: [fileResult('f1', 'F1', 0)],
            help: [helpResult('h1', 'H1', 0)],
            recent: [],
            input: 'foo',
            scope: undefined,
        });
        expect(sections.groups.map((g) => g.id)).toEqual(['file', 'mail', 'help', 'actions']);
    });

    test('a file with a strong title match becomes the Top Hit', () => {
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [],
            mail: [],
            file: [fileResult('f.q4', 'Q4 budget', 0)],
            help: [],
            recent: [],
            input: 'Q4 budget',
            scope: undefined,
        });
        expect(sections.topHit?.id).toBe('f.q4');
    });

    test('a recent file whose name only starts with the word leaves the Top Hit to the exact file', () => {
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [],
            mail: [],
            file: [fileResult('f.exact', 'Meeting.txt', 0)],
            help: [],
            recent: [fileResult('f.recent', 'Meeting notes', 1)],
            input: 'meeting',
            scope: undefined,
        });
        expect(sections.topHit?.id).toBe('f.exact');
    });

    test('a document whose name goes on after a dot leaves the Top Hit to the exact one', () => {
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [],
            mail: [],
            file: [fileResult('f.exact', 'Report v1', 0, 'Report v1.eigendoc')],
            help: [],
            recent: [fileResult('f.recent', 'Report v1.2', 1, 'Report v1.2.eigendoc')],
            input: 'report v1',
            scope: undefined,
        });
        expect(sections.topHit?.id).toBe('f.exact');
    });

    test.each([
        ['budget.txt', 'budget.txt.bak'],
        ['zebra.txt', 'zebra.txt.bak'],
        ['mango', 'mango.txt'],
    ])('%s typed in full is the Top Hit before a recent %s', (name, longer) => {
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [],
            mail: [],
            file: [fileResult('f.other', longer, 0), fileResult('f.exact', name, -1)],
            help: [],
            recent: [fileResult('f.recent', longer, 1)],
            input: name,
            scope: undefined,
        });
        expect(sections.topHit?.id).toBe('f.exact');
    });

    test.each([
        ['file:meeting', 'file'],
        ['mail:from:bob meeting', 'mail'],
    ] as const)('%s finds the exact name behind its prefix and filters', (input, scope) => {
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [],
            mail: [mailResult('mail.start', 'Meeting notes', 1), mailResult('mail.exact', 'Meeting', 0)],
            file: [fileResult('file.start', 'Meeting notes', 1), fileResult('file.exact', 'Meeting.txt', 0)],
            help: [],
            recent: [],
            input,
            scope,
        });
        expect(sections.topHit?.id).toBe(`${scope}.exact`);
    });

    test('a title that is no file keeps what follows its last dot', () => {
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [],
            mail: [mailResult('m.dot', 'Report v1.2', 1), mailResult('m.exact', 'Report v1', 0)],
            file: [],
            help: [],
            recent: [],
            input: 'report v1',
            scope: undefined,
        });
        expect(sections.topHit?.id).toBe('m.exact');
    });

    test('doc-content group renders the in-document hits', () => {
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [],
            mail: [],
            file: [],
            help: [],
            recent: [],
            doc: [docHit('d1', 'Q3 launch', 0)],
            input: 'q3',
            scope: undefined,
        });
        expect(sections.groups.find((g) => g.id === 'doc-content')?.items.map((i) => i.id)).toEqual(['d1']);
    });

    test('doc-content renders above Files and Mail', () => {
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [],
            mail: [mailResult('m1', 'M1', 0)],
            file: [fileResult('f1', 'F1', 0)],
            help: [],
            recent: [],
            doc: [docHit('d1', 'D1', 0)],
            input: 'zzz',
            scope: undefined,
        });
        expect(sections.groups.map((g) => g.id)).toEqual(['doc-content', 'file', 'mail']);
    });

    test('doc hits never become the Top Hit (excluded from candidates)', () => {
        // A doc-hit's title starts at the matched text, so title-prefix promotion would
        // otherwise fire for virtually any query the open doc contains.
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [],
            mail: [],
            file: [],
            help: [],
            recent: [],
            doc: [docHit('d1', 'q3 launch', 10)],
            input: 'q3',
            scope: undefined,
        });
        expect(sections.topHit).toBeUndefined();
        expect(sections.groups.find((g) => g.id === 'doc-content')?.items.map((i) => i.id)).toEqual(['d1']);
    });

    test('scope=doc keeps only the doc-content group', () => {
        const sections = buildSections({
            action: [action('a1', 'A1', 0)],
            contact: [],
            smart: [],
            mail: [mailResult('m1', 'M1', 0)],
            file: [fileResult('f1', 'F1', 0)],
            help: [],
            recent: [],
            doc: [docHit('d1', 'D1', 0)],
            input: 'zzz',
            scope: 'doc',
        });
        expect(sections.groups.map((g) => g.id)).toEqual(['doc-content']);
    });

    test('empty input renders only the suggested section (curated actions)', () => {
        const actions = [
            { ...action('nav.mail', 'Go to Mail', 0), keywords: ['suggested'] },
            { ...action('a1', 'A1', 0) },
        ];
        const sections = buildSections({
            action: actions,
            contact: [],
            smart: [],
            mail: [],
            file: [],
            help: [],
            recent: [],
            input: '',
            scope: undefined,
            suggestedCommandIds: ['nav.mail'],
        });
        expect(sections.groups.map((g) => g.id)).toEqual(['suggested']);
        expect(sections.groups[0].items.map((i) => i.id)).toEqual(['nav.mail']);
    });
    test('an empty box with no selection shows Recent files above Suggested', () => {
        const sections = buildSections({
            action: [action('nav.mail', 'Go to Mail', 0)],
            contact: [],
            smart: [],
            mail: [],
            file: [],
            help: [],
            recent: [{ ...fileResult('file.r1', 'Q4 budget', 0), group: 'recent' }],
            input: '',
            scope: undefined,
            suggestedCommandIds: ['nav.mail'],
        });
        expect(sections.groups.map((g) => [g.id, g.heading])).toEqual([
            ['recent', 'Recent files'],
            ['suggested', 'Suggested'],
        ]);
    });

    test('an empty box with a selection shows Selection, then Recent files, and no Suggested', () => {
        const sections = buildSections({
            action: [action('nav.mail', 'Go to Mail', 0), { ...action('sel.share', 'Share', 0), group: 'selection' }],
            contact: [],
            smart: [],
            mail: [],
            file: [],
            help: [],
            recent: [{ ...fileResult('file.r1', 'Q4 budget', 0), group: 'recent' }],
            input: '',
            scope: undefined,
            suggestedCommandIds: ['nav.mail'],
        });
        expect(sections.groups.map((g) => g.id)).toEqual(['selection', 'recent']);
    });

    test('a recent file matching the typed title leads Files and is the Top hit, once', () => {
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [],
            mail: [],
            file: [fileResult('file.other', 'Q4 budget notes', 0), fileResult('file.r1', 'Q4 budget', -1)],
            help: [],
            recent: [fileResult('file.r1', 'Q4 budget', 1), fileResult('file.r2', 'Q4 plan', 1)],
            input: 'Q4',
            scope: undefined,
        });
        expect(sections.topHit?.id).toBe('file.r1');
        expect(sections.groups.find((g) => g.id === 'file')?.items.map((i) => i.id)).toEqual(['file.r2', 'file.other']);
    });
    test('a recent file that is also a search hit is listed once', () => {
        const sections = buildSections({
            action: [],
            contact: [],
            smart: [smart('smart.mail-to', 'Mail to q4@example.com', { deterministic: true })],
            mail: [],
            file: [fileResult('file.r1', 'Q4 budget', 0)],
            help: [],
            recent: [fileResult('file.r1', 'Q4 budget', 1)],
            input: 'q4@example.com',
            scope: undefined,
        });
        expect(sections.groups.find((g) => g.id === 'file')?.items.map((i) => i.id)).toEqual(['file.r1']);
    });
});
