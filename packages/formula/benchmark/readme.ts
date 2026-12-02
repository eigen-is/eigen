// Renders the benchmark's README from the results file and the notes beside it, so every number in the README
// comes from the results file and none is typed into it by hand. The notes hold the prose with {{name}} marks; each
// mark becomes a table or a sentence built here from the results. A mark the notes use and this file lacks stops the
// render. It also writes most of the Sheets About page's speed section, with a shorter whole-app table, and copies
// the speed chart beside that page's media. A quick run prints some of the same marks to the terminal.

import * as fs from 'node:fs';
import path from 'node:path';
import { ABOUT_MEDIA } from '../../../apps/index/src/content/about-media';
import type { Verdict } from './correctness';
import { VERDICTS } from './correctness';
import type { Partner } from './coverage';
import type { AppFigure, AppResults, EngineVerdicts, Product, Results, SpeedCell, SpeedRow, SpeedRun } from './run';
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
const RUNTIMES: Readonly<Record<string, string>> = { bun: 'Bun', node: 'Node' };
const PRODUCTS: readonly Product[] = ['eigen', 'google', 'excel'];
const PRODUCT_NAMES: Readonly<Record<Product, string>> = {
    eigen: 'Eigen',
    google: 'Google Sheets',
    excel: 'Excel for the web',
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
    if (found.status === 'not run') return 'not run at this size';
    if (found.status === 'too slow') return `too slow: ${found.note}; see the row at a tenth of the size`;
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

// The README's key under the speed chart: every engine's ratio per bar group. run.ts appends the rows at a tenth of
// the size in the order of the rows they repeat.
function chartKey(run: SpeedRun): { readonly table: string; readonly gaps: string } {
    const smaller = run.rows.filter((row) => row.smallerFor !== undefined);
    const keyed = bars(run);
    const repeated = keyed.filter(({ row }) => PARTNERS.some((engine) => row.engines[engine].status === 'too slow'));
    const lines = keyed.map(({ name, row }) => {
        const cells = PARTNERS.map((engine) => {
            const found = row.engines[engine];
            if (found.status === 'measured') return ratioCell(row, engine);
            if (found.status !== 'too slow') return found.status;
            const again = smaller[repeated.findIndex((bar) => bar.row === row)];
            return `${ratioCell(again, engine)} at 1/10 size`;
        });
        return `| ${name} | ${row.workload} | ${ratio(1, 1)} | ${cells.join(' | ')} |`;
    });
    const table = [
        `| | workload | ${cell(OURS)} | ${PARTNERS.map((engine) => LABELS[engine]).join(' | ')} |`,
        `|---|---|---:|${PARTNERS.map(() => '---:|').join('')}`,
        ...lines,
    ].join('\n');
    const missing = [...tooSlow(run)].map(
        ([engine, labels]) =>
            `${LABELS[engine]} has no bar at ${and(labels)}: one of its runs took more than two minutes at the full size, so it ran again at a tenth of the size, and the key gives its ratio there.`,
    );
    return { table, gaps: missing.join(' ') };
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
    return `${RUNTIMES[run.runtime]} ${version}:${size} ${run.rounds} rounds, ${run.reps === 1 ? 'one run' : `at most ${run.reps} runs`} in each process. The load averages over 1, 5 and 15 minutes were ${run.load.before} when the run started, before it waited for a quiet machine, and ${run.load.after} at its end; the highest 1-minute load seen after a kept run was ${run.load.highest.toFixed(2)}, and ${run.load.discarded} runs were taken again because the machine got busy during them. The run took ${number(run.seconds)} seconds.`;
}

// The workloads where another engine's median is below ours, on one runtime.
function losses(run: SpeedRun, engine: EngineName): SpeedRow[] {
    return run.rows.filter((row) => {
        const ours = row.engines.ours.median;
        const theirs = row.engines[engine].median;
        return ours !== undefined && theirs !== undefined && theirs <= ours;
    });
}

function compared(
    run: SpeedRun,
    engine: EngineName,
): { readonly count: number; readonly low: string; readonly high: string } {
    const ratios = run.rows.flatMap((row) => {
        const ours = row.engines.ours.median;
        const theirs = row.engines[engine].median;
        return ours === undefined || theirs === undefined ? [] : [theirs / ours];
    });
    const sorted = ratios.sort((a, b) => a - b);
    const shown = (value: number | undefined) => (value === undefined ? '' : ratio(value, 1));
    return { count: sorted.length, low: shown(sorted[0]), high: shown(sorted[sorted.length - 1]) };
}

function speedSummary(run: SpeedRun): string {
    const parts = PARTNERS.map((engine) => {
        const { count, low, high } = compared(run, engine);
        const lost = losses(run, engine);
        const faster = `${OURS} was faster than ${LABELS[engine]} in ${count - lost.length} of the ${count} workloads both ran, where ${LABELS[engine]} took from ${low} to ${high} of our time`;
        return lost.length === 0
            ? faster
            : `${faster}; ${LABELS[engine]} was as fast or faster in: ${lost.map(label).join('; ')}`;
    });
    return `Speed on ${RUNTIMES[run.runtime]}: ${parts.join('. ')}.`;
}

// Where the numbers come from: one run, or a run that kept some engines' figures from earlier runs.
function runDates(results: Results): string {
    const kept = new Map<string, string[]>();
    for (const engine of PARTNERS) {
        const date = results.keptFrom?.[engine];
        if (date !== undefined) kept.set(date, [...(kept.get(date) ?? []), LABELS[engine]]);
    }
    if (kept.size === 0) return `The numbers below come from one run on ${results.generated}.`;
    const from = [...kept].map(([date, names]) => `those of ${and(names)} from the run on ${date}`);
    return `The numbers below come from a run on ${results.generated}, apart from the speed and correctness figures it kept from earlier runs: ${and(from)}.`;
}

function lossList(results: Results): string {
    const lines: string[] = [];
    for (const run of Object.values(results.speed)) {
        for (const engine of PARTNERS) {
            for (const row of losses(run, engine))
                lines.push(
                    `- ${RUNTIMES[run.runtime]}, ${label(row)}: ${LABELS[engine]} took ${ratioCell(row, engine)} of our time.`,
                );
        }
    }
    return lines.length === 0 ? `- None: ${OURS} was faster in every workload that ran in both.` : lines.join('\n');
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
        'summary-correctness': `Correctness: of ${number(found.rows)} answers recorded in Excel, ${OURS} gave Excel's answer on ${percent(equal('ours'), judged('ours'))}, HyperFormula on ${percent(equal('hyperformula'), judged('hyperformula'))}, IronCalc on ${percent(equal('ironcalc'), judged('ironcalc'))} and Univer on ${percent(equal('univer'), judged('univer'))}.`,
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
        'summary-coverage': `Coverage: of Excel's ${found.excel} functions, ${OURS} has ${functions.ours.excel}, HyperFormula ${functions.hyperformula.excel}, IronCalc ${functions.ironcalc.excel} and Univer ${functions.univer.excel}.`,
    };
}

