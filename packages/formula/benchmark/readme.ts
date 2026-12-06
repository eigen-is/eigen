// Writes the formula benchmark's README from its results file, so no number in it is typed by hand: the notes beside
// it hold the prose with {{name}} marks, and marks() builds each mark's table or sentence from the results. The Sheets
// About page's speed section is filled the same way and written into that page, with the speed chart copied beside
// its media. It runs by hand after a benchmark run and its chart; a quick run of the benchmark prints a few marks.

import * as fs from 'node:fs';
import path from 'node:path';
import type { Verdict } from './correctness';
import { VERDICTS } from './correctness';
import type { Partner } from './coverage';
import type { AppMeasure, AppResults, Product, Results, SpeedCell, SpeedRow, SpeedRun } from './run';
import type { EngineName } from './speed';
import { ENGINES, LONG_RUN, median } from './speed';

const HERE = import.meta.dir;
const OURS = 'eigen|formula⟩';
const LABELS: Readonly<Record<EngineName, string>> = {
    ours: OURS,
    hyperformula: 'HyperFormula',
    ironcalc: 'IronCalc',
    univer: 'Univer',
};
const PARTNERS: readonly Partner[] = ['hyperformula', 'ironcalc', 'univer'];
const ENGINE_COLUMNS = ENGINES.map((engine) => cell(LABELS[engine]));
const FAMILIES: Readonly<Record<string, string>> = {
    math: 'math',
    statistical: 'statistical',
    date: 'date and time',
    logical: 'logical and information',
    reference: 'lookup and reference',
    text: 'text',
};
const OTHER_PRODUCTS: readonly Product[] = ['google', 'excel', 'onlyoffice', 'collabora'];
const PRODUCTS: readonly Product[] = ['eigen', ...OTHER_PRODUCTS];
const PRODUCT_NAMES: Readonly<Record<Product, string>> = {
    eigen: 'Eigen',
    google: 'Google Sheets',
    excel: 'Excel for the web',
    onlyoffice: 'OnlyOffice',
    collabora: 'Collabora Online',
};

// A row sums up these units over every run of all its files, and any other unit as the mean of each file's median.
const OVER_RUNS: ReadonlyMap<string, { readonly decimals: number; readonly said: string; of(runs: number[]): number }> =
    new Map([
        ['average frame, ms', { decimals: 1, said: 'is the mean over every run of', of: mean }],
        [
            'longest frame, ms',
            { decimals: 0, said: 'is the longest frame in every run of', of: (runs: number[]) => Math.max(...runs) },
        ],
    ]);

// Two times less than a 120 Hz frame apart land on the same frame or the next, and an average frame moves by a fraction
// of a millisecond between runs, so figures closer than these count as equal.
const FRAME_MS = 1000 / 120;
const AVERAGE_FRAME_MS = 1;
const HIGHER_IS_BETTER: ReadonlySet<string> = new Set(['frames showing values, %']);
const EQUAL_RULE = `Times less than a frame apart (${FRAME_MS.toFixed(1)} ms at 120 Hz) count as equal, and so do average frames less than ${AVERAGE_FRAME_MS} ms apart.`;

// A row of the whole-app tables: one measure's unit over all its files.
type Line = { readonly label: string; readonly unit: string; readonly rows: readonly AppMeasure['rows'][number][] };

export function marks(results: Results): Readonly<Record<string, string>> {
    const { bun } = results.speed;
    const { machine, versions } = results;
    const engineVersions = PARTNERS.map((engine) => `${LABELS[engine]} ${versions[engine]}`);
    // A quick run of run.ts may have no speed run and has no app block.
    return {
        ...(bun === undefined ? {} : speed(bun, results)),
        ...correctness(results),
        ...coverage(results),
        ...(results.app === undefined ? {} : app(results.app)),
        ours: OURS,
        'run-dates': runDates(results),
        'long-seconds': String(LONG_RUN.ms / 1000),
        'long-rounds': String(LONG_RUN.rounds),
        machine: `${machine.cpu}, ${machine.cores} cores, ${machine.memoryGb} GB, ${machine.os}`,
        versions: [`Bun ${versions.bun}`, ...engineVersions].join(', '),
        'hyperformula-config': JSON.stringify(results.hyperformulaConfig, null, 2),
    };
}

