// Renders the benchmark's README from the results file and the notes beside it, so every number in the README
// comes from the results file and none is typed into it by hand. The notes hold the prose with {{name}} marks; each
// mark becomes a table or a sentence built here from the results. about.md holds the Sheets About page's speed
// section the same way, which this writes into that page with the speed chart beside its media. A quick run prints
// some of the same marks to the terminal.

import * as fs from 'node:fs';
import path from 'node:path';
import type { Verdict } from './correctness';
import { VERDICTS } from './correctness';
import type { Partner } from './coverage';
import type { AppResults, EngineVerdicts, Product, Results, SpeedCell, SpeedRow, SpeedRun } from './run';
import type { EngineName } from './speed';
import { ENGINES, LONG_RUN, median } from './speed';

const HERE = import.meta.dir;
// Our engine's display name; in a table cell its bar is escaped.
const OURS = 'eigen|formula⟩';
const LABELS: Readonly<Record<EngineName, string>> = {
    ours: OURS,
    hyperformula: 'HyperFormula',
    ironcalc: 'IronCalc',
    univer: 'Univer',
};
const PARTNERS: readonly Partner[] = ['hyperformula', 'ironcalc', 'univer'];
const FAMILIES: Readonly<Record<string, string>> = {
    math: 'math',
    statistical: 'statistical',
    date: 'date and time',
    logical: 'logical and information',
    reference: 'lookup and reference',
    text: 'text',
};
const RUNTIMES: Readonly<Record<string, string>> = { bun: 'Bun' };
const PRODUCTS: readonly Product[] = ['eigen', 'google', 'excel', 'onlyoffice', 'collabora'];
const PRODUCT_NAMES: Readonly<Record<Product, string>> = {
    eigen: 'Eigen',
    google: 'Google Sheets',
    excel: 'Excel for the web',
    onlyoffice: 'OnlyOffice',
    collabora: 'Collabora Online',
};

function cell(text: string): string {
    return text.replaceAll('|', '\\|');
}

function number(value: number): string {
    return value.toLocaleString('en');
}

function time(ms: number): string {
    if (ms < 10) return ms.toFixed(2);
    if (ms < 1000) return ms.toFixed(1);
    return number(Math.round(ms));
}

// How many times our median another engine's median is: above 1, ours took less time or memory.
function ratio(theirs: number, ours: number): string {
    const times = theirs / ours;
    return `${times >= 10 ? number(Math.round(times)) : times.toFixed(times >= 1 ? 1 : 2)}×`;
}

