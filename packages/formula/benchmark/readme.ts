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
import type {
    AppFigure,
    AppMeasure,
    AppResults,
    EngineVerdicts,
    Product,
    Results,
    SpeedCell,
    SpeedRow,
    SpeedRun,
} from './run';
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
const PRODUCTS: readonly Product[] = ['eigen', 'google', 'excel', 'onlyoffice', 'collabora'];
// The About page compares Eigen with the two hosted suites only.
const ABOUT_PRODUCTS: readonly Product[] = ['eigen', 'google', 'excel'];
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

// The runs in the order the README shows them: Bun, then Node.
function runsOf(results: Results): SpeedRun[] {
    return Object.keys(RUNTIMES).flatMap((runtime) => results.speed[runtime] ?? []);
}

// Who won on every runtime, then per runtime how many times our time each other engine took.
function speedSummary(results: Results): string {
    const runs = runsOf(results);
    const lost = runs.flatMap((run) =>
        PARTNERS.flatMap((engine) =>
            losses(run, engine).map(
                (row) => `${LABELS[engine]} was as fast or faster in ${label(row)} on ${RUNTIMES[run.runtime]}.`,
            ),
        ),
    );
    const runtimes = and(runs.map((run) => RUNTIMES[run.runtime]));
    const won = `${OURS} was faster than the other three in ${lost.length === 0 ? 'every workload each of them ran' : 'most workloads'}, on ${runtimes}.`;
    const ranges = runs.map((run) => {
        const each = PARTNERS.map(
            (engine, i) =>
                `${LABELS[engine]}${i === 0 ? ' took' : ''} ${compared(run, engine)}${i === 0 ? ' as long' : ''}`,
        );
        return `On ${RUNTIMES[run.runtime]}, ${and(each)}.`;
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
                    `- On ${RUNTIMES[run.runtime]}, ${label(row)}: ${LABELS[engine]} took ${ratioCell(row, engine)} of our time.`,
                );
        }
    }
    if (lines.length === 0)
        return `In speed, none of them was as fast as ${OURS} in any workload, on ${and(runsOf(results).map((run) => RUNTIMES[run.runtime]))}.`;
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
    const shown = narrow ? ABOUT_PRODUCTS : PRODUCTS;
    const rows = narrow
        ? [...aboutRows(found)].map(
              ([label, rows]) =>
                  `| ${label.replace(/, ms$/, ' (ms)')} | ${shown.map((product) => cell(overFiles(rows, product))).join(' | ')} |`,
          )
        : found.measures.flatMap((measure) =>
              measure.rows.map(
                  (row) =>
                      `| ${measure.name} | ${row.file} | ${row.unit} | ${shown.map((product) => cell(figure(row.figures[product], false))).join(' | ')} |`,
              ),
          );
    const products = shown.map((product) => PRODUCT_NAMES[product]);
    return [
        `| ${narrow ? 'Measure' : 'row | file | unit'} | ${products.join(' | ')} |`,
        `|${narrow ? '---|' : '---|---|---|'}${shown.map(() => '---').join('|')}|`,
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
        ([family, files]) => `${family} covers every run of ${files === 2 ? 'both files' : `all ${files} files`}.`,
    );
    const summed = [
        ...(averages.size === 0
            ? []
            : [`${and([...averages])} ${averages.size === 1 ? 'is' : 'are'} averaged across the test files.`]),
        ...over,
        'The full breakdown and methodology are in the benchmark README.',
    ];
    const losses = appLosses(found, ABOUT_PRODUCTS);
    if (losses.length === 0) return [...summed, 'There, Eigen did as well or better in every row.'].join(' ');
    const caveat = losses.length === 1 && losses[0].lost.length === 1 ? 'One caveat:' : 'Caveats:';
    const parts = losses.map(
        ({ product, lost }) =>
            `${PRODUCT_NAMES[product]} still beat Eigen on ${and(lost.map(({ measure, row }) => `${row.file} (${measure.name})`))}.`,
    );
    return [...summed, caveat, ...parts].join(' ');
}

// Under the README's table: every row where another product beat Eigen, with both figures.
function appLossList(found: AppResults): string {
    const losses = appLosses(found, PRODUCTS);
    if (losses.length === 0) return 'Eigen did as well or better than all of them in every row.';
    return losses
        .map(({ product, lost }) => {
            const rows = lost.map(({ measure, row }) => {
                // A unit such as "longest frame, ms" names the quantity, which reads before the figure.
                const [name, unit] = row.unit.includes(', ') ? row.unit.split(', ') : ['', row.unit];
                const theirs = `${name} ${figure(row.figures[product], true)} ${unit}`.trim();
                return `"${measure.name}" on ${row.file}, ${theirs} against Eigen's ${figure(row.figures.eigen, true)} ${unit}`;
            });
            return `${PRODUCT_NAMES[product]} beat Eigen in ${rows.length === 1 ? 'one row' : `${rows.length} rows`}: ${and(rows)}.`;
        })
        .join(' ');
}

// Per product other than Eigen, the rows where it did better than Eigen.
function appLosses(
    found: AppResults,
    products: readonly Product[],
): { readonly product: Product; readonly lost: { readonly measure: AppMeasure; readonly row: AppRow }[] }[] {
    const rows = found.measures.flatMap((measure) => measure.rows.map((row) => ({ measure, row })));
    return products
        .filter((product) => product !== 'eigen')
        .flatMap((product) => {
            const lost = rows.filter(({ row }) => {
                const ours = typical(row.figures.eigen);
                const theirs = typical(row.figures[product]);
                if (ours === undefined || theirs === undefined) return false;
                return row.unit === 'frames per second' ? theirs > ours : theirs < ours;
            });
            return lost.length === 0 ? [] : [{ product, lost }];
        });
}