// The marks of the Sheets About page's speed section, which quotes a few figures of the Bun run and the whole app.
function aboutMarks(results: Results): Readonly<Record<string, string>> {
    const { bun } = results.speed;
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
    const found = results.app;
    if (found === undefined) throw new Error('No app results: results.json lost its app block');
    const open = appLines(found).find((line) => line.label === 'Open, ms');
    const paste = appLines(found).find((line) => line.label === 'Paste and recalc, ms');
    if (open === undefined || paste === undefined)
        throw new Error('The app block lost the open or the paste the About page quotes');
    // Eigen's figure on a line, and the range of the other products measured.
    const against = (line: Line) => {
        const eigen = figure(line, 'eigen');
        const others = OTHER_PRODUCTS.flatMap((product) => {
            const each = figure(line, product);
            return 'missing' in each ? [] : [each.value];
        });
        if ('missing' in eigen || others.length === 0)
            throw new Error(`The About page compares Eigen with the others on ${line.label}`);
        return {
            ours: spoken(eigen.value, 1),
            theirs: `${spoken(Math.min(...others), 1)} to ${spoken(Math.max(...others), 1)}`,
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
        'bar-names': groups.map(({ name, row }) => `- **${name}:** ${capitalized(row.workload)}`).join('\n'),
        'app-about-lead': appLead(found),
        'app-about-figures': `With the app already in the browser's cache, Eigen opens a workbook in ${opens.ours}, where the others take ${opens.theirs}. Eigen recalculates a paste of 10,000 rows of ten numbers in ${pastes.ours}, where the others take ${pastes.theirs}.`,
        'app-about-table': appTable(found),
        'app-about-note': appNote(found),
    };
}

function filled(text: string, values: Readonly<Record<string, string>>): string {
    return text.replace(/\{\{([a-z-]+)\}\}/g, (_, name: string) => {
        const value = values[name];
        if (value === undefined) throw new Error(`The text uses {{${name}}}, which the results do not give`);
        return value;
    });
}

function speed(run: SpeedRun, results: Results): Readonly<Record<string, string>> {
    return {
        'speed-bun': speedTable(run),
        'steps-bun': stepTable(run),
        'setup-bun': speedSetup(run, results.versions.bun),
        'chart-gaps': chartGaps(run),
        'summary-speed': speedSummary(run),
        losses: lossList(run),
        workloads: bars(run)
            .map(({ name, row }) => `- **${name}: ${capitalized(row.workload)}.** ${row.what}`)
            .join('\n'),
        'lookup-config': hyperformulaExtras(run),
    };
}

function speedTable(run: SpeedRun): string {
    const rows = run.rows.map((row) => {
        const shown = (engine: EngineName) => shownCell(row.engines[engine], row.memory);
        return [label(row), shown('ours'), ...PARTNERS.flatMap((engine) => [shown(engine), ratioCell(row, engine)])];
    });
    return table(['workload', cell(OURS), ...PARTNERS.flatMap((engine) => [LABELS[engine], 'ratio'])], rows);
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
    const found = times(row, engine);
    return found === undefined ? '' : ratio(found);
}

// How many times our median another engine's median is: above 1, ours took less time or memory.
function times(row: SpeedRow, engine: EngineName): number | undefined {
    const ours = row.engines.ours.median;
    const theirs = row.engines[engine].median;
    return ours === undefined || theirs === undefined ? undefined : theirs / ours;
}

function label(row: SpeedRow): string {
    if (row.smallerFor === undefined) return row.workload;
    return `${row.workload}, a tenth of the size for ${and(row.smallerFor.map((engine) => LABELS[engine]))}`;
}

function stepTable(run: SpeedRun): string {
    const rows = run.rows
        .filter((row) => !row.memory)
        .map((row) => {
            const shown = (engine: EngineName) => {
                const { status, step, median } = row.engines[engine];
                return step === undefined || median === undefined ? status : `${time(step)} of ${time(median)}`;
            };
            return [label(row), ...ENGINES.map(shown)];
        });
    return table(['workload', ...ENGINE_COLUMNS], rows);
}

function speedSetup(run: SpeedRun, version: string): string {
    const size = run.scale === 1 ? '' : ` Every count is divided by ${run.scale}.`;
    const again = run.load.discarded === 1 ? '1 run was' : `${run.load.discarded} runs were`;
    return `Bun ${version}, ${run.rounds} rounds, ${run.reps === 1 ? 'one run' : `at most ${run.reps} runs`} per process.${size} The run took ${number(run.seconds)} seconds. The load averages over 1, 5 and 15 minutes were ${run.load.before} at the start and ${run.load.after} at the end. The 1-minute load was at most ${run.load.highest.toFixed(2)} after a kept run, and ${again} taken again because the machine got busy.`;
}

function chartGaps(run: SpeedRun): string {
    return [...tooSlow(run)]
        .map(
            ([engine, labels]) =>
                `${LABELS[engine]} has no bar at ${and(labels)}. One of its runs there took more than two minutes, so we ran it again at a tenth of the size, in a row of its own in the tables below.`,
        )
        .join(' ');
}

function tooSlow(run: SpeedRun): Map<Partner, string[]> {
    const gaps = new Map<Partner, string[]>();
    for (const { name, row } of bars(run)) {
        for (const engine of PARTNERS)
            if (row.engines[engine].status === 'too slow') gaps.set(engine, [...(gaps.get(engine) ?? []), name]);
    }
    return gaps;
}

// Names the full-size workloads T1, T2 and on, as the speed chart labels its bar groups.
function bars(run: SpeedRun): { readonly name: string; readonly row: SpeedRow }[] {
    return run.rows.filter((row) => row.smallerFor === undefined).map((row, i) => ({ name: `T${i + 1}`, row }));
}

function speedSummary(run: SpeedRun): string {
    const lost = PARTNERS.flatMap((engine) =>
        losses(run, engine).map((row) => `${LABELS[engine]} was as fast or faster in ${label(row)}.`),
    );
    const won = `${OURS} was faster than the other three in ${lost.length === 0 ? 'every workload each of them ran' : 'most workloads'}.`;
    const each = PARTNERS.map(
        (engine, i) =>
            `${LABELS[engine]}${i === 0 ? ' took' : ''} ${compared(run, engine)}${i === 0 ? ' as long' : ''}`,
    );
    return [won, ...lost, `${and(each)}.`].join(' ');
}

function losses(run: SpeedRun, engine: EngineName): SpeedRow[] {
    return run.rows.filter((row) => {
        const found = times(row, engine);
        return found !== undefined && found <= 1;
    });
}

function compared(run: SpeedRun, engine: EngineName): string {
    const sorted = run.rows
        .map((row) => times(row, engine))
        .filter((found) => found !== undefined)
        .sort((a, b) => a - b);
    const shown = (value: number | undefined) => (value === undefined ? '' : ratio(value));
    return `${shown(sorted[0])} to ${shown(sorted.at(-1))}`;
}

function lossList(run: SpeedRun): string {
    const lines = PARTNERS.flatMap((engine) =>
        losses(run, engine).map(
            (row) => `- ${label(row)}: ${LABELS[engine]} took ${ratioCell(row, engine)} of our time.`,
        ),
    );
    if (lines.length === 0) return `In speed, none of them was as fast as ${OURS} in any workload.`;
    return `In speed, another engine was as fast or faster in these workloads:\n\n${lines.join('\n')}`;
}

// The workloads that give HyperFormula settings beyond its default, by setting.
function hyperformulaExtras(run: SpeedRun): string {
    const workloads = new Map<string, string[]>();
    for (const { name, row } of bars(run))
        if (row.hyperformula !== '{}')
            workloads.set(row.hyperformula, [...(workloads.get(row.hyperformula) ?? []), name]);
    return and([...workloads].map(([settings, names]) => `\`${settings}\` in ${and(names)}`));
}

function correctness(results: Results): Readonly<Record<string, string>> {
    const found = results.correctness;
    if (found === undefined) throw new Error('No correctness results: run bun run.ts --only correctness');
    const { engines } = found;
    const totals = ENGINES.map((engine) => {
        const { total } = engines[engine];
        const all = judged(total);
        return [
            cell(LABELS[engine]),
            number(all),
            ...VERDICTS.map((verdict) => `${number(total[verdict])} (${percent(total[verdict], all)})`),
            percent(total.equal, total.equal + total.differs),
        ];
    });
    const family = (file: string) => FAMILIES[file] ?? 'mixed checks';
    const equalIn = (engine: EngineName, name: string) => {
        let equal = 0;
        let all = 0;
        for (const [file, counts] of Object.entries(engines[engine].byFile)) {
            if (family(file) !== name) continue;
            equal += counts.equal;
            all += judged(counts);
        }
        return all === 0 ? 'not judged' : `${percent(equal, all)} of ${number(all)}`;
    };
    const families = [...new Set(Object.keys(engines.ours.byFile).map(family))].map((name) => [
        name,
        ...ENGINES.map((engine) => equalIn(engine, name)),
    ]);
    const hung = ENGINES.flatMap((engine) =>
        engines[engine].hung.map((formula) => `- ${LABELS[engine]}: \`${formula}\``),
    );
    const share = (engine: EngineName) => percent(engines[engine].total.equal, judged(engines[engine].total));
    return {
        'correctness-rows': number(found.rows),
        'correctness-unjudged': number(found.unjudged),
        'correctness-totals': table(['engine', 'rows judged', ...VERDICTS, 'equal where it answered'], totals),
        'correctness-families': table(['family', ...ENGINE_COLUMNS], families),
        hung: hung.length === 0 ? '- None.' : hung.join('\n'),
        'summary-correctness': `Of ${number(found.rows)} answers recorded in Excel, ${OURS} gave Excel's answer on ${share('ours')}, ${and(PARTNERS.map((engine) => `${LABELS[engine]} on ${share(engine)}`))}.`,
    };
}

function judged(counts: Readonly<Record<Verdict, number>>): number {
    return VERDICTS.reduce((sum, verdict) => sum + counts[verdict], 0);
}

function coverage(results: Results): Readonly<Record<string, string>> {
    const found = results.coverage;
    if (found === undefined) throw new Error('No coverage results: run bun run.ts --only coverage');
    const { functions } = found;
    const counts = ENGINES.map((engine) => {
        const { excel, other } = functions[engine];
        return [cell(LABELS[engine]), String(excel), percent(excel, found.excel), String(other ?? 'not known')];
    });
    const gaps = PARTNERS.map((engine) => {
        const ours = found.onlyOurs[engine];
        const listed =
            ours.length === 0 || ours.length > 12
                ? String(ours.length)
                : `${ours.length}: ${ours.map((name) => `\`${name}\``).join(', ')}`;
        return [LABELS[engine], String(found.onlyTheirs[engine].length), listed];
    });
    const yes = (passes: boolean) => (passes ? 'yes' : 'no');
    const features = found.features.map((feature) => [
        feature.name,
        `\`${cell(feature.probe)}\``,
        ...ENGINES.map((engine) => `${yes(feature.passes[engine])} (${cell(feature.answers[engine])})`),
    ]);
    return {
        'excel-functions': String(found.excel),
        'coverage-functions': table(
            ['engine', "Excel's functions it has", 'share', 'other names it registers'],
            counts,
        ),
        'coverage-gaps': table(
            [
                'engine',
                `Excel's functions it has and ${cell(OURS)} lacks`,
                `Excel's functions ${cell(OURS)} has and it lacks`,
            ],
            gaps,
        ),
        'coverage-features': table(['feature', 'probe', ...ENGINE_COLUMNS], features),
        'summary-coverage': `Of Excel's ${found.excel} functions, ${OURS} has ${functions.ours.excel}, ${and(PARTNERS.map((engine) => `${LABELS[engine]} ${functions[engine].excel}`))}.`,
    };
}