// A browser figure keeps the decimals it was read with.
function reading(value: number, decimals: number): string {
    return value.toLocaleString('en', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function windowText([from, to]: readonly [number, number]): string {
    return from === 0 ? `at most ${number(to)}` : `${number(from)}–${number(to)}`;
}

// The median and every run; for screenshot timing, the run whose window lies in the middle and every window. The
// About page's narrow column shows the first part alone.
function figure(found: AppFigure, narrow: boolean): string {
    if ('missing' in found) return found.missing;
    if ('runs' in found) {
        const sorted = [...found.runs].sort((a, b) => a - b);
        const decimals = sorted.some((run) => !Number.isInteger(run)) ? 1 : 0;
        const shown = (value: number) => reading(value, decimals);
        return narrow ? shown(median(sorted)) : `${shown(median(sorted))} (${sorted.map(shown).join(', ')})`;
    }
    const sorted = middleFirst(found.windows);
    const middle = windowText(sorted[(sorted.length - 1) >> 1]);
    if (narrow) return middle;
    return sorted.length === 1 ? `${middle} (one run)` : `${middle} (${sorted.map(windowText).join(', ')})`;
}

function middleFirst(windows: readonly (readonly [number, number])[]): (readonly [number, number])[] {
    return [...windows].sort((a, b) => a[0] + a[1] - b[0] - b[1]);
}

// The README's table, a row per measure and file, or the About page's, short enough for a phone: one label column
// and a row per measure and unit over all its files.
function appTable(found: AppResults, narrow: boolean): string {
    const rows = narrow
        ? [...aboutRows(found)].map(
              ([label, rows]) =>
                  `| ${label} | ${PRODUCTS.map((product) => cell(overFiles(rows, product))).join(' | ')} |`,
          )
        : found.measures.flatMap((measure) =>
              measure.rows.map(
                  (row) =>
                      `| ${measure.name} | ${row.file} | ${row.unit} | ${PRODUCTS.map((product) => cell(figure(row.figures[product], false))).join(' | ')} |`,
              ),
          );
    const products = PRODUCTS.map((product) => PRODUCT_NAMES[product]);
    return [
        `| ${narrow ? 'Measure' : 'row | file | unit'} | ${products.join(' | ')} |`,
        `|${narrow ? '---|' : '---|---|---|'}${PRODUCTS.map(() => '---').join('|')}|`,
        ...rows,
    ].join('\n');
}

type AppRow = AppResults['measures'][number]['rows'][number];

// The About page shows these units over every run of every file rather than as the mean of the medians: the longest
// frame of all, and frames per second as the mean time of a frame.
const OVER_RUNS: ReadonlyMap<
    string,
    { readonly label: string; readonly decimals: number; of(runs: number[]): number }
> = new Map([
    [
        'frames per second',
        {
            label: 'average frame, ms',
            decimals: 1,
            of: (runs: number[]) => runs.reduce((sum, fps) => sum + 1000 / fps, 0) / runs.length,
        },
    ],
    ['longest frame, ms', { label: 'longest frame, ms', decimals: 0, of: (runs: number[]) => Math.max(...runs) }],
]);

// The About page's rows by label, the measure's name up to its comma and the unit, so "Open, cold" and "Open, warm"
// on every file share one.
function aboutRows(found: AppResults): Map<string, AppRow[]> {
    const groups = new Map<string, AppRow[]>();
    for (const measure of found.measures) {
        for (const row of measure.rows) {
            const label = `${measure.name.split(',')[0]}, ${OVER_RUNS.get(row.unit)?.label ?? row.unit}`;
            groups.set(label, [...(groups.get(label) ?? []), row]);
        }
    }
    return groups;
}

// A product's figure over the rows: the mean of its medians, or a figure over every run, or, when a row has no runs,
// that row's figure.
function overFiles(rows: readonly AppRow[], product: Product): string {
    const runs: (readonly number[])[] = [];
    for (const row of rows) {
        const found = row.figures[product];
        if (!('runs' in found)) return figure(found, true);
        runs.push(found.runs);
    }
    const over = OVER_RUNS.get(rows[0].unit);
    if (over !== undefined) return reading(over.of(runs.flat()), over.decimals);
    const medians = runs.map((each) => median([...each].sort((a, b) => a - b)));
    return reading(medians.reduce((sum, value) => sum + value, 0) / medians.length, 0);
}

// One number per figure to compare products by: the median, or the middle of the middle window.
function typical(found: AppFigure): number | undefined {
    if ('missing' in found) return undefined;
    if ('runs' in found) return median([...found.runs].sort((a, b) => a - b));
    const windows = middleFirst(found.windows);
    const [from, to] = windows[(windows.length - 1) >> 1];
    return (from + to) / 2;
}

// Under the About page's table: how its rows sum up their files, then every row of the README's table where Google
// Sheets or Excel for the web did better than Eigen, so the summing up hides no loss.
function appSummary(found: AppResults): string {
    const averages = new Set<string>();
    const overRuns = new Map<string, number>();
    for (const [label, rows] of aboutRows(found)) {
        const family = label.split(',')[0];
        if (OVER_RUNS.has(rows[0].unit)) overRuns.set(family, new Set(rows.map((row) => row.file)).size);
        else if (rows.length > 1) averages.add(family);
    }
    const over = [...overRuns].map(
        ([family, files]) => `${family} is over every run of ${files === 2 ? 'both files' : `all ${files} files`}.`,
    );
    const summed = [
        ...(averages.size === 0
            ? []
            : [`${and([...averages])} ${averages.size === 1 ? 'is' : 'are'} the average over the files.`]),
        ...over,
        'The full table is in the benchmark README.',
    ];
    const rows = found.measures.flatMap((measure) => measure.rows.map((row) => ({ measure, row })));
    const parts = PRODUCTS.filter((product) => product !== 'eigen').flatMap((product) => {
        const lost = rows.filter(({ row }) => {
            const ours = typical(row.figures.eigen);
            const theirs = typical(row.figures[product]);
            if (ours === undefined || theirs === undefined) return false;
            return row.unit === 'frames per second' ? theirs > ours : theirs < ours;
        });
        if (lost.length === 0) return [];
        const named = lost.map(({ measure, row }) => `${row.file} (${measure.name})`);
        return [`There, ${PRODUCT_NAMES[product]} did better than Eigen on ${and(named)}.`];
    });
    return [...summed, ...(parts.length === 0 ? ['There, Eigen did as well or better in every row.'] : parts)].join(
        ' ',
    );
}

function app(results: Results): Readonly<Record<string, string>> {
    const found = appResults(results);
    // Products timed the same way in a row share one line.
    const how = found.measures.map((measure) => {
        const ways = new Map<string, string[]>();
        for (const product of PRODUCTS)
            ways.set(measure.how[product], [...(ways.get(measure.how[product]) ?? []), PRODUCT_NAMES[product]]);
        const lines = [...ways].map(([way, names]) => `  - ${and(names)}: ${way}`);
        return `- **${measure.name}.** ${measure.what}\n${lines.join('\n')}`;
    });
    return {
        'app-setup': `Measured on ${found.date} with Eigen at commit ${found.head}, in ${found.browser} on ${found.machine}. ${found.load} ${found.eigen}`,
        'app-files': found.files.map((file) => `- **${file.name}**: ${file.what}`).join('\n'),
        'app-table': appTable(found, false),
        'app-how': how.join('\n'),
    };
}

function appResults(results: Results): AppResults {
    if (results.app === undefined) throw new Error('No app results: results.json lost its app block');
    return results.app;
}

export function marks(results: Results): Record<string, string> {
    const speed: Record<string, string> = {};
    const first = Object.values(results.speed)[0];
    for (const [runtime, run] of Object.entries(results.speed)) {
        speed[`speed-${runtime}`] = speedTable(run);
        speed[`steps-${runtime}`] = stepTable(run);
        speed[`setup-${runtime}`] = speedSetup(run, results);
        speed[`summary-speed-${runtime}`] = speedSummary(run);
    }
    const bun = results.speed.bun;
    if (bun !== undefined) {
        const { table, gaps } = chartKey(bun);
        speed['chart-key'] = table;
        speed['chart-gaps'] = gaps;
    }
    const { machine, versions } = results;
    return {
        ...speed,
        ...correctness(results),
        ...coverage(results),
        ...app(results),
        ours: OURS,
        'run-dates': runDates(results),
        'long-seconds': String(LONG_RUN.ms / 1000),
        'long-rounds': String(LONG_RUN.rounds),
        machine: `${machine.cpu}, ${machine.cores} cores, ${machine.memoryGb} GB, ${machine.os}`,
        versions: `Bun ${versions.bun}, Node ${versions.node.replace(/^v/, '')}, HyperFormula ${versions.hyperformula}, IronCalc ${versions.ironcalc}, Univer ${versions.univer}`,
        workloads: (first?.rows ?? [])
            .filter((row) => row.smallerFor === undefined)
            .map((row) => `- **${row.workload}.** ${row.what}`)
            .join('\n'),
        'lookup-config': JSON.stringify(
            Object.fromEntries(
                (first?.rows ?? [])
                    .filter((row) => row.hyperformula !== '{}' && row.smallerFor === undefined)
                    .map((row) => [row.workload, JSON.parse(row.hyperformula)]),
            ),
        ),
        losses: lossList(results),
        'hyperformula-config': JSON.stringify(results.hyperformulaConfig, null, 2),
    };
}

// The Sheets About page holds most of its speed section between these two lines, and the speed chart beside its
// other media.
const ABOUT_BEGIN =
    "<!-- From here to the closing line, the formula benchmark's readme.ts writes this from its results.json. -->";
const ABOUT_END = '<!-- End of what readme.ts writes. -->';
const README_APP =
    'https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md#the-whole-app-against-google-sheets-and-excel-for-the-web';

// The About page's names, shorter than the README's.
const SAID: Readonly<Record<Product, string>> = { eigen: 'Eigen', google: 'Google Sheets', excel: 'Excel' };

// A time in words: milliseconds below a second, else seconds.
function spoken(ms: number, decimals: number): string {
    return ms < 1000 ? `${number(Math.round(ms))} ms` : `${(ms / 1000).toFixed(decimals)} s`;
}

// The About page's example from the speed run: the full-size exact lookups, ours and every engine that finished them.
function lookups(run: SpeedRun): string[] {
    return run.rows.flatMap((row) => {
        const sized = /^exact VLOOKUP, ([\d,]+) over ([\d,]+) rows$/.exec(row.workload);
        const ours = row.engines.ours.median;
        if (sized === null || row.smallerFor !== undefined || ours === undefined) return [];
        // An engine too slow to time again at this size still has its one run, which its note gives in seconds.
        const theirs = PARTNERS.flatMap((engine) => {
            const found = row.engines[engine];
            if (found.median !== undefined) return [{ engine, said: spoken(found.median, 0) }];
            const once = found.status === 'too slow' ? /took ([\d.]+) s/.exec(found.note ?? '') : null;
            return once === null ? [] : [{ engine, said: `${once[1]} s for one run` }];
        });
        const named = theirs.map(({ engine, said }, i) => `${LABELS[engine]}${i === 0 ? ' took' : ''} ${said}`);
        const ourTime = `${sized[1]} exact VLOOKUPs over ${sized[2]} rows took us ${spoken(ours, 0)}.`;
        return named.length === 0 ? [ourTime] : [ourTime, `${and(named)}.`];
    });
}

// The About page's two examples from the whole-app table: the test workbook's cold open, and the paste.
function appExamples(found: AppResults): string[] {
    const open = found.measures
        .find((measure) => measure.name === 'Open, cold')
        ?.rows.find((row) => row.file === 'test');
    const paste = found.measures.find((measure) => measure.name === 'Paste and recalc');
    const pasted = paste === undefined ? null : /^Paste (.+?) into /.exec(paste.what);
    if (open === undefined || paste === undefined || pasted === null)
        throw new Error("The app block lost test's cold open or the paste the About page quotes");
    const counted = /([\d,]+) of them formulas/.exec(found.files.find((file) => file.name === 'test')?.what ?? '');
    const opens = PRODUCTS.flatMap((product) => {
        const value = typical(open.figures[product]);
        return value === undefined ? [] : [`${spoken(value, 1)} in ${SAID[product]}`];
    });
    const takes = PRODUCTS.flatMap((product) => {
        const found = paste.rows[0].figures[product];
        const value = typical(found);
        if (value === undefined) return [];
        const time = 'windows' in found ? `about ${(value / 1000).toFixed(1)} s` : `${number(Math.round(value))} ms`;
        return [`${SAID[product]} ${time}`];
    });
    return [
        `${counted === null ? 'Our test workbook' : `A workbook with ${counted[1]} formulas`} opens in ${and(opens)}.`,
        `Pasting ${pasted[1]} and recalculating takes ${and(takes)}.`,
    ];
}

// The Sheets About page's speed section from its third paragraph on: the engines and the chart, the names of the
// chart's bar groups folded away until the reader opens them, then the whole app against Google Sheets and Excel.
function aboutSheets(results: Results): string {
    const bun = results.speed.bun;
    if (bun === undefined) throw new Error('No Bun speed results: the speed chart draws the Bun run');
    const named = bars(bun);
    const found = appResults(results);
    const gaps = [...tooSlow(bun)].map(
        ([engine, labels]) =>
            `${LABELS[engine]} has no bar at ${and(labels)}: one run there took more than two minutes, so it was timed at a tenth of the size.`,
    );
    return [
        ABOUT_BEGIN,
        [
            'We compared it with three open source engines that run in JavaScript. [HyperFormula](https://hyperformula.handsontable.com/) and [Univer](https://univer.ai/) are written in TypeScript. [IronCalc](https://www.ironcalc.com/) is written in Rust and runs in the browser as WebAssembly. Each bar shows how many times longer an engine took than ours for the same job. Lower is better.',
            ...lookups(bun),
            ...gaps,
        ].join(' '),
        `![Calculation time of HyperFormula, IronCalc and Univer, with ours as 1×](${ABOUT_MEDIA}/sheets-speed.svg)`,
        `<details>\n<summary>What ${named[0].name} to ${named.at(-1)?.name} are</summary>\n\n${named.map(({ name, row }) => `- **${name}** ${row.workload}`).join('\n')}\n\n</details>`,
        'A fast engine is not enough. In the editor the engine runs in a web worker, off the thread that paints the grid. The grid paints from its own copy of the cells, so scrolling never waits for a recalculation. What you type shows at once, and the formulas it changes follow a moment later.',
        [
            `The real standard is of course Google Sheets and Microsoft Excel. So we timed [the whole app](${README_APP}) against Google Sheets and Excel for the web, on the same files, in one Chrome on one machine.`,
            ...appExamples(found),
        ].join(' '),
        appTable(found, true),
        appSummary(found),
        ABOUT_END,
    ].join('\n\n');
}

if (import.meta.main) {
    const results: Results = JSON.parse(fs.readFileSync(path.join(HERE, 'results.json'), 'utf8'));
    const notes = fs.readFileSync(path.join(HERE, 'notes.md'), 'utf8');
    const values = marks(results);
    const readme = notes.replace(/\{\{([a-z-]+)\}\}/g, (_, name: string) => {
        const value = values[name];
        if (value === undefined) throw new Error(`The notes use {{${name}}}, which the results do not give`);
        return value;
    });
    fs.writeFileSync(path.join(HERE, 'README.md'), readme);
    console.log(`wrote ${path.join(HERE, 'README.md')}`);

    const index = path.join(HERE, '../../../apps/index');
    const about = path.join(index, 'src/data/about/sheets.md');
    const page = fs.readFileSync(about, 'utf8');
    const begin = page.indexOf(ABOUT_BEGIN);
    const end = page.indexOf(ABOUT_END);
    if (begin === -1 || end < begin) throw new Error(`${about} lost the lines that mark the benchmark's table`);
    fs.writeFileSync(about, `${page.slice(0, begin)}${aboutSheets(results)}${page.slice(end + ABOUT_END.length)}`);
    const chart = path.join(index, 'public', ABOUT_MEDIA, 'sheets-speed.svg');
    fs.copyFileSync(path.join(HERE, 'speed.svg'), chart);
    console.log(`wrote ${about} and ${chart}`);
}
