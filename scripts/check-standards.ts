// Counts the mechanical code standards that Biome can't express, over the workspaces, for `bun run check`. A hard
// zero fails on any hit. A ratcheted count fails when it rises above its allowance in the baseline file: one total,
// or one allowance per file, as for casts, `!`, a test's clock reads, sleeps and `if (!x) throw`, and an API or sheet
// test's timeouts and loose asserts, so a new one can't hide behind a removal elsewhere. Every run lowers an
// allowance to a count that fell, so a cleanup needs no second step. `--verbose` prints each file's counts.

import { dialogFooterHits } from './dialog-footer';
import { sentenceCaseHits } from './sentence-case';
import { stripNoise } from './strip-noise';
import type { ExportsMaps, Primitive, SourceFile } from './unused-primitives';
import { isTest, readPrimitivesIndex, unusedPrimitives } from './unused-primitives';
import { listWorkspaces } from './workspaces';

const BASELINE_PATH = 'scripts/standards-baseline.json';

const verbose = process.argv.includes('--verbose');

// Generated source, which no metric counts. The sheet grammar parser is jison output (biome skips it too).
const GENERATED = ['routeTree.gen.ts', 'packages/sheet/src/engine/parser/grammar-parser/grammar-parser.ts'];

// `as` also renames in a module statement, so those go before casts are counted. stripNoise blanks a specifier to
// quotes around spaces, and a module statement holds no `;` or `=`.
const MODULE_STATEMENT =
    /(?:^|\n)[ \t]*(?:import|export)\b[^;=]*?from[ \t]*(?:'[^'\n]*'|"[^"\n]*")|(?:^|\n)[ \t]*import[ \t]*(?:'[^'\n]*'|"[^"\n]*")|(?:^|\n)[ \t]*export[ \t]*\{[^}=;]*\}/g;