function app(results: Results): Readonly<Record<string, string>> {
    const found = appResults(results);
    const hosted = found.selfHosted;
    // Products timed the same way in a row share one line, and a way an earlier row gave is named, not repeated.
    const said = new Map<string, string>();
    const how = found.measures.map((measure) => {
        const ways = new Map<string, string[]>();
        for (const product of PRODUCTS)
            ways.set(measure.how[product], [...(ways.get(measure.how[product]) ?? []), PRODUCT_NAMES[product]]);
        const lines = [...ways].map(([way, names]) => {
            const earlier = said.get(way);
            said.set(way, earlier ?? measure.name);
            return `  - ${and(names)}: ${earlier === undefined ? way : `as for ${earlier}.`}`;
        });
        return `- **${measure.name}.** ${measure.what}\n${lines.join('\n')}`;
    });
    return {
        'app-setup': `Measured on ${found.date} with Eigen at commit ${found.head}, in ${found.browser} on ${found.machine}. ${found.load} ${found.eigen}`,
        'app-self-hosted': `OnlyOffice Docs ${hosted.versions.onlyoffice} and Collabora Online ${hosted.versions.collabora} were timed on ${hosted.date} by \`office.ts\`, in ${hosted.browser} on the same machine.`,
        'app-files': found.files.map((file) => `- **${file.name}**: ${file.what}`).join('\n'),
        'app-table': appTable(found, false),
        'app-how': how.join('\n'),
        'app-losses': appLossList(found),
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
        ...app(results),
        ours: OURS,
        'run-dates': runDates(results),
        'long-seconds': String(LONG_RUN.ms / 1000),
        'long-rounds': String(LONG_RUN.rounds),
        machine: `${machine.cpu}, ${machine.cores} cores, ${machine.memoryGb} GB, ${machine.os}`,
        versions: `Bun ${versions.bun}, Node ${versions.node.replace(/^v/, '')}, HyperFormula ${versions.hyperformula}, IronCalc ${versions.ironcalc}, Univer ${versions.univer}`,
        workloads: (first === undefined ? [] : bars(first))
            .map(({ name, row }) => `- ${name}, ${row.workload}. ${row.what}`)
            .join('\n'),
        'lookup-config': hyperformulaExtras(first),
        losses: lossList(results),
        'hyperformula-config': JSON.stringify(results.hyperformulaConfig, null, 2),
    };
}

// The About page's names, shorter than the README's.
const SAID: Readonly<Record<Product, string>> = {
    eigen: 'Eigen',
    google: 'Google Sheets',
    excel: 'Excel',
    onlyoffice: 'OnlyOffice',
    collabora: 'Collabora',
};

// A time in words: milliseconds below a second, else seconds.
function spoken(ms: number, decimals: number): string {
    return ms < 1000 ? `${number(Math.round(ms))} ms` : `${(ms / 1000).toFixed(decimals)} s`;
}

// The marks of the Sheets About page's speed section, which about.md holds: the full-size exact VLOOKUPs of the Bun
// run, ours and every engine that finished them, the speed chart's bar groups, and the whole app's test workbook
// opened cold and its paste.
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
        return seconds === undefined ? [] : [{ engine, said: `${seconds} s for a single run` }];
    });
    const took = theirs.map(({ engine, said }, i) => `${LABELS[engine]}${i === 0 ? ' took' : ''} ${said}`);
    const gaps = [...tooSlow(bun)].map(
        ([engine, labels]) =>
            ` ${LABELS[engine]} has no bars for ${and(labels)} because a full run took over two minutes, so we had to benchmark it at a tenth of the size.`,
    );
    const groups = bars(bun);
    const found = appResults(results);
    const open = found.measures
        .find((measure) => measure.name === 'Open, cold')
        ?.rows.find((row) => row.file === 'test');
    const paste = found.measures.find((measure) => measure.name === 'Paste and recalc')?.rows[0];
    if (open === undefined || paste === undefined)
        throw new Error("The app block lost test's cold open or the paste the About page quotes");
    const opens = ABOUT_PRODUCTS.flatMap((product) => {
        const value = typical(open.figures[product]);
        return value === undefined ? [] : [`${spoken(value, 1)} in ${PRODUCT_NAMES[product]}`];
    });
    const takes = ABOUT_PRODUCTS.flatMap((product) => {
        const value = typical(paste.figures[product]);
        if (value === undefined) return [];
        const windowed = 'windows' in paste.figures[product];
        return [
            `${windowed ? `around ${(value / 1000).toFixed(1)} s` : `${number(Math.round(value))} ms`} in ${SAID[product]}`,
        ];
    });
    return {
        'lookup-ours': spoken(ours, 0),
        'lookup-theirs': took.length === 0 ? '' : ` ${and(took)}.`,
        'bar-gaps': gaps.join(''),
        'bar-first': groups[0].name,
        'bar-last': groups.at(-1)?.name ?? '',
        'bar-names': groups
            .map(({ name, row }) => `- **${name}:** ${row.workload[0].toUpperCase()}${row.workload.slice(1)}`)
            .join('\n'),
        'app-opens': and(opens),
        'app-pastes': and(takes),
        'app-about-table': appTable(found, true),
        'app-about-summary': appSummary(found),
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
