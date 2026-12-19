// Writes the shared primitives index: every hook, component, type and util that the ui, lib, math and formula
// packages export, so an author finds one before building it again. It reads each package's `exports` map and lists
// only what a barrel reaches, so a primitive that isn't exported doesn't appear. `bun run primitives` writes the index,
// and with `--check`, the CI gate, it fails on a stale index and prints the rows that differ.

import { basename, dirname, join, relative } from 'node:path';
import { Glob } from 'bun';
import * as ts from 'typescript/ast';
import { API, SymbolFlags } from 'typescript/async';

const ROOT = join(import.meta.dir, '..');
const OUT = join(ROOT, 'docs/SHARED-PRIMITIVES.md');
const CODE = /\.tsx?$/;

const PACKAGES = [
    { name: '@workspace/lib', dir: 'packages/lib' },
    { name: '@workspace/ui', dir: 'packages/ui' },
    { name: '@workspace/math', dir: 'packages/math' },
    { name: '@workspace/formula', dir: 'packages/formula' },
];

type Kind = 'Component' | 'Provider' | 'Schema' | 'Hook' | 'Cache' | 'Type' | 'Util';
type Primitive = { name: string; kind: Kind; importPath: string; file: string };

// Maps each public entry file to the import path a caller should use to reach it.
async function entryFiles(pkg: { name: string; dir: string }): Promise<Map<string, string>> {
    const pkgJson = await Bun.file(join(ROOT, pkg.dir, 'package.json')).json();
    const exportsMap: Record<string, string | string[]> = pkgJson.exports ?? {};
    const found = new Map<string, string>();

    const record = (subpath: string, fileTarget: string, stem = '') => {
        if (!CODE.test(fileTarget)) return;
        const abs = join(ROOT, pkg.dir, fileTarget);
        const importPath = pkg.name + subpath.slice(1).replace('*', stem);
        const prev = found.get(abs);
        if (!prev || importPath.split('/').length < prev.split('/').length) found.set(abs, importPath);
    };

    for (const [subpath, rawTarget] of Object.entries(exportsMap)) {
        for (const target of Array.isArray(rawTarget) ? rawTarget : [rawTarget]) {
            if (!target.includes('*')) {
                record(subpath, target);
                continue;
            }
            // Only the folders of shared pieces count, and the glob skips subfolders so a subfolder barrel is not
            // listed twice. The files are sorted because macOS and Linux list a folder in different orders, and of
            // two import paths of one length the first found wins.
            if (!/(types|constants|hooks|components)/.test(subpath)) continue;
            const baseDir = join(ROOT, pkg.dir, dirname(target));
            const files = await Array.fromAsync(new Glob('*.{ts,tsx}').scan(baseDir));
            for (const file of files.sort()) {
                if (basename(file) === 'index.ts' || file.endsWith('.gen.ts')) continue;
                record(subpath, join(dirname(target), file), basename(file).replace(CODE, ''));
            }
        }
    }
    return found;
}

// A call through a namespace, such as `React.createContext(...)`, has the same callee name as a direct call.
function calleeName(call: ts.CallExpression): string | undefined {
    const e = call.expression;
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    return undefined;
}

// An error class such as AppError belongs with the schemas, so only a class that extends Component or PureComponent
// counts as a component.
function isReactComponentClass(decl: ts.Node): boolean {
    if (!ts.isClassDeclaration(decl)) return false;
    for (const clause of decl.heritageClauses ?? []) {
        if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
        for (const t of clause.types) {
            if (!ts.isExpressionWithTypeArguments(t)) continue;
            const e = t.expression;
            const base = ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : '';
            if (base === 'Component' || base === 'PureComponent') return true;
        }
    }
    return false;
}

function classify(name: string, flags: SymbolFlags, decl: ts.Node): Kind {
    if (flags & (SymbolFlags.TypeAlias | SymbolFlags.Interface)) return 'Type';
    if (/^use[A-Z]/.test(name)) return 'Hook';
    if (/^invalidate|Keys$/.test(name)) return 'Cache';
    if (/Provider$/.test(name)) return 'Provider';
    // A name and its flags can't tell a context, a TipTap schema or an error class from a component, so the
    // declaration decides.
    if (flags & SymbolFlags.Class) return isReactComponentClass(decl) ? 'Component' : 'Schema';
    if (ts.isVariableDeclaration(decl) && decl.initializer) {
        let init = decl.initializer;
        if (ts.isCallExpression(init) && (calleeName(init) === 'createContext' || calleeName(init) === 'create')) {
            return 'Schema';
        }
        if (ts.isAsExpression(init)) init = init.expression;
        // A PascalCase object literal, such as SSEventType, is a constant that works like an enum.
        if (ts.isObjectLiteralExpression(init)) return 'Util';
    }
    // A lowercase letter sets a PascalCase component apart from a SCREAMING_SNAKE constant.
    const isValue = flags & (SymbolFlags.Function | SymbolFlags.Variable | SymbolFlags.Class);
    if (isValue && /^[A-Z]/.test(name) && /[a-z]/.test(name)) return 'Component';
    return 'Util';
}