// A mapped type's `as` renames its keys, `{ [P in Parts as Key<P>]: … }`, so drop that clause too.
const KEY_REMAP = /(?<=\{\s*(?:[+-]?readonly\s+)?)\[\s*[\w$]+\s+in\s+(?:[^[\]\n]|\[[^[\]\n]*\])*?\bas\b/g;
const DEEP_IMPORT = /@workspace\/(?:lib\/core\/|lib\/src\/|ui\/src\/)|['"]@workspace\/[\w@./-]+\.tsx?['"]/g;
// Tailwind's default palette. A theme token replaces every one of these.
const PALETTE =
    'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const RAW_COLOR = new RegExp(
    `\\b(?:text|bg|border|ring|fill|stroke|from|via|to|divide|outline|decoration|accent|caret|placeholder|shadow)-(?:${PALETTE})-(?:50|\\d00|950)\\b`,
    'g',
);
const APP_LAYER = /\b(?:useQuery|useMutation|useInfiniteQuery)\(|\btoast\.(?:error|success)\(/g;
// A test's clocks, read on the raw text since a child script's clock sits in a string. The ratio helper is exempt.
const CPU_CLOCK = /\bprocess\.(?:cpuUsage|threadCpuUsage)\b|\bcpuClock\(|\bBun\.nanoseconds\b/g;
const COST_RATIO = 'packages/lib/src/test/cost-ratio.ts';
const TIME_BOUND_FIX =
    'Assert a cost on the output, or count the work, or compare two runs with costRatio from @workspace/lib/test/cost-ratio. See docs/CODE-EXAMPLES.md § Standards Gates.';

// Every Eigen document MIME, read from the one file that declares them, so a new type needs no second list here. The
// drag and clipboard formats, `application/eigen-*`, are not document MIMEs, hence the `(?!-)`.
const MIME_SOURCE = 'packages/lib/src/types/drive.ts';
const EIGEN_MIME = /application\/eigen(?!-)[a-z]*/g;
const CANONICAL_MIMES = new Set(
    [...(await Bun.file(MIME_SOURCE).text()).matchAll(/DRIVE_MIME_\w+ = '(application\/eigen[a-z]*)'/g)].map(
        (match) => match[1],
    ),
);
if (CANONICAL_MIMES.size === 0) {
    console.error(`ERROR: no DRIVE_MIME_* constants found in ${MIME_SOURCE}, so the mime gate has nothing to check`);
    process.exit(1);
}

// Every source file, tests and scripts included, since any of them may use a primitive. The metrics count in the
// sources of apps and packages, the clock ratchets in their tests and the rest outside them.
const sources: SourceFile[] = [];
for (const path of (await Bun.$`git ls-files --deduplicate apps packages scripts docker`.text()).split('\n')) {
    if (!/\.(?:ts|tsx|js|jsx|mjs)$/.test(path) || GENERATED.some((tail) => path.endsWith(tail))) continue;
    const text = await Bun.file(path).text();
    sources.push({ path, text, code: stripNoise(text, path.endsWith('x')) });
}

// A primitive the shared-primitives index lists needs a user outside its file. Each unused one counts against the
// file that defines it.
const PRIMITIVES_INDEX = 'docs/SHARED-PRIMITIVES.md';
const unusedByFile = new Map<string, Primitive[]>();

function unusedIn(path: string, isType: boolean): number {
    return (unusedByFile.get(path) ?? []).filter((primitive) => primitive.isType === isType).length;
}

// A dialog footer outside FormDialog is an allow-listed exception, and a stale list entry counts against its own path.
const footers = dialogFooterHits(sources);

const ROUTE_FILE = /^apps\/api\/src\/routes\/[^/]+\.ts$/;
// A route file whose routes belong to no Home carries no `:ownerId`, and an admin or owner check gates it instead, such
// as first-run setup.
const OWNER_ID_EXEMPT = new Set([
    'setup.ts',
    'settings.ts',
    'waitlist.ts',
    'public.ts',
    'users.ts',
    'backup.ts',
    'server-backup.ts',
    'sso-providers.ts',
]);
// One chunk per route: from its `.method('/…` to the next one.
const ROUTE_START = /\.(?:get|post|put|patch|delete|ws|head|options|all)\(\s*['"]\//;
// `/ws` is a transport prefix, not a path segment: the collab socket's `:ownerId` comes after it.
const TRANSPORT_PREFIX = /^\/ws(?=\/)/;

// Touch has no hover, so a hit is a hiding utility plus a revealing `group-hover:` in one class string.
// `pointer-fine:group-hover:` makes the hover desktop-only on purpose and passes.
const STRING_LITERAL = /'[^'\n]*'|"[^"\n]*"|`[^`]*`/g;
const HIDDEN_BASE = /(?<![\w-])(?:invisible|hidden|opacity-0)(?![\w-])/;
const HOVER_REVEAL =
    /(?<!pointer-fine:)\bgroup-hover(?:\/[\w-]+)?:(visible|flex|grid|block|inline-flex|inline-block|opacity-\d+)(?![\w-])/g;

// Tab skips a control under `invisible` or `hidden`, so a hover reveal must hide with `opacity-0`; a `focus:` reveal
// keeps a control shown after a mouse click, while `focus-visible:` shows only for the keyboard and passes.
const TAB_SKIPPED_REVEALS = [
    [/(?<![\w:[-])invisible(?![\w-])/, /\bgroup-hover(?:\/[\w-]+)?:visible(?![\w-])/],
    [/(?<![\w:[-])hidden(?![\w-])/, /\bgroup-hover(?:\/[\w-]+)?:(?:flex|grid|block|inline-flex|inline-block)(?![\w-])/],
];
const FOCUS_REVEAL =
    /(?<![\w-])(?:group-)?focus(?:-within)?(?:\/[\w-]+)?:(?:opacity-\d+|visible|flex|grid|block|inline-flex|inline-block)(?![\w-])/;
const POINTER_PASSES = /(?<![\w:-])pointer-events-none(?![\w-])/;

// What biome cannot ban by a global's name in the formula engine: a module-level binding that can be written or an
// empty collection to fill, any use of Math but a call other than random, and a method that reads the locale.
const ENGINE_STATE =
    /^(?:export )?(?:let|var) |^(?:export )?const \w+(?:: (?!readonly\b|Readonly)[^=\n]+)? = (?:new (?:Map|Set|WeakMap|WeakSet)\b[^(\n]*\(\)|\[\]|\{\});?$|\bMath\b(?!\.(?!random\b)\w)|\.(?:localeCompare|toLocale\w*)\b/gm;

function keyboardHostileReveal(literal: string): boolean {
    if (FOCUS_REVEAL.test(literal)) return true;
    if (POINTER_PASSES.test(literal) && !literal.includes('pointer-events-auto')) return false;
    return TAB_SKIPPED_REVEALS.some(([hide, reveal]) => hide.test(literal) && reveal.test(literal));
}

// A row that draws a trash icon or says Delete, Remove or to trash must be the destructive variant. A ternary
// label with one branch saying Remove and the other not, such as 'Remove' : 'Add', is a toggle and passes.
const MENU_ROW = /<(DropdownMenuItem|SelectItem)\b/g;
const TRASH_ICON = /<Trash2?\b/;
const DESTRUCTIVE_LABEL = /\b(?:Delete|Remove)\b|\bto trash\b/;
const DESTRUCTIVE_VARIANT = /\bvariant=(?:["']destructive["']|\{[^}]*destructive)/;
const TERNARY_LABELS = /\?\s*(['"`])([^'"`\n]*)\1\s*:\s*(['"`])([^'"`\n]*)\3/g;

// Where the opening tag that starts at `start` ends: the first `>` outside braces and quotes.
function openingTagEnd(text: string, start: number): number {
    let depth = 0;
    let quote = '';
    for (let i = start; i < text.length; i++) {
        const char = text[i];
        if (quote) {
            if (char === quote) quote = '';
        } else if (char === '"' || char === "'" || char === '`') quote = char;
        else if (char === '{') depth++;
        else if (char === '}') depth--;
        else if (char === '>' && depth === 0) return i;
    }
    return text.length;
}

function plainDestructiveRows({ text, code }: SourceFile): number {
    let hits = 0;
    for (const match of text.matchAll(MENU_ROW)) {
        const tagEnd = openingTagEnd(text, match.index);
        const openingTag = text.slice(match.index, tagEnd + 1);
        if (DESTRUCTIVE_VARIANT.test(openingTag)) continue;
        if (/\btext-destructive\b/.test(openingTag)) {
            hits++;
            continue;
        }
        if (openingTag.endsWith('/>')) continue;
        const close = text.indexOf(`</${match[1]}>`, tagEnd);
        const end = close === -1 ? text.length : close;
        const content = text
            .slice(0, end)
            .replaceAll(TERNARY_LABELS, (ternary, _q, yes: string, _q2, no: string) =>
                DESTRUCTIVE_LABEL.test(yes) === DESTRUCTIVE_LABEL.test(no) ? ternary : ' '.repeat(ternary.length),
            );
        let literal = '';
        for (let i = tagEnd + 1; i < end; i++) literal += code[i] === content[i] ? ' ' : content[i];
        if (TRASH_ICON.test(code.slice(tagEnd + 1, end)) || DESTRUCTIVE_LABEL.test(literal)) hits++;
    }
    return hits;
}

// A menu row shows a current option with the check ChoiceMenuItems draws, never its own conditional Check. The
// color picker's swatch grid marks its color inside the swatch, as Google's palette does.
const DRAWN_CHECK = /(?:&&|\?)\s*\(?\s*<Check(?:Icon)?\b/;
const SWATCH_GRID = 'packages/ui/src/components/media/color-picker-menu-item.tsx';

function handDrawnMenuChecks({ path, code }: SourceFile): number {
    if (path === SWATCH_GRID) return 0;
    let hits = 0;
    for (const match of code.matchAll(/<DropdownMenuItem\b/g)) {
        const tagEnd = openingTagEnd(code, match.index);
        const close = code.indexOf('</DropdownMenuItem>', tagEnd);
        if (DRAWN_CHECK.test(code.slice(tagEnd + 1, close === -1 ? code.length : close))) hits++;
    }
    return hits;
}

// The harness files that wait on behalf of every test, exempt from the count of sleeps and timers.
const WAITING_HARNESS = new Set([
    // waitUntil() and eventually() poll for the state a test awaits.
    'packages/lib/src/test/wait-until.ts',
    'apps/api/src/test/wait-test-helpers.ts',
    // A spawned API is polled until it listens or exits.
    'apps/api/src/test/api-process-helpers.ts',
    // A benchmark, no test: its timers pace the probes it measures with.
    'apps/api/src/test/transform-benchmark.ts',
]);
const TEST_WAIT = /\bBun\.sleep\(|\bsetTimeout\(/g;
// A test, a suite or a hook called by name, up to its first `(`, which for `.each(table)` or `.skipIf(cond)` opens
// that group rather than the arguments.
const TEST_CALL = /(?<![\w$.])(?:(test|it|describe)|beforeAll|afterAll|beforeEach|afterEach)(?:\s*\.\s*\w+)*\s*\(/g;
const CURRIED_CALL = /\s*(?:\.\s*\w+\s*)*\(/y;
// The test files of the two suites held to no timeouts, no `.rejects` and no loose asserts.
const STRICT_TEST_FILE = /^(?:apps\/api|packages\/sheet)\/src\/test\/.*\.test\.tsx?$/;
// The assertions that a wrong value passes as well.
const WEAK_ASSERT = /\.(?:toBeDefined|toBeTruthy)\(\)/g;

// The top-level arguments of the call whose `(` sits at `open`, and the index of its `)`. Strings are blank in `code`,
// so only brackets nest.
function callArguments(code: string, open: number): { args: string[]; close: number } {
    const args: string[] = [];
    let depth = 0;
    let start = open + 1;
    for (let i = open + 1; i < code.length; i++) {
        const char = code[i];
        if (char === '(' || char === '[' || char === '{') depth++;
        else if ((char === ',' || char === ')') && depth === 0) {
            args.push(code.slice(start, i).trim());
            start = i + 1;
            if (char === ')') return { args: args.filter(Boolean), close: i };
        } else if (char === ')' || char === ']' || char === '}') depth--;
    }
    return { args: args.filter(Boolean), close: code.length };
}

// A deadline after the callback: a test or suite's third argument or a hook's second, a number, a name, an expression
// or an options object with `timeout`. A `setTimeout` inside the callback sits deeper and never counts.
function testTimeoutArgs({ path, code }: SourceFile): number {
    if (!STRICT_TEST_FILE.test(path)) return 0;
    let hits = 0;
    for (const match of code.matchAll(TEST_CALL)) {
        let call = callArguments(code, match.index + match[0].length - 1);
        CURRIED_CALL.lastIndex = call.close + 1;
        while (CURRIED_CALL.test(code)) {
            call = callArguments(code, CURRIED_CALL.lastIndex - 1);
            CURRIED_CALL.lastIndex = call.close + 1;
        }
        const deadline = call.args[match[1] ? 2 : 1];
        if (deadline !== undefined && (!deadline.startsWith('{') || /\btimeout\b/.test(deadline))) hits++;
    }
    return hits;
}

// A job one shared helper does, by the text its hand-built copy holds, and the files that may hold it. The raw text is
// read, as a pattern may name a string.
const ONE_JOB: readonly { id: string; label: string; pattern: RegExp; homes: readonly string[]; fix: string }[] = [
    {
        id: 'one-job-app-error',
        label: 'An AppError built by hand',
        pattern: /new AppError\(\{/g,
        // The sign-in hands on better-auth's own object, with no answer to read.
        homes: ['packages/lib/src/core/api-error.ts', 'packages/lib/src/core/auth/hooks/use-sign-in.ts'],
        fix: 'Use appErrorFrom(response) for a fetch, appErrorFromBody for an XHR or authFailure for better-auth, from @workspace/lib/api-error: they also read a message that comes as JSON.',
    },
    {
        id: 'one-job-awareness-user',
        label: 'A `user` awareness field set by hand',
        pattern: /setLocalStateField\(\s*'user'/g,
        homes: ['packages/ui/src/components/collab/use-awareness-identity.ts'],
        fix: 'Use useAwarenessIdentity from @workspace/ui/components/collab.',
    },
    {
        id: 'one-job-image-size',
        label: 'An image file read with createImageBitmap',
        pattern: /\bcreateImageBitmap\(/g,
        homes: ['packages/ui/src/components/media/read-image-size.ts'],
        fix: "Use readImageSize from @workspace/ui/components/media for an image's size. A file that needs the pixels goes on this row's `homes` in scripts/check-standards.ts.",
    },
    {
        id: 'one-job-regex-escape',
        label: 'A regex escaped by hand',
        pattern: /'\\\\\$&'/g,
        homes: [],
        fix: 'Use buildSearchRegex from @workspace/lib/doc-search for what a user searches, or escapeRegExp from es-toolkit where the package has it.',
    },
];

// A list read from the server with an empty default and a loading flag, and the names under which it could take the
// failure too.
const LIST_READ = /\bconst\s*\{([^{}]*\bdata(?:\s*:\s*\w+)?\s*=\s*\[\][^{}]*)\}\s*=\s*use[A-Z]\w*\(/g;
const LOADING_FLAG = /\bis(?:Loading|Pending|Fetching)\b/;
const FAILURE_FLAG = /\b(?:error|isError|isLoadingError|isSuccess)\b/;

// A guard in a test that throws when a value its own setup made is missing, such as `if (!row) throw`. A chain of them
// counts once, and an answer's `ok` is no missing value. The leaves can't import the helper that replaces it.
const OPERAND = String.raw`[\w$]+(?:\??\.[\w$]+|\[[^\]\n]*\])*`;
const IS_MISSING = String.raw`(?:!(?!${OPERAND}\.ok\b)${OPERAND}|${OPERAND} ===? (?:undefined|null))`;
const MISSING_THROW = new RegExp(String.raw`\bif \(${IS_MISSING}(?: \|\| ${IS_MISSING})*\)\s*\{?\s*throw\b`, 'g');
const PRESENT = 'packages/lib/src/test/present.ts';
const LEAF_PACKAGE = /^packages\/(?:math|formula)\//;

type Metric = {
    id: string;
    label: string;
    hardZero: boolean;
    // Ratcheted per file: a file without an allowance is allowed none.
    perFile?: true;
    // Counted in test files, and only there.
    tests?: true;
    count: (file: SourceFile) => number;
    // What the author does about a hit, printed under the failure.
    fix?: string;
};

const FAILED_LOAD_WORDS = /Failed to load|An error occurred while|Error loading|Couldn.t load/g;

function countMatches(source: string, pattern: RegExp): number {
    return source.match(pattern)?.length ?? 0;
}

// `as unknown as T` is one escape hatch, not two.
function casts({ code }: SourceFile): number {
    return countMatches(
        code
            .replaceAll(MODULE_STATEMENT, '')
            .replaceAll(KEY_REMAP, '')
            .replaceAll(/\bas\s+unknown\s+as\b/g, 'as'),
        /\bas\s+(?!const\b)/g,
    );
}

// A postfix `!` after a name, a call or an index, not the start of `!=`; `let x!: T` counts too.
function nonNullAssertions({ code }: SourceFile): number {
    return countMatches(code, /[\w$)\]]!(?!=)/g);
}

const METRICS: readonly Metric[] = [
    {
        id: 'as-casts',
        label: '`as Type` casts',
        hardZero: false,
        perFile: true,
        count: casts,
    },
    {
        id: 'non-null-assertions',
        label: '`!` non-null assertions',
        hardZero: false,
        perFile: true,
        count: nonNullAssertions,
    },
    {
        id: 'interface-decls',
        label: '`interface` declarations',
        hardZero: false,
        // Augmenting a module or the global scope only merges through interfaces, so those don't count.
        count: ({ code }) => {
            let depth = 0;
            let augmenting = 0;
            let hits = 0;
            for (const line of code.split('\n')) {
                if (augmenting === 0 && /^\s*declare\s+(?:module|global)\b/.test(line)) augmenting = depth + 1;
                else if (augmenting === 0 && /^\s*(?:export\s+)?(?:declare\s+)?interface\s/.test(line)) hits++;
                depth += countMatches(line, /\{/g) - countMatches(line, /\}/g);
                if (augmenting > 0 && depth < augmenting) augmenting = 0;
            }
            return hits;
        },
    },
    {
        id: 'biome-ignore',
        label: '`biome-ignore` suppressions',
        hardZero: false,
        count: ({ text }) => countMatches(text, /biome-ignore/g),
    },
    {
        id: 'jsdoc-blocks',
        label: 'JSDoc blocks',
        hardZero: false,
        count: ({ text }) => countMatches(text, /^[ \t]*\/\*\*/gm),
    },
    {
        id: 'raw-colors',
        label: 'Raw Tailwind color utilities',
        hardZero: false,
        count: ({ path, text }) => (path.endsWith('.tsx') ? countMatches(text, RAW_COLOR) : 0),
    },
    {
        id: 'use-client',
        label: '`"use client"` directives',
        hardZero: true,
        count: ({ text }) => countMatches(text, /^\s*['"]use client['"]/gm),
    },
    {
        id: 'deep-imports',
        label: 'Imports reaching past a package barrel',
        hardZero: true,
        count: ({ text }) => countMatches(text, DEEP_IMPORT),
    },
    {
        id: 'barrel-type-exports',
        label: 'Type re-exports from a lib core barrel',
        hardZero: true,
        count: ({ path, code }) =>
            /^packages\/lib\/src\/core\/.*index\.ts$/.test(path) ? countMatches(code, /^\s*export\s+type\b/gm) : 0,
    },
    {
        id: 'app-layer',
        label: 'Query/mutation/toast calls in app components',
        hardZero: true,
        // Data fetching and error toasts belong in packages/lib hooks, never in an app component.
        count: ({ path, code }) =>
            /^apps\/(?!api\/)[^/]+\/src\//.test(path) && !path.includes('/hooks/') ? countMatches(code, APP_LAYER) : 0,
    },
    ...ONE_JOB.map(
        ({ id, label, pattern, homes, fix }): Metric => ({
            id,
            label,
            hardZero: true,
            count: ({ path, text }) => (homes.includes(path) ? 0 : countMatches(text, pattern)),
            fix,
        }),
    ),
    {
        id: 'list-without-error',
        label: 'Lists that look empty when they fail to load',
        hardZero: false,
        perFile: true,
        count: ({ code }) =>
            [...code.matchAll(LIST_READ)].filter(([, names]) => LOADING_FLAG.test(names) && !FAILURE_FLAG.test(names))
                .length,
        fix: 'Take `error` too, or `isLoadingError`, and show the shared error state of @workspace/ui. If a failure changes nothing on screen, allow the file by hand in scripts/standards-baseline.json and say why in the commit.',
    },
    {
        id: 'wrong-eigen-mime',
        label: 'Non-canonical `application/eigen…` MIMEs',
        hardZero: true,
        // `eigenslide` for `eigenslides` and `eigensheet` for `eigensheets` are the typos this catches.
        count: ({ text }) => (text.match(EIGEN_MIME) ?? []).filter((mime) => !CANONICAL_MIMES.has(mime)).length,
    },
    {
        id: 'route-owner-id',
        label: 'Authenticated routes without `:ownerId` second',
        hardZero: true,
        // `ownerId` names the Home that owns the resource, which is the future sharding key.
        count: ({ path, text }) => {
            if (!ROUTE_FILE.test(path) || OWNER_ID_EXEMPT.has(path.slice(path.lastIndexOf('/') + 1))) return 0;
            let hits = 0;
            for (const chunk of text.split(new RegExp(`(?=${ROUTE_START.source})`)).slice(1)) {
                const route = /['"](\/[^'"]*)['"]/.exec(chunk)?.[1];
                // A route without `auth` or `linkAuth` in its own options, such as LMTP delivery, answers to no Home.
                if (route === undefined || !/\b(?:auth|linkAuth):\s*true/.test(stripNoise(chunk))) continue;
                if (route.replace(TRANSPORT_PREFIX, '').split('/')[2] !== ':ownerId') hits++;
            }
            return hits;
        },
    },
    {
        id: 'plain-destructive-rows',
        label: 'Delete or remove menu rows without the destructive variant',
        hardZero: true,
        count: (file) => (file.path.endsWith('.tsx') ? plainDestructiveRows(file) : 0),
    },
    {
        id: 'hand-drawn-menu-checks',
        label: 'Menu rows drawing their own check',
        hardZero: true,
        count: (file) => (file.path.endsWith('.tsx') ? handDrawnMenuChecks(file) : 0),
    },
    {
        id: 'dialog-footers',
        label: 'Dialog footers outside FormDialog',
        hardZero: true,
        count: ({ path }) => (footers.outside.includes(path) ? 1 : 0),
        fix: 'A dialog with fields and Cancel/submit is a FormDialog with a FormDialogForm, from @workspace/ui. One that is not a form (information only, several actions, a picker, a grid) goes on OWN_DIALOG_FOOTER in scripts/dialog-footer.ts with the reason. A listed file that no longer uses DialogFooter, or is gone, leaves the list.',
    },
    {
        id: 'sentence-case',
        label: 'Capitalized words in UI labels',
        hardZero: true,
        count: ({ path, text }) => sentenceCaseHits(path, text).length,
    },
    {
        id: 'failed-load-words',
        label: 'Failed loads in words of their own',
        hardZero: true,
        count: ({ path, text }) => (path.startsWith('apps/api/') ? 0 : countMatches(text, FAILED_LOAD_WORDS)),
        fix: 'Show LoadErrorState from @workspace/ui with `what` failed and its error; a small spot says "Could not load …". See docs/LAYOUT.md § A failed load has one look in every app.',
    },
    {
        id: 'unused-primitives',
        label: 'Shared primitives nothing imports',
        hardZero: true,
        count: ({ path }) => unusedIn(path, false),
    },
    {
        id: 'unused-primitive-types',
        label: 'Shared types nothing imports',
        hardZero: false,
        count: ({ path }) => unusedIn(path, true),
    },
    {
        id: 'hover-without-touch',
        label: 'Hover-revealed affordances without touch',
        hardZero: true,
        count: ({ text }) => {
            let hits = 0;
            for (const literal of text.match(STRING_LITERAL) ?? []) {
                if (!HIDDEN_BASE.test(literal)) continue;
                for (const [, utility] of literal.matchAll(HOVER_REVEAL)) {
                    if (!text.includes(`pointer-coarse:${utility}`)) hits++;
                }
            }
            return hits;
        },
    },
    {
        id: 'hover-hidden-from-keyboard',
        label: 'Hover reveals Tab skips or a click keeps shown',
        hardZero: true,
        count: ({ text }) => (text.match(STRING_LITERAL) ?? []).filter(keyboardHostileReveal).length,
        fix: 'Hide a hover-revealed control with HOVER_REVEAL_CLASS from @workspace/ui/lib/utils: opacity-0, shown on group-hover and on group-has-focus-visible. See docs/LAYOUT.md § Hover-revealed affordances rest visible on touch.',
    },
    {
        id: 'formula-module-state',
        label: 'Module state, a draw or a locale call in the formula engine',
        hardZero: true,
        count: ({ path, code }) => (path.startsWith('packages/formula/src/') ? countMatches(code, ENGINE_STATE) : 0),
        fix: 'The engine keeps nothing between calls and computes the same on every machine: hold state on the Evaluator or a Frame, take a draw through the RANDOM parameter, and order and show text by rules of its own. See docs/CODE-EXAMPLES.md § Standards Gates.',
    },
    {
        id: 'test-as-casts',
        label: '`as Type` casts in tests',
        hardZero: false,
        perFile: true,
        tests: true,
        count: casts,
        fix: 'Narrow with instanceof or a type guard, type the fixture as what it stands for, or parse an answer with assertJson<T>. See docs/CODE-EXAMPLES.md § Standards Gates.',
    },
    {
        id: 'test-non-null-assertions',
        label: '`!` non-null assertions in tests',
        hardZero: false,
        perFile: true,
        tests: true,
        count: nonNullAssertions,
        fix: "Take the value with present(value, 'what it is') from @workspace/lib/test/present, which fails naming what is missing.",
    },
    {
        id: 'test-missing-throw',
        label: '`if (!x) throw` in tests',
        hardZero: false,
        perFile: true,
        tests: true,
        count: ({ path, code }) =>
            path === PRESENT || LEAF_PACKAGE.test(path) ? 0 : countMatches(code, MISSING_THROW),
        fix: "Take the value with present(value, 'what it is') from @workspace/lib/test/present, which fails naming what is missing.",
    },
    {
        id: 'test-cpu-clocks',
        label: 'CPU-clock reads in tests',
        hardZero: false,
        perFile: true,
        tests: true,
        count: ({ path, text }) => (path === COST_RATIO ? 0 : countMatches(text, CPU_CLOCK)),
        fix: TIME_BOUND_FIX,
    },
    {
        id: 'test-performance-now',
        label: '`performance.now` reads in tests',
        hardZero: false,
        perFile: true,
        tests: true,
        count: ({ text }) => countMatches(text, /\bperformance\.now\b/g),
        fix: TIME_BOUND_FIX,
    },
    {
        id: 'test-wait',
        label: 'Sleeps and timers in tests',
        hardZero: false,
        perFile: true,
        tests: true,
        count: ({ path, code }) => (WAITING_HARNESS.has(path) ? 0 : countMatches(code, TEST_WAIT)),
        fix: 'Wait for the work, not the clock: waitUntil() from @workspace/lib/test/wait-until, or in an API test eventually(), an SSE event, a held gate or a parked fault. See docs/CODE-EXAMPLES.md § Standards Gates.',
    },
    {
        id: 'test-timeout-arg',
        label: 'Timeout arguments in API and sheet tests',
        hardZero: false,
        perFile: true,
        tests: true,
        count: testTimeoutArgs,
        fix: "A test fits bun's 5 s default: shrink its fixture, share its setup, cut a law into seedChunks (packages/sheet/src/test/seeds.ts), or gate an API test on runSlow (test-env.ts). See docs/TESTING.md § Every API test meets a seven-point checklist.",
    },
    {
        id: 'test-rejects',
        label: '`.rejects` in API and sheet tests',
        hardZero: true,
        tests: true,
        count: ({ path, code }) => (STRICT_TEST_FILE.test(path) ? countMatches(code, /\.rejects\b/g) : 0),
        fix: "Read a rejection with rejectionOf, or a refusal with statusOf, from the API's rejection-test-helpers.ts, or catch it in a sheet test, and assert its message or status. See docs/TESTING.md § Every API test meets a seven-point checklist.",
    },
    {
        id: 'test-weak-asserts',
        label: '`toBeDefined()` and `toBeTruthy()` in API and sheet tests',
        hardZero: false,
        perFile: true,
        tests: true,
        count: ({ path, code }) => (STRICT_TEST_FILE.test(path) ? countMatches(code, WEAK_ASSERT) : 0),
        fix: 'Compare the value: toBe, toEqual or toMatchObject with what the code must return, so a wrong value fails too. See docs/TESTING.md § Every API test meets a seven-point checklist.',
    },
];

const exportsMaps: ExportsMaps = {};
for (const manifest of (await Bun.$`git ls-files 'packages/*/package.json'`.text()).split('\n').filter(Boolean)) {
    exportsMaps[manifest.split('/')[1]] = (await Bun.file(manifest).json()).exports ?? {};
}
const primitives = unusedPrimitives(readPrimitivesIndex(await Bun.file(PRIMITIVES_INDEX).text()), sources, exportsMaps);
for (const primitive of primitives.unused) {
    unusedByFile.set(primitive.file, [...(unusedByFile.get(primitive.file) ?? []), primitive]);
}

const counts = new Map<string, number>(METRICS.map((metric) => [metric.id, 0]));
const breakdown = new Map<string, Map<string, number>>(METRICS.map((metric) => [metric.id, new Map()]));

const workspaces = await listWorkspaces();
for (const file of sources) {
    const { path } = file;
    if (!/\.tsx?$/.test(path) || path.endsWith('.d.ts')) continue;
    if (!workspaces.some((dir) => path.startsWith(`${dir}/`))) continue;
    for (const metric of METRICS) {
        if (isTest(path) !== (metric.tests ?? false)) continue;
        const hits = metric.count(file);
        if (hits === 0) continue;
        counts.set(metric.id, (counts.get(metric.id) ?? 0) + hits);
        breakdown.get(metric.id)?.set(path, hits);
    }
}
for (const path of footers.stale) {
    counts.set('dialog-footers', (counts.get('dialog-footers') ?? 0) + 1);
    breakdown.get('dialog-footers')?.set(path, 1);
}

type Allowance = number | Record<string, number>;

const baseline: Record<string, Allowance> = await Bun.file(BASELINE_PATH).json();

// A count that fell becomes the new baseline, and one that rose keeps the old one and fails below. A file over its
// allowance keeps it so the failure still names it, and a file that holds none, or is gone, drops its entry.
const next: Record<string, Allowance> = {};
for (const metric of METRICS) {
    if (metric.hardZero) continue;
    const previous = baseline[metric.id];
    if (!metric.perFile) {
        const current = counts.get(metric.id) ?? 0;
        next[metric.id] = typeof previous === 'number' ? Math.min(current, previous) : current;
        continue;
    }
    const files: Record<string, number> = {};
    for (const [path, hits] of [...(breakdown.get(metric.id) ?? [])].sort((a, b) => a[0].localeCompare(b[0]))) {
        const allowed = typeof previous === 'object' ? (previous[path] ?? 0) : hits;
        if (Math.min(hits, allowed) > 0) files[path] = Math.min(hits, allowed);
    }
    next[metric.id] = files;
}
if (JSON.stringify(next) !== JSON.stringify(baseline)) {
    await Bun.write(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
    for (const metric of METRICS) {
        if (metric.hardZero) continue;
        const before = baseline[metric.id];
        const after = next[metric.id];
        if (typeof after === 'number') {
            if (after !== before) console.log(`${BASELINE_PATH}: ${metric.id} ${before ?? 'new'} → ${after}`);
            continue;
        }
        for (const path of new Set([...Object.keys(typeof before === 'object' ? before : {}), ...Object.keys(after)])) {
            const was = typeof before === 'object' ? (before[path] ?? 0) : 'new';
            if (was !== (after[path] ?? 0))
                console.log(`${BASELINE_PATH}: ${metric.id} ${path} ${was} → ${after[path] ?? 0}`);
        }
    }
    Object.assign(baseline, next);
    console.log('Commit the lowered baseline with the change that lowered it.\n');
}

const width = Math.max(...METRICS.map((metric) => metric.label.length));
const failed: Metric[] = [];
// The files that hold more than they are allowed, per metric.
const over = new Map<string, [string, number, number][]>();

console.log(`${'metric'.padEnd(width)}  count  baseline`);
for (const metric of METRICS) {
    const count = counts.get(metric.id) ?? 0;
    const allowance = baseline[metric.id];
    const allowed = metric.hardZero
        ? 0
        : typeof allowance === 'object'
          ? Object.values(allowance).reduce((total, value) => total + value, 0)
          : (allowance ?? 0);
    const files = metric.perFile
        ? [...(breakdown.get(metric.id) ?? [])]
              .map(([path, hits]): [string, number, number] => [
                  path,
                  hits,
                  typeof allowance === 'object' ? (allowance[path] ?? 0) : 0,
              ])
              .filter(([, hits, fileAllowed]) => hits > fileAllowed)
        : [];
    if (files.length > 0) over.set(metric.id, files);
    const exceeded = metric.perFile ? files.length > 0 : count > allowed;
    if (exceeded) failed.push(metric);
    console.log(
        `${metric.label.padEnd(width)}  ${String(count).padStart(5)}  ${metric.hardZero ? '    zero' : String(allowed).padStart(8)}${exceeded ? '  OVER' : ''}`,
    );
    if (!verbose) continue;
    for (const [path, hits] of [...(breakdown.get(metric.id) ?? [])].sort((a, b) => b[1] - a[1])) {
        console.log(`    ${String(hits).padStart(4)}  ${path}`);
    }
}

// The primitives behind the two counts by name. Those only tests import are reported, not gated: many are pure helpers
// that production reaches through a wrapper, tested on their own.
for (const primitive of primitives.unused) console.log(`  unused: ${primitive.name} (${primitive.file})`);
console.log(
    `\n${primitives.testOnly.length} shared primitives only tests import${verbose ? ':' : ', --verbose lists them'}`,
);
if (verbose) for (const primitive of primitives.testOnly) console.log(`    ${primitive.name} (${primitive.file})`);

if (failed.length === 0) process.exit(0);

console.error('\nERROR: code-standards gate exceeded\n');
for (const metric of failed) {
    const files = over.get(metric.id);
    if (files) {
        console.error(`  ${metric.label}, per file:`);
        for (const [path, hits, allowed] of files) console.error(`      ${path}: ${hits} allowed ${allowed}`);
        if (metric.fix) console.error(`      ${metric.fix}`);
        continue;
    }
    console.error(
        `  ${metric.label}: ${counts.get(metric.id)} allowed ${metric.hardZero ? 0 : (baseline[metric.id] ?? 0)}`,
    );
    for (const [path, hits] of [...(breakdown.get(metric.id) ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
        console.error(`      ${String(hits).padStart(4)}  ${path}`);
    }
    if (metric.fix) console.error(`      ${metric.fix}`);
}
console.error('\nSee docs/CODE-STANDARDS.md § Standards gates. Run with --verbose for the full breakdown.');
process.exit(1);