function app(found: AppResults): Readonly<Record<string, string>> {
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

// One row per measure and unit over all its files keeps the table narrow enough for a phone.
function appTable(found: AppResults): string {
    const rows = appLines(found).map((line) => {
        const won = winners(line);
        const label = line.label.replace(/, ms$/, ' (ms)').replace(/, %$/, '');
        return [label, ...PRODUCTS.map((product) => cell(appCell(line, product, won)))];
    });
    return table(['Measure', ...PRODUCTS.map((product) => PRODUCT_NAMES[product])], rows, '---:');
}

function appLines(found: AppResults): Line[] {
    return found.measures.flatMap((measure) => {
        const units = [...new Set(measure.rows.map((row) => row.unit))];
        return units.map((unit) => ({
            label: `${measure.name}, ${unit}`,
            unit,
            rows: measure.rows.filter((row) => row.unit === unit),
        }));
    });
}

function winners(line: Line): Set<Product> {
    const values = PRODUCTS.flatMap((product) => {
        const found = figure(line, product);
        return 'missing' in found ? [] : [{ product, value: found.value }];
    });
    const all = values.map(({ value }) => value);
    const best = HIGHER_IS_BETTER.has(line.unit) ? Math.max(...all) : Math.min(...all);
    return new Set(
        values.filter(({ value }) => Math.abs(value - best) <= equalBelow(line.unit)).map(({ product }) => product),
    );
}

function figure(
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
    const value =
        by === undefined ? mean(runs.map((each) => median([...each].sort((a, b) => a - b)))) : by.of(runs.flat());
    // A browser figure keeps the decimals it was read with.
    const decimals = by?.decimals ?? 0;
    return {
        value,
        text: value.toLocaleString('en', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }),
    };
}