const fileToImport = new Map<string, string>();
for (const pkg of PACKAGES) {
    for (const [file, importPath] of await entryFiles(pkg)) {
        const prev = fileToImport.get(file);
        if (!prev || importPath.split('/').length < prev.split('/').length) fileToImport.set(file, importPath);
    }
}

const entries = [...fileToImport.keys()];
const collected: Primitive[] = [];
let unresolved = 0;
const api = new API({ cwd: ROOT });
const snapshot = await api.createSnapshot({ openFiles: entries });
try {
    for (const entry of entries) {
        const project = await snapshot.getDefaultProjectForFile(entry);
        const source = await project?.program.getSourceFile(entry);
        const moduleSym = source && (await project?.checker.getSymbolAtLocation(source));
        if (!project || !moduleSym) continue;
        const importPath = fileToImport.get(entry)!;
        for (const exported of await project.checker.getExportsOfModule(moduleSym)) {
            const name = exported.name;
            if (name === 'default') continue;
            const sym =
                exported.flags & SymbolFlags.Alias ? await project.checker.getAliasedSymbol(exported) : exported;
            const declHandle = sym.declarations[0] ?? exported.declarations[0];
            const decl = await declHandle?.resolve();
            if (!decl) {
                unresolved++;
                continue;
            }
            const declFile = decl.getSourceFile().fileName;
            if (declFile.includes('node_modules')) continue;
            const kind = classify(name, sym.flags, decl);
            // Query keys and invalidators sit beside their domain's hooks under the same import, so the index
            // leaves them out and its note names the convention.
            if (kind === 'Cache') continue;
            // Windows paths use backslashes, so they become slashes to keep the index the same on every platform.
            collected.push({ name, kind, importPath, file: relative(ROOT, declFile).replaceAll('\\', '/') });
        }
    }
} finally {
    await snapshot.dispose();
    await api.close();
}

// One row per declaration, with its shortest import path.
const byKey = new Map<string, Primitive>();
for (const prim of collected) {
    const key = `${prim.file}::${prim.name}`;
    const prev = byKey.get(key);
    if (!prev || prim.importPath.split('/').length < prev.importPath.split('/').length) byKey.set(key, prim);
}
const primitives = [...byKey.values()].sort(
    (a, b) => a.importPath.localeCompare(b.importPath) || a.name.localeCompare(b.name),
);

const KINDS: { kind: Kind; title: string }[] = [
    { kind: 'Component', title: 'Components' },
    { kind: 'Provider', title: 'Providers' },
    { kind: 'Schema', title: 'Contexts, schemas & classes' },
    { kind: 'Hook', title: 'Hooks' },
    { kind: 'Type', title: 'Types' },
    { kind: 'Util', title: 'Utilities & constants' },
];

function render(): string {
    const lines: string[] = [
        '# Shared Primitives',
        '',
        '> **Generated — do not edit by hand.** Run `bun run primitives` to regenerate;',
        '> `bun run primitives --check` is the CI gate. Source: the `exports` maps of `packages/lib`,',
        '> `packages/ui`, `packages/math` and `packages/formula`. **Search here before building any shared hook, component, type, or util** — if it',
        "> already exists, import it; if it doesn't, add it here by exporting it from its package barrel.",
        '',
        `${primitives.length} primitives across ${KINDS.length} kinds. \`packages/sheet\` internals are excluded.`,
        '',
        "Not listed: each `@workspace/lib/<domain>` barrel also exports that domain's query-key factory",
        '(`<domain>Keys`) and its `invalidate*` helpers — they live beside the domain hooks above. Use those',
        'rather than inlining `queryClient.invalidateQueries`.',
        '',
    ];
    for (const { kind, title } of KINDS) {
        const rows = primitives.filter((p) => p.kind === kind);
        if (rows.length === 0) continue;
        lines.push(
            `## ${title} (${rows.length})`,
            '',
            '| Name | Import from | File |',
            '|------|-------------|------|',
        );
        for (const p of rows) lines.push(`| \`${p.name}\` | \`${p.importPath}\` | ${p.file} |`);
        lines.push('');
    }
    return `${lines.join('\n').trimEnd()}\n`;
}

const markdown = render();

if (process.argv.includes('--check')) {
    const current = await Bun.file(OUT)
        .text()
        .catch(() => '');
    if (current !== markdown) {
        console.error('ERROR: docs/SHARED-PRIMITIVES.md is out of date — run `bun run primitives` and commit.');
        // Name the rows that differ, so a CI run that disagrees with a laptop says what it saw.
        const committed = new Set(current.split('\n'));
        const generated = new Set(markdown.split('\n'));
        for (const line of committed) if (!generated.has(line)) console.error(`- ${line}`);
        for (const line of generated) if (!committed.has(line)) console.error(`+ ${line}`);
        process.exit(1);
    }
    console.log(`docs/SHARED-PRIMITIVES.md is current (${primitives.length} primitives).`);
} else {
    await Bun.write(OUT, markdown);
    console.log(
        `Wrote ${relative(ROOT, OUT)} — ${primitives.length} primitives${unresolved ? ` (${unresolved} unresolved exports skipped)` : ''}.`,
    );
}