function and(items: readonly string[]): string {
    return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function percent(part: number, whole: number): string {
    return `${((100 * part) / whole).toFixed(1)}%`;
}

// A row an engine was too slow for comes again at a tenth of the size, for that engine and ours only.
function label(row: SpeedRow): string {
    if (row.smallerFor === undefined) return row.workload;
    return `${row.workload}, a tenth of the size for ${and(row.smallerFor.map((engine) => LABELS[engine]))}`;
}

function shownCell(found: SpeedCell, memory: boolean): string {
    if (found.status === 'not supported') return 'not supported';
    if (found.status === 'too slow') return `too slow: ${found.note}`;
    if (found.status === 'failed') return 'failed';
    if (found.status !== 'measured' || found.min === undefined || found.median === undefined)
        return `${found.status}${found.note ? `: ${cell(found.note)}` : ''}`;
    const rounds = found.rounds === undefined ? '' : ` (${found.rounds} rounds)`;
    return `${memory ? `${found.median.toFixed(1)} MB` : `${time(found.min)} / ${time(found.median)}`}${rounds}`;
}

function ratioCell(row: SpeedRow, engine: EngineName): string {
    const ours = row.engines.ours.median;
    const theirs = row.engines[engine].median;
    return ours === undefined || theirs === undefined ? '' : ratio(theirs, ours);
}

function speedTable(run: SpeedRun): string {
    const lines = [
        `| workload | ${cell(OURS)} | ${PARTNERS.map((engine) => `${LABELS[engine]} | ratio`).join(' | ')} |`,
        `|---|---|${PARTNERS.map(() => '---|---|').join('')}`,
    ];
    for (const row of run.rows) {
        const shown = (engine: EngineName) => shownCell(row.engines[engine], row.memory);
        const theirs = PARTNERS.map((engine) => `${shown(engine)} | ${ratioCell(row, engine)}`);
        lines.push(`| ${label(row)} | ${shown('ours')} | ${theirs.join(' | ')} |`);
    }
    return lines.join('\n');
}

// The speed chart draws the Bun run, a bar group per full-size workload, and names the groups so.
function bars(run: SpeedRun): { readonly name: string; readonly row: SpeedRow }[] {
    return run.rows.filter((row) => row.smallerFor === undefined).map((row, i) => ({ name: `T${i + 1}`, row }));
}

// Under the README's speed chart: the bar groups an engine has no bar in, and why.
function chartGaps(run: SpeedRun): string {
    return [...tooSlow(run)]
        .map(
            ([engine, labels]) =>
                `${LABELS[engine]} has no bar at ${and(labels)}. One of its runs there took more than two minutes, so we ran it again at a tenth of the size, in a row of its own in the tables below.`,
        )
        .join(' ');
}

// Per engine, the bar groups it has no bar in, since a run of it took too long at the full size.
function tooSlow(run: SpeedRun): Map<Partner, string[]> {
    const gaps = new Map<Partner, string[]>();
    for (const { name, row } of bars(run)) {
        for (const engine of PARTNERS)
            if (row.engines[engine].status === 'too slow') gaps.set(engine, [...(gaps.get(engine) ?? []), name]);
    }
    return gaps;
}

// Per engine, the median time in the load or the edit itself out of the median time of the whole run.
function stepTable(run: SpeedRun): string {
    const lines = [
        `| workload | ${ENGINES.map((engine) => cell(LABELS[engine])).join(' | ')} |`,
        `|---|${ENGINES.map(() => '---').join('|')}|`,
    ];
    for (const row of run.rows) {
        if (row.memory) continue;
        const shown = (engine: EngineName) => {
            const { status, step, median } = row.engines[engine];
            return step === undefined || median === undefined ? status : `${time(step)} of ${time(median)}`;
        };
        lines.push(`| ${label(row)} | ${ENGINES.map(shown).join(' | ')} |`);
    }
    return lines.join('\n');
}

function speedSetup(run: SpeedRun, results: Results): string {
    const version = results.versions[run.runtime];
    const size = run.scale === 1 ? '' : ` Every count is divided by ${run.scale}.`;
    const again = run.load.discarded === 1 ? '1 run was' : `${run.load.discarded} runs were`;
    return `${RUNTIMES[run.runtime]} ${version}, ${run.rounds} rounds, ${run.reps === 1 ? 'one run' : `at most ${run.reps} runs`} per process.${size} The run took ${number(run.seconds)} seconds. The load averages over 1, 5 and 15 minutes were ${run.load.before} at the start and ${run.load.after} at the end. The 1-minute load was at most ${run.load.highest.toFixed(2)} after a kept run, and ${again} taken again because the machine got busy.`;
}

// The workloads where another engine's median is below ours, on one runtime.
function losses(run: SpeedRun, engine: EngineName): SpeedRow[] {
    return run.rows.filter((row) => {
        const ours = row.engines.ours.median;
        const theirs = row.engines[engine].median;
        return ours !== undefined && theirs !== undefined && theirs <= ours;
    });
}

// The lowest and the highest of another engine's ratios to ours, on one runtime.
function compared(run: SpeedRun, engine: EngineName): string {
    const ratios = run.rows.flatMap((row) => {
        const ours = row.engines.ours.median;
        const theirs = row.engines[engine].median;
        return ours === undefined || theirs === undefined ? [] : [theirs / ours];
    });
    const sorted = ratios.sort((a, b) => a - b);
    const shown = (value: number | undefined) => (value === undefined ? '' : ratio(value, 1));
    return `${shown(sorted[0])} to ${shown(sorted.at(-1))}`;
}

// The runs the README shows: Bun's.
function runsOf(results: Results): SpeedRun[] {
    return Object.keys(RUNTIMES).flatMap((runtime) => results.speed[runtime] ?? []);
}

// Which runtime a sentence is about, said only when the README shows more than one.
function onRuntime(results: Results, run: SpeedRun): string {
    return runsOf(results).length === 1 ? '' : ` on ${RUNTIMES[run.runtime]}`;
}

// Who won on every runtime, then per runtime how many times our time each other engine took.
function speedSummary(results: Results): string {
    const runs = runsOf(results);
    const lost = runs.flatMap((run) =>
        PARTNERS.flatMap((engine) =>
            losses(run, engine).map(
                (row) => `${LABELS[engine]} was as fast or faster in ${label(row)}${onRuntime(results, run)}.`,
            ),
        ),
    );
    const won = `${OURS} was faster than the other three in ${lost.length === 0 ? 'every workload each of them ran' : 'most workloads'}.`;
    const ranges = runs.map((run) => {
        const each = PARTNERS.map(
            (engine, i) =>
                `${LABELS[engine]}${i === 0 ? ' took' : ''} ${compared(run, engine)}${i === 0 ? ' as long' : ''}`,
        );
        return runs.length === 1 ? `${and(each)}.` : `On ${RUNTIMES[run.runtime]}, ${and(each)}.`;
    });
    return [won, ...lost, ...ranges].join(' ');
}

// Where the numbers come from: one run, or a run that kept some engines' figures from earlier runs.
function runDates(results: Results): string {
    const kept = new Map<string, string[]>();
    for (const engine of PARTNERS) {
        const date = results.keptFrom?.[engine];
        if (date !== undefined) kept.set(date, [...(kept.get(date) ?? []), LABELS[engine]]);
    }
    if (kept.size === 0) return `The numbers come from one run on ${results.generated}.`;
    const from = [...kept].map(([date, names]) => `those of ${and(names)} from the run on ${date}`);
    return `The numbers come from a run on ${results.generated}, apart from the speed and correctness figures it kept from earlier runs: ${and(from)}.`;
}

// The workloads where another engine was as fast as ours or faster, on any runtime.
function lossList(results: Results): string {
    const lines: string[] = [];
    for (const run of runsOf(results)) {
        for (const engine of PARTNERS) {
            for (const row of losses(run, engine))
                lines.push(
                    `- ${label(row)}${onRuntime(results, run)}: ${LABELS[engine]} took ${ratioCell(row, engine)} of our time.`,
                );
        }
    }
    if (lines.length === 0) return `In speed, none of them was as fast as ${OURS} in any workload.`;
    return `In speed, another engine was as fast or faster in these workloads:\n\n${lines.join('\n')}`;
}

function totals(verdicts: EngineVerdicts): string {
    const all = VERDICTS.reduce((sum, verdict) => sum + verdicts.total[verdict], 0);
    return VERDICTS.map(
        (verdict) => `${number(verdicts.total[verdict])} (${percent(verdicts.total[verdict], all)})`,
    ).join(' | ');
}

function correctness(results: Results): Readonly<Record<string, string>> {
    const found = results.correctness;
    if (found === undefined) throw new Error('No correctness results: run bun run.ts --only correctness');
    const { engines } = found;
    const header = `| engine | rows judged | ${VERDICTS.join(' | ')} | equal where it answered |\n|---|---|---|---|---|---|---|`;
    const total = ENGINES.map((engine) => {
        const { equal, differs } = engines[engine].total;
        const all = VERDICTS.reduce((sum, verdict) => sum + engines[engine].total[verdict], 0);
        return `| ${cell(LABELS[engine])} | ${number(all)} | ${totals(engines[engine])} | ${percent(equal, equal + differs)} |`;
    });
    const files = Object.keys(engines.ours.byFile);
    const families = [...new Set(files.map((file) => FAMILIES[file] ?? 'mixed checks'))];
    const equalIn = (engine: EngineName, family: string) => {
        let equal = 0;
        let all = 0;
        for (const [file, counts] of Object.entries(engines[engine].byFile)) {
            if ((FAMILIES[file] ?? 'mixed checks') !== family) continue;
            equal += counts.equal;
            all += VERDICTS.reduce((sum, verdict: Verdict) => sum + counts[verdict], 0);
        }
        return all === 0 ? 'not judged' : `${percent(equal, all)} of ${number(all)}`;
    };
    const byFamily = [
        `| family | ${ENGINES.map((engine) => cell(LABELS[engine])).join(' | ')} |`,
        `|---|${ENGINES.map(() => '---').join('|')}|`,
        ...families.map((family) => `| ${family} | ${ENGINES.map((engine) => equalIn(engine, family)).join(' | ')} |`),
    ].join('\n');
    const hung = ENGINES.flatMap((engine) =>
        engines[engine].hung.map((formula) => `- ${LABELS[engine]}: \`${formula}\``),
    );
    const equal = (engine: EngineName) => engines[engine].total.equal;
    const judged = (engine: EngineName) => VERDICTS.reduce((sum, verdict) => sum + engines[engine].total[verdict], 0);
    return {
        'correctness-rows': number(found.rows),
        'correctness-unjudged': number(found.unjudged),
        'correctness-totals': `${header}\n${total.join('\n')}`,
        'correctness-families': byFamily,
        hung: hung.length === 0 ? '- None.' : hung.join('\n'),
        'summary-correctness': `Of ${number(found.rows)} answers recorded in Excel, ${OURS} gave Excel's answer on ${percent(equal('ours'), judged('ours'))}, HyperFormula on ${percent(equal('hyperformula'), judged('hyperformula'))}, IronCalc on ${percent(equal('ironcalc'), judged('ironcalc'))} and Univer on ${percent(equal('univer'), judged('univer'))}.`,
    };
}

function coverage(results: Results): Readonly<Record<string, string>> {
    const found = results.coverage;
    if (found === undefined) throw new Error('No coverage results: run bun run.ts --only coverage');
    const { functions } = found;
    const rows = ENGINES.map((engine) => {
        const { excel, other } = functions[engine];
        return `| ${cell(LABELS[engine])} | ${excel} | ${percent(excel, found.excel)} | ${other ?? 'not known'} |`;
    });
    const gaps = PARTNERS.map((engine) => {
        const mine = found.onlyOurs[engine];
        const listed =
            mine.length <= 12 ? `${mine.length}: ${mine.map((name) => `\`${name}\``).join(', ')}` : String(mine.length);
        return `| ${LABELS[engine]} | ${found.onlyTheirs[engine].length} | ${mine.length === 0 ? '0' : listed} |`;
    });
    const yes = (passes: boolean) => (passes ? 'yes' : 'no');
    const features = found.features.map(
        (feature) =>
            `| ${feature.name} | \`${cell(feature.probe)}\` | ${ENGINES.map((engine) => `${yes(feature.passes[engine])} (${cell(feature.answers[engine])})`).join(' | ')} |`,
    );
    return {
        'excel-functions': String(found.excel),
        'coverage-functions': [
            "| engine | Excel's functions it has | share | other names it registers |",
            '|---|---|---|---|',
            ...rows,
        ].join('\n'),
        'coverage-gaps': [
            `| engine | Excel's functions it has and ${cell(OURS)} lacks | Excel's functions ${cell(OURS)} has and it lacks |`,
            '|---|---|---|',
            ...gaps,
        ].join('\n'),
        'coverage-features': [
            `| feature | probe | ${ENGINES.map((engine) => cell(LABELS[engine])).join(' | ')} |`,
            `|---|---|${ENGINES.map(() => '---').join('|')}|`,
            ...features,
        ].join('\n'),
        'summary-coverage': `Of Excel's ${found.excel} functions, ${OURS} has ${functions.ours.excel}, HyperFormula ${functions.hyperformula.excel}, IronCalc ${functions.ironcalc.excel} and Univer ${functions.univer.excel}.`,
    };
}