function equalBelow(unit: string): number {
    if (unit === 'average frame, ms') return AVERAGE_FRAME_MS;
    return unit.endsWith('ms') ? FRAME_MS : 0;
}

function appCell(line: Line, product: Product, won: ReadonlySet<Product>): string {
    const found = figure(line, product);
    if ('missing' in found) return found.missing;
    const text = line.unit.endsWith('%') ? `${found.text}%` : found.text;
    return won.has(product) ? `**${text}**` : text;
}

function summing(found: AppResults): string {
    const noun = (line: Line) => {
        const name = line.label.split(',')[0];
        return line.unit === 'ms' ? name : `the ${name.toLowerCase()}'s ${line.unit.replace(/, (ms|%)$/, '')}`;
    };
    const files = (count: number) => (count === 2 ? 'both files' : `all ${count} files`);
    const summed = appLines(found).filter((line) => line.rows.length > 1);
    const means = summed.filter((line) => !OVER_RUNS.has(line.unit)).map(noun);
    const overRuns = summed.flatMap((line) => {
        const by = OVER_RUNS.get(line.unit);
        return by === undefined ? [] : [`${capitalized(noun(line))} ${by.said} ${files(line.rows.length)}.`];
    });
    return [
        ...(means.length === 0
            ? []
            : [`${capitalized(and(means))} ${means.length === 1 ? 'is' : 'are'} the mean of each file's median.`]),
        ...overRuns,
    ].join(' ');
}

