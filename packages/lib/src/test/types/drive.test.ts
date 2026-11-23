import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DrivePath, YjsRootKind } from '../../types/drive';
import { EIGEN_DOC_TYPE_INFO, sharedChainHead } from '../../types/drive';
import { isIcsFile, isInlineEditable, isVCardFile } from '../../types/file-kinds';

// Scans each collab app's source for Y.Doc root-type access and asserts the
// referenced names are declared in EIGEN_DOC_TYPE_INFO[type].yjsRoots. Catches
// the silent-drift footgun where a new `doc.getMap('newRoot')` lands without
// the registry update — version restore would otherwise skip that root.

const APPS_BY_TYPE = {
    doc: 'docs',
    sheets: 'sheets',
    stickies: 'stickies',
} as const;

// The workbook's roots are reached through lib helpers, so their names live there, not in the app.
const LIB_DIRS_BY_TYPE: Partial<Record<keyof typeof APPS_BY_TYPE, string>> = {
    sheets: 'sheets',
};

const KIND_BY_METHOD: Record<string, YjsRootKind> = {
    getMap: 'map',
    getArray: 'array',
    getText: 'text',
    getXmlFragment: 'xmlfragment',
};

// `\bgetMap(` etc. — no other type in this codebase exposes these method
// names, so non-Yjs false positives haven't materialised. If they ever do,
// tighten by anchoring to known receivers (`yjsDoc`, `yDoc`, `doc`, `this.doc`).
const TYPED_GETTER = /\.(getMap|getArray|getText|getXmlFragment)\(\s*['"]([A-Za-z_][\w-]*)['"]/g;

// Tiptap's Collaboration extension calls getXmlFragment internally based on
// `field` (defaults to 'default'). We match the configure call and look for a
// `field:` override; absent → implicit 'default'.
const TIPTAP_COLLAB_CONFIG = /Collaboration\.configure\(\s*\{([^}]*)\}/g;
const TIPTAP_FIELD = /\bfield\s*:\s*['"]([A-Za-z_][\w-]*)['"]/;

function walkSourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
        if (entry === 'node_modules' || entry.startsWith('.')) continue;
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
            out.push(...walkSourceFiles(full));
        } else if (/\.(tsx?|mts)$/.test(entry) && !/\.test\.[mt]sx?$/.test(entry)) {
            out.push(full);
        }
    }
    return out;
}

function collectUsage(appType: keyof typeof APPS_BY_TYPE, files: string[]): Map<string, YjsRootKind> {
    const usage = new Map<string, YjsRootKind>();
    const add = (name: string, kind: YjsRootKind, where: string) => {
        const existing = usage.get(name);
        if (existing && existing !== kind) {
            throw new Error(`Conflicting Y root kind for "${name}" (${existing} vs ${kind}); see ${where}`);
        }
        usage.set(name, kind);
    };

    for (const file of files) {
        const src = readFileSync(file, 'utf-8');
        for (const m of src.matchAll(TYPED_GETTER)) {
            const kind = KIND_BY_METHOD[m[1]];
            if (!kind) continue;
            add(m[2], kind, file);
        }
        if (appType === 'doc') {
            for (const m of src.matchAll(TIPTAP_COLLAB_CONFIG)) {
                const fieldMatch = TIPTAP_FIELD.exec(m[1]);
                const field = fieldMatch ? fieldMatch[1] : 'default';
                add(field, 'xmlfragment', file);
            }
        }
    }
    return usage;
}

// types/drive.test.ts → packages/lib/src/types → repo root is 4 up.
const REPO_ROOT = resolve(import.meta.dir, '../../../../..');

describe('EIGEN_DOC_TYPE_INFO.yjsRoots covers every Y root the app touches', () => {
    for (const [type, appDir] of Object.entries(APPS_BY_TYPE) as [keyof typeof APPS_BY_TYPE, string][]) {
        test(`${type}: every Y root accessed under apps/${appDir}/src is declared`, () => {
            const libDir = LIB_DIRS_BY_TYPE[type];
            const files = walkSourceFiles(resolve(REPO_ROOT, 'apps', appDir, 'src'));
            if (libDir) files.push(...walkSourceFiles(resolve(REPO_ROOT, 'packages/lib/src', libDir)));
            const usage = collectUsage(type, files);
            // Widen the as-const narrowed union to a plain index signature so
            // the test can look roots up by string name.
            const declared = (EIGEN_DOC_TYPE_INFO[type].yjsRoots ?? {}) as Record<string, YjsRootKind>;

            const missing: string[] = [];
            const mismatched: string[] = [];
            for (const [name, kind] of usage) {
                if (!(name in declared)) {
                    missing.push(`  '${name}' (${kind})`);
                } else if (declared[name] !== kind) {
                    mismatched.push(`  '${name}': declared as '${declared[name]}', app uses '${kind}'`);
                }
            }

            // Sanity: at least one root must be observed. Otherwise the regex
            // broke and we'd silently green-light any future drift.
            expect(usage.size).toBeGreaterThan(0);

            if (missing.length || mismatched.length) {
                throw new Error(
                    `EIGEN_DOC_TYPE_INFO.${type}.yjsRoots is out of sync with apps/${appDir}/src:\n` +
                        (missing.length ? `Missing from registry:\n${missing.join('\n')}\n` : '') +
                        (mismatched.length ? `Kind mismatch:\n${mismatched.join('\n')}\n` : ''),
                );
            }
        });
    }
});