// A browser figure keeps the decimals it was read with.
function reading(value: number, decimals: number): string {
    return value.toLocaleString('en', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

type AppRow = AppResults['measures'][number]['rows'][number];

// A table row sums up its files: these units over every run of every file, the longest frame of all and the mean of
// the average frames; any other as the mean of each file's median.
const OVER_RUNS: ReadonlyMap<string, { readonly decimals: number; readonly said: string; of(runs: number[]): number }> =
    new Map([
        [
            'average frame, ms',
            {
                decimals: 1,
                said: 'is the mean over every run of',
                of: (runs: number[]) => runs.reduce((sum, frame) => sum + frame, 0) / runs.length,
            },
        ],
        [
            'longest frame, ms',
            { decimals: 0, said: 'is the longest frame in every run of', of: (runs: number[]) => Math.max(...runs) },
        ],
    ]);

// The screen shows a frame every 1000/120 ms, so two times less than that apart are the same frame or the next, and an
// average frame moves by a fraction of a millisecond between runs: below these gaps two figures count as equal.
const FRAME_MS = 1000 / 120;
const AVERAGE_FRAME_MS = 1;
const HIGHER_IS_BETTER: ReadonlySet<string> = new Set(['frames showing values, %']);

function equalBelow(unit: string): number {
    if (unit === 'average frame, ms') return AVERAGE_FRAME_MS;
    return unit.endsWith('ms') ? FRAME_MS : 0;
}

const EQUAL_RULE = `Times less than a frame apart (${FRAME_MS.toFixed(1)} ms at 120 Hz) count as equal, and so do average frames less than ${AVERAGE_FRAME_MS} ms apart.`;

// A row of the tables: a measure and unit over all its files, labelled by the measure's name and the unit.
type Line = { readonly label: string; readonly unit: string; readonly rows: readonly AppRow[] };

function lines(found: AppResults): Line[] {
    return found.measures.flatMap((measure) => {
        const units = [...new Set(measure.rows.map((row) => row.unit))];
        return units.map((unit) => ({
            label: `${measure.name}, ${unit}`,
            unit,
            rows: measure.rows.filter((row) => row.unit === unit),
        }));
    });
}

// A product's figure on a line, or why it has none.
function over(
    line: Line,
    product: Product,
): { readonly value: number; readonly text: string } | { readonly missing: string } {
    const runs: (readonly number[])[] = [];
    for (const row of line.rows) {
        const found = row.figures[product];
        if ('missing' in found) return { missing: found.missing };
        runs.push(found.runs);
    }
    const by = OVER_RUNS.get(line.unit);
    const medians = runs.map((each) => median([...each].sort((a, b) => a - b)));
    const value = by === undefined ? medians.reduce((sum, each) => sum + each, 0) / medians.length : by.of(runs.flat());
    return { value, text: reading(value, by?.decimals ?? 0) };
}

// The best figure on a line, and every figure that counts as equal to it, are the line's winners.
function winners(line: Line): Set<Product> {
    const values = PRODUCTS.flatMap((product) => {
        const found = over(line, product);
        return 'missing' in found ? [] : [{ product, value: found.value }];
    });
    const higher = HIGHER_IS_BETTER.has(line.unit);
    const best = higher ? Math.max(...values.map(({ value }) => value)) : Math.min(...values.map(({ value }) => value));
    return new Set(
        values.filter(({ value }) => Math.abs(value - best) <= equalBelow(line.unit)).map(({ product }) => product),
    );
}

// A figure in a table cell: in bold when it wins its line, with a % sign when the unit is one.
function shown(line: Line, product: Product, won: ReadonlySet<Product>): string {
    const found = over(line, product);
    if ('missing' in found) return found.missing;
    const text = line.unit.endsWith('%') ? `${found.text}%` : found.text;
    return won.has(product) ? `**${text}**` : text;
}

// The README's and the About page's table, short enough for a phone: a row per measure and unit over all its files,
// the figures right-aligned and the winners of each row in bold.
function appTable(found: AppResults): string {
    const rows = lines(found).map((line) => {
        const won = winners(line);
        const label = line.label.replace(/, ms$/, ' (ms)').replace(/, %$/, '');
        return `| ${label} | ${PRODUCTS.map((product) => cell(shown(line, product, won))).join(' | ')} |`;
    });
    return [
        `| Measure | ${PRODUCTS.map((product) => PRODUCT_NAMES[product]).join(' | ')} |`,
        `|---|${PRODUCTS.map(() => '---:').join('|')}|`,
        ...rows,
    ].join('\n');
}

// How the rows sum up their files, in words: what a row of one unit is called, then what its figure is.
function summing(found: AppResults): string {
    const noun = (line: Line) => {
        const name = line.label.split(',')[0];
        return line.unit === 'ms' ? name : `the ${name.toLowerCase()}'s ${line.unit.replace(/, (ms|%)$/, '')}`;
    };
    const upper = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}`;
    const files = (count: number) => (count === 2 ? 'both files' : `all ${count} files`);
    const summed = lines(found).filter((line) => line.rows.length > 1);
    const means = summed.filter((line) => !OVER_RUNS.has(line.unit)).map(noun);
    const overRuns = summed.flatMap((line) => {
        const by = OVER_RUNS.get(line.unit);
        return by === undefined ? [] : [`${upper(noun(line))} ${by.said} ${files(line.rows.length)}.`];
    });
    return [
        ...(means.length === 0
            ? []
            : [`${upper(and(means))} ${means.length === 1 ? 'is' : 'are'} the mean of each file's median.`]),
        ...overRuns,
    ].join(' ');
}