function appLossList(found: AppResults): string {
    const losses = appLosses(found);
    if (losses.length === 0)
        return `${EQUAL_RULE} Counted so, Eigen did as well or better than all of them in every row.`;
    const each = losses.map(({ product, lost }) => {
        const rows = lost.map(({ line, ours, theirs }) => `${named(line)}, ${theirs} against Eigen's ${ours}`);
        return `${PRODUCT_NAMES[product]} beat Eigen in ${rows.length === 1 ? 'one row' : `${rows.length} rows`}: ${and(rows)}.`;
    });
    return [EQUAL_RULE, ...each].join(' ');
}

// Every row another product won by more than counts as equal, so no average over the files hides a loss.
function appLosses(found: AppResults): {
    readonly product: Product;
    readonly lost: { readonly line: Line; readonly ours: string; readonly theirs: string }[];
}[] {
    return OTHER_PRODUCTS.flatMap((product) => {
        const lost = appLines(found).flatMap((line) => {
            const ours = figure(line, 'eigen');
            const theirs = figure(line, product);
            if ('missing' in ours || 'missing' in theirs) return [];
            const gap = HIGHER_IS_BETTER.has(line.unit) ? theirs.value - ours.value : ours.value - theirs.value;
            return gap > equalBelow(line.unit) ? [{ line, ours: ours.text, theirs: theirs.text }] : [];
        });
        return lost.length === 0 ? [] : [{ product, lost }];
    });
}