describe('EIGEN_DOC_TYPE_INFO declares roots the scan above cannot see', () => {
    // Slides and vector are the same canvas document, and both write their roots from
    // packages/ui/src/components/vector — nothing under apps/*/src touches them, so the scan
    // above cannot see them and these pins are the guard.
    test('slides and vector declare the canvas roots', () => {
        const canvasRoots = { elements: 'map', frames: 'map', meta: 'map' } as const;
        expect(EIGEN_DOC_TYPE_INFO.slides.yjsRoots).toEqual(canvasRoots);
        expect(EIGEN_DOC_TYPE_INFO.vector.yjsRoots).toEqual(canvasRoots);
    });
    // The scan only finds a root that is missing. A restore replaces every declared root, so this pin keeps the list
    // to the roots a workbook has now.
    test('sheets declares the workbook roots and no others', () => {
        expect(EIGEN_DOC_TYPE_INFO.sheets.yjsRoots).toEqual({ state: 'map', batches: 'array', ops: 'array' });
    });
});

describe('isIcsFile', () => {
    test('by extension regardless of mime', () => {
        expect(isIcsFile('application/octet-stream', 'festival.ICS')).toBe(true);
    });
    // A calendar part carries no filename and names its purpose in the type's own parameters, so the
    // parameters ride along — but a type that merely starts with the letters of one is another media type.
    test('by mime, parameters and all', () => {
        expect(isIcsFile('text/calendar', 'part')).toBe(true);
        expect(isIcsFile('text/calendar; method=REQUEST; charset=utf-8', 'part')).toBe(true);
    });
    test('neither', () => {
        expect(isIcsFile('text/calendarx', 'feed')).toBe(false);
        expect(isIcsFile('text/plain', 'notes.txt')).toBe(false);
    });
});

describe('isVCardFile', () => {
    test('by extension regardless of mime', () => {
        expect(isVCardFile('application/octet-stream', 'team.VCF')).toBe(true);
    });
    test('by mime regardless of name', () => {
        expect(isVCardFile('text/x-vcard', 'export')).toBe(true);
        expect(isVCardFile('text/vcard', 'export')).toBe(true);
    });
    test('neither', () => {
        expect(isVCardFile('text/plain', 'notes.txt')).toBe(false);
    });
});

describe('isInlineEditable', () => {
    test('a text file by mime or extension', () => {
        expect(isInlineEditable('text/plain', 'notes')).toBe(true);
        expect(isInlineEditable('application/octet-stream', 'script.ts')).toBe(true);
    });
    // The server previews these as cards, events and a message, and edits none of them.
    test('not a contact, calendar or message file stored as text', () => {
        expect(isInlineEditable('text/plain', 'team.vcf')).toBe(false);
        expect(isInlineEditable('text/plain', 'festival.ics')).toBe(false);
        expect(isInlineEditable('text/plain', 'saved.eml')).toBe(false);
    });
});

describe('sharedChainHead', () => {
    const path = (id: string, parentId: string | null): DrivePath => ({
        id,
        mountId: 'default',
        name: id,
        type: 'folder',
        parentId,
        ownerId: 'owner-1',
        mimeType: 'folder',
        size: 0,
        hash: null,
        thumbnail: null,
        acl: null,
        visibility: 'private',
        sharingRestricted: false,
        details: null,
        trashedAt: null,
        createdAt: new Date('2026-10-01'),
        updatedAt: new Date('2026-10-01'),
    });

    test('a chain from the mount root came in through no share', () => {
        expect(sharedChainHead([path('root', null), path('docs', 'root')])).toBeUndefined();
        expect(sharedChainHead([])).toBeUndefined();
    });

    test('a chain the server cut starts at the path the viewer came in through', () => {
        expect(sharedChainHead([path('project', 'hidden'), path('notes', 'project')])?.id).toBe('project');
    });
});