// Per product other than Eigen, the rows where it did better than Eigen by more than counts as equal.
function appLosses(found: AppResults): {
    readonly product: Product;
    readonly lost: { readonly line: Line; readonly ours: string; readonly theirs: string }[];
}[] {
    return PRODUCTS.filter((product) => product !== 'eigen').flatMap((product) => {
        const lost = lines(found).flatMap((line) => {
            const ours = over(line, 'eigen');
            const theirs = over(line, product);
            if ('missing' in ours || 'missing' in theirs) return [];
            const gap = HIGHER_IS_BETTER.has(line.unit) ? theirs.value - ours.value : ours.value - theirs.value;
            return gap > equalBelow(line.unit) ? [{ line, ours: ours.text, theirs: theirs.text }] : [];
        });
        return lost.length === 0 ? [] : [{ product, lost }];
    });
}

// Above the About page's table: Eigen did as well or better in every row, or the rows where another product beat it,
// so the summing up hides no loss.
function appLead(found: AppResults): string {
    const losses = appLosses(found);
    if (losses.length === 0) return 'Eigen was as fast as or faster than all four in every row.';
    const parts = losses.map(
        ({ product, lost }) =>
            `${PRODUCT_NAMES[product]} beat Eigen on ${and(lost.map(({ line }) => line.label.replace(/, ms$/, '')))}.`,
    );
    return ['Eigen was as fast as or faster than all four in most rows.', ...parts].join(' ');
}