// A line's label in a sentence, where a time needs no unit.
function named(line: Line): string {
    return line.label.replace(/, ms$/, '');
}

function appVerdict(found: AppResults): string {
    const others = and(OTHER_PRODUCTS.map((product) => PRODUCT_NAMES[product]));
    const losses = appLosses(found);
    const rows = losses.length === 0 ? 'every row' : 'most rows';
    const lost = losses.map(
        ({ product, lost }) => ` ${PRODUCT_NAMES[product]} beat it on ${and(lost.map(({ line }) => named(line)))}.`,
    );
    return `As a whole app in Chrome, Eigen's Sheets was as fast as or faster than ${others} in ${rows}, with times less than a frame apart counted as equal.${lost.join('')}`;
}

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

function spoken(ms: number, decimals: number): string {
    return ms < 1000 ? `${number(Math.round(ms))} ms` : `${(ms / 1000).toFixed(decimals)} s`;
}

function appLead(found: AppResults): string {
    const losses = appLosses(found);
    if (losses.length === 0) return 'Eigen was as fast as or faster than all four in every row.';
    const parts = losses.map(
        ({ product, lost }) => `${PRODUCT_NAMES[product]} beat Eigen on ${and(lost.map(({ line }) => named(line)))}.`,
    );
    return ['Eigen was as fast as or faster than all four in most rows.', ...parts].join(' ');
}

function appNote(found: AppResults): string {
    const longest = appLines(found).some((line) => line.unit === 'longest frame, ms');
    return [
        `Each figure is the average over the test files${longest ? ', except the longest frame, which is the longest in any run' : ''}.`,
        EQUAL_RULE,
        'The best figure in each row is in bold, and so is every figure equal to it.',
    ].join(' ');
}

// The first column names the row; align is every other column's separator, such as '---:' to right-align it.
function table(head: readonly string[], rows: readonly (readonly string[])[], align = '---'): string {
    const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
    const aligns = head.map((_, i) => (i === 0 ? '---' : align));
    return [line(head), `|${aligns.join('|')}|`, ...rows.map(line)].join('\n');
}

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

function ratio(times: number): string {
    return `${times >= 10 ? number(Math.round(times)) : times.toFixed(times >= 1 ? 1 : 2)}×`;
}

function percent(part: number, whole: number): string {
    return `${((100 * part) / whole).toFixed(1)}%`;
}

function mean(values: readonly number[]): number {
    return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function and(items: readonly string[]): string {
    return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function capitalized(text: string): string {
    return `${text[0].toUpperCase()}${text.slice(1)}`;
}

if (import.meta.main) {
    const results: Results = JSON.parse(fs.readFileSync(path.join(HERE, 'results.json'), 'utf8'));
    const values = { ...marks(results), ...aboutMarks(results) };
    const read = (name: string) => fs.readFileSync(path.join(HERE, name), 'utf8');
    fs.writeFileSync(path.join(HERE, 'README.md'), filled(read('notes.md'), values));
    console.log(`wrote ${path.join(HERE, 'README.md')}`);

    // about.md's first and last lines are the markers that bound its section in the page.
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