// Under the About page's table: how the rows sum up their files, and the rule for equal figures.
function appNote(found: AppResults): string {
    const longest = lines(found).some((line) => line.unit === 'longest frame, ms');
    return [
        `Each figure is the average over the test files${longest ? ', except the longest frame, which is the longest in any run' : ''}.`,
        EQUAL_RULE,
        'The best figure in each row is in bold, and so is every figure equal to it.',
    ].join(' ');
}

// The README's summary of the whole-app block: Eigen against the four, with the rule for equal figures.
function appVerdict(found: AppResults): string {
    const others = and(PRODUCTS.filter((product) => product !== 'eigen').map((product) => PRODUCT_NAMES[product]));
    const losses = appLosses(found);
    const rows = losses.length === 0 ? 'every row' : 'most rows';
    const lost = losses.map(
        ({ product, lost }) =>
            ` ${PRODUCT_NAMES[product]} beat it on ${and(lost.map(({ line }) => line.label.replace(/, ms$/, '')))}.`,
    );
    return `As a whole app in Chrome, Eigen's Sheets was as fast as or faster than ${others} in ${rows}, with times less than a frame apart counted as equal.${lost.join('')}`;
}

// Under the README's table: the rule for equal figures, then every row where another product beat Eigen, with both
// figures.
function appLossList(found: AppResults): string {
    const losses = appLosses(found);
    if (losses.length === 0)
        return `${EQUAL_RULE} Counted so, Eigen did as well or better than all of them in every row.`;
    const each = losses.map(({ product, lost }) => {
        const rows = lost.map(
            ({ line, ours, theirs }) => `${line.label.replace(/, ms$/, '')}, ${theirs} against Eigen's ${ours}`,
        );
        return `${PRODUCT_NAMES[product]} beat Eigen in ${rows.length === 1 ? 'one row' : `${rows.length} rows`}: ${and(rows)}.`;
    });
    return [EQUAL_RULE, ...each].join(' ');
}

function app(results: Results): Readonly<Record<string, string>> {
    const found = appResults(results);
    const how = found.measures.map((measure) => {
        const quirks = PRODUCTS.flatMap((product) => {
            const quirk = measure.quirks?.[product];
            return quirk === undefined ? [] : [`  - ${PRODUCT_NAMES[product]}: ${quirk}`];
        });
        return [`- **${measure.name}.** ${measure.what} ${measure.how}`, ...quirks].join('\n');
    });
    return {
        'app-setup': `Measured on ${found.date} with Eigen at commit ${found.head}, in ${found.browser} on ${found.machine}. ${found.load} ${found.eigen}`,
        'app-versions': `OnlyOffice Docs ${found.versions.onlyoffice} and Collabora Online ${found.versions.collabora} ran from pinned Docker images on the same machine.`,
        'app-files': found.files.map((file) => `- **${file.name}**: ${file.what}`).join('\n'),
        'app-table': appTable(found),
        'app-summing': summing(found),
        'app-how': how.join('\n'),
        'app-losses': appLossList(found),
        'summary-app': appVerdict(found),
    };
}

function appResults(results: Results): AppResults {
    if (results.app === undefined) throw new Error('No app results: results.json lost its app block');
    return results.app;
}

// The workloads where HyperFormula gets settings beyond its default, by setting.
function hyperformulaExtras(run: SpeedRun | undefined): string {
    const workloads = new Map<string, string[]>();
    for (const { name, row } of run === undefined ? [] : bars(run))
        if (row.hyperformula !== '{}')
            workloads.set(row.hyperformula, [...(workloads.get(row.hyperformula) ?? []), name]);
    return and([...workloads].map(([settings, names]) => `\`${settings}\` in ${and(names)}`));
}

export function marks(results: Results): Record<string, string> {
    const speed: Record<string, string> = {};
    const first = Object.values(results.speed)[0];
    for (const [runtime, run] of Object.entries(results.speed)) {
        speed[`speed-${runtime}`] = speedTable(run);
        speed[`steps-${runtime}`] = stepTable(run);
        speed[`setup-${runtime}`] = speedSetup(run, results);
    }
    const bun = results.speed.bun;
    if (bun !== undefined) speed['chart-gaps'] = chartGaps(bun);
    const { machine, versions } = results;
    return {
        ...speed,
        'summary-speed': speedSummary(results),
        ...correctness(results),
        ...coverage(results),
        // A quick run of run.ts has no app block.
        ...(results.app === undefined ? {} : app(results)),
        ours: OURS,
        'run-dates': runDates(results),
        'long-seconds': String(LONG_RUN.ms / 1000),
        'long-rounds': String(LONG_RUN.rounds),
        machine: `${machine.cpu}, ${machine.cores} cores, ${machine.memoryGb} GB, ${machine.os}`,
        versions: `Bun ${versions.bun}, HyperFormula ${versions.hyperformula}, IronCalc ${versions.ironcalc}, Univer ${versions.univer}`,
        workloads: (first === undefined ? [] : bars(first))
            .map(
                ({ name, row }) =>
                    `- **${name}: ${row.workload[0].toUpperCase()}${row.workload.slice(1)}.** ${row.what}`,
            )
            .join('\n'),
        'lookup-config': hyperformulaExtras(first),
        losses: lossList(results),
        'hyperformula-config': JSON.stringify(results.hyperformulaConfig, null, 2),
    };
}

// A time in words: milliseconds below a second, else seconds.
function spoken(ms: number, decimals: number): string {
    return ms < 1000 ? `${number(Math.round(ms))} ms` : `${(ms / 1000).toFixed(decimals)} s`;
}

// The marks of the Sheets About page's speed section, which about.md holds: the full-size exact VLOOKUPs of the Bun
// run, ours and every engine that finished them, the speed chart's bar groups, and the whole app's open and paste.
function aboutMarks(results: Results): Record<string, string> {
    const bun = results.speed.bun;
    const lookup = bun?.rows.find((row) => row.workload.startsWith('exact VLOOKUP') && row.smallerFor === undefined);
    const ours = lookup?.engines.ours.median;
    if (bun === undefined || lookup === undefined || ours === undefined)
        throw new Error('No Bun run of the exact VLOOKUPs: the About page quotes it and the chart draws it');
    // An engine too slow to time again at this size still has its one run.
    const theirs = PARTNERS.flatMap((engine) => {
        const { median, seconds } = lookup.engines[engine];
        if (median !== undefined) return [{ engine, said: spoken(median, 0) }];
        return seconds === undefined ? [] : [{ engine, said: `${seconds} s (one run)` }];
    });
    const took = theirs.map(({ engine, said }) => `${LABELS[engine]} ${said}`);
    const gaps = [...tooSlow(bun)].map(
        ([engine, labels]) =>
            ` ${LABELS[engine]} has no bars for ${and(labels)}: a single run there took over two minutes, so it was timed at a tenth of the size instead.`,
    );
    const beaten = PARTNERS.some((engine) => losses(bun, engine).length > 0);
    const groups = bars(bun);
    const found = appResults(results);
    const open = lines(found).find((line) => line.label === 'Open, ms');
    const paste = lines(found).find((line) => line.label === 'Paste and recalc, ms');
    if (open === undefined || paste === undefined)
        throw new Error('The app block lost the open or the paste the About page quotes');
    // Eigen's figure on a line, and the range of the other products measured.
    const against = (line: Line) => {
        const ours = over(line, 'eigen');
        const theirs = PRODUCTS.filter((product) => product !== 'eigen').flatMap((product) => {
            const found = over(line, product);
            return 'missing' in found ? [] : [found.value];
        });
        if ('missing' in ours || theirs.length === 0)
            throw new Error(`The About page compares Eigen with the others on ${line.label}`);
        return {
            ours: spoken(ours.value, 1),
            theirs: `${spoken(Math.min(...theirs), 1)} to ${spoken(Math.max(...theirs), 1)}`,
        };
    };
    const opens = against(open);
    const pastes = against(paste);
    return {
        'lookup-ours': spoken(ours, 0),
        'lookup-theirs': took.length === 0 ? '' : `, ${and(took)}`,
        'engines-won': `Eigen was the fastest of the four in ${beaten ? 'most workloads' : 'every workload'}.`,
        'bar-gaps': gaps.join(''),
        'bar-first': groups[0].name,
        'bar-last': groups.at(-1)?.name ?? '',
        'bar-names': groups
            .map(({ name, row }) => `- **${name}:** ${row.workload[0].toUpperCase()}${row.workload.slice(1)}`)
            .join('\n'),
        'app-about-lead': appLead(found),
        'app-about-figures': `With the app already in the browser's cache, Eigen opens a workbook in ${opens.ours}, where the others take ${opens.theirs}. Eigen recalculates a paste of 10,000 rows of ten numbers in ${pastes.ours}, where the others take ${pastes.theirs}.`,
        'app-about-table': appTable(found),
        'app-about-note': appNote(found),
    };
}

// The text with each {{name}} mark replaced by its value. A mark the text uses and the values lack stops the render.
function filled(text: string, values: Readonly<Record<string, string>>): string {
    return text.replace(/\{\{([a-z-]+)\}\}/g, (_, name: string) => {
        const value = values[name];
        if (value === undefined) throw new Error(`The text uses {{${name}}}, which the results do not give`);
        return value;
    });
}

if (import.meta.main) {
    const results: Results = JSON.parse(fs.readFileSync(path.join(HERE, 'results.json'), 'utf8'));
    const values = { ...marks(results), ...aboutMarks(results) };
    const read = (name: string) => fs.readFileSync(path.join(HERE, name), 'utf8');
    fs.writeFileSync(path.join(HERE, 'README.md'), filled(read('notes.md'), values));
    console.log(`wrote ${path.join(HERE, 'README.md')}`);

    // The About page's section runs from about.md's first line to its last.
    const section = filled(read('about.md'), values).trimEnd();
    const begin = section.slice(0, section.indexOf('\n'));
    const end = section.slice(section.lastIndexOf('\n') + 1);
    const index = path.join(HERE, '../../../apps/index');
    const about = path.join(index, 'src/data/about/sheets.md');
    const page = fs.readFileSync(about, 'utf8');
    const from = page.indexOf(begin);
    const to = page.indexOf(end);
    if (from === -1 || to < from) throw new Error(`${about} lost the lines that mark the benchmark's section`);
    fs.writeFileSync(about, `${page.slice(0, from)}${section}${page.slice(to + end.length)}`);
    const chart = path.join(index, 'public/data/about/media/sheets-speed.svg');
    fs.copyFileSync(path.join(HERE, 'speed.svg'), chart);
    console.log(`wrote ${about} and ${chart}`);
}
