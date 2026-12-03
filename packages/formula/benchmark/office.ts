// Times the README's whole-app rows in two self-hosted office suites, OnlyOffice Docs and Collabora Online, and
// writes their figures into the results file beside the ones timed by hand. Each suite runs from a pinned Docker
// image on this machine and opens the workbooks through the host beside this file. Chrome is driven with
// Playwright, and a script in the editor's frame watches the grid's canvas, so a row ends when the grid shows it.
// Run it by hand on a Mac, whose Docker reaches the host's loopback as host.docker.internal:
// bun office.ts --test <test.xlsx> --smolskulls <smolskulls.xlsx> --shots <folder>

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { Browser, Frame, Page } from 'playwright-core';
import { chromium } from 'playwright-core';
import type { Host } from './office-host';
import { COLLABORA, HOST, ONLYOFFICE, startHost } from './office-host';
import type { AppFigure, Results, SelfHosted } from './run';

const HERE = import.meta.dir;
const VIEWPORT = { width: 1600, height: 1000 };
// Five opens per file as for Eigen's opens, three of every other row as for its other rows.
const OPENS = 5;
const RUNS = 3;
// A row has settled when the grid has not changed for this long.
const SETTLE_MS = 2000;
const LONGEST_MS = 120_000;

type Suite = 'onlyoffice' | 'collabora';
type Workbook = 'plain100k' | 'test' | 'smolskulls';
// How a script reaches each suite's grid. The scroll steps were tried until 120 of them cover the README's distances:
// 10,000 rows and about 50 columns of plain100k, the whole height and width of smolskulls' third sheet.
type SuiteConfig = {
    readonly container: string;
    readonly image: string;
    readonly url: string;
    readonly ready: string;
    readonly run: readonly string[];
    readonly frame: string;
    readonly grid: string;
    readonly nameBox: string;
    sheet(name: string): string;
    readonly fillDown: string;
    readonly insertRow: string;
    // The button that confirms how to split pasted text, in a suite that asks.
    readonly pasteOk: string | undefined;
    readonly rowHeader: { readonly x: number; readonly y: number };
    readonly wheel: 'mousewheel' | 'wheel';
    readonly steps: Readonly<Record<'plain100k' | 'smolskulls', readonly [number, number]>>;
};
const SUITES: Readonly<Record<Suite, SuiteConfig>> = {
    onlyoffice: {
        container: 'formula-benchmark-onlyoffice',
        image: 'onlyoffice/documentserver@sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3',
        url: ONLYOFFICE,
        ready: `${ONLYOFFICE}/healthcheck`,
        run: ['-p', '127.0.0.1:8090:80', '-e', 'JWT_ENABLED=false', '-e', 'ALLOW_PRIVATE_IP_ADDRESS=true'],
        frame: 'spreadsheeteditor',
        grid: '#ws-canvas',
        nameBox: '#ce-cell-name',
        sheet: (name) => `'${name}'!A1`,
        fillDown: 'Control+D',
        insertRow: 'Insert row above',
        pasteOk: undefined,
        rowHeader: { x: 48, y: 165 },
        wheel: 'mousewheel',
        steps: { plain100k: [4115, 72], smolskulls: [183, 218] },
    },
    collabora: {
        container: 'formula-benchmark-collabora',
        image: 'collabora/code@sha256:a2f5d4e88addd46033d8440f7a13b82f7e6fe444bf8c6b5a3eadc789f0b5342b',
        url: COLLABORA,
        ready: `${COLLABORA}/hosting/discovery`,
        run: [
            '-p',
            '127.0.0.1:9980:9980',
            '--cap-add',
            'MKNOD',
            '-e',
            'aliasgroup1=http://host.docker.internal:8765',
            '-e',
            'extra_params=--o:ssl.enable=false --o:ssl.termination=false',
        ],
        frame: 'cool.html',
        grid: '#document-canvas',
        nameBox: '#pos_window-input-address',
        sheet: (name) => `$'${name}'.A1`,
        fillDown: 'Meta+D',
        insertRow: 'Insert Rows Above',
        pasteOk: '#ok-button',
        rowHeader: { x: 53, y: 165 },
        wheel: 'wheel',
        steps: { plain100k: [1417, 27], smolskulls: [68, 79] },
    },
};
const SUITE_NAMES: readonly Suite[] = ['onlyoffice', 'collabora'];
// The names the results file gives the workbooks.
const SHOWN: Readonly<Record<Workbook, string>> = {
    plain100k: 'plain100k',
    test: 'test',
    smolskulls: 'smolskulls by Mark Knol',
};

declare global {
    interface Window {
        ready?: boolean;
        watched?: { readonly changes: [number, number][] };
    }
}

// In every frame from its first script: once the grid's canvas is there, hash it every animation frame and keep each
// change as its time, in ms since the epoch, and its ink, the pixels that are dark or coloured. It reads an 800x500
// copy of the canvas, about 2 ms a frame; reading every pixel took 14 and halved OnlyOffice's frame rate.
function watch(grid: string): void {
    const changes: [number, number][] = [];
    window.watched = { changes };
    const copy = document.createElement('canvas');
    copy.width = 800;
    copy.height = 500;
    const context = copy.getContext('2d', { willReadFrequently: true });
    let last = 0;
    const tick = () => {
        const canvas = document.querySelector<HTMLCanvasElement>(grid);
        if (canvas && context && canvas.width > 0) {
            context.drawImage(canvas, 0, 0, copy.width, copy.height);
            const pixels = context.getImageData(0, 0, copy.width, copy.height).data;
            let hash = 0;
            for (let i = 0; i < pixels.length; i += 16)
                hash = (hash * 31 + pixels[i] + pixels[i + 1] * 7 + pixels[i + 2] * 13) | 0;
            if (hash !== last) {
                last = hash;
                let ink = 0;
                for (let i = 0; i < pixels.length; i += 4) {
                    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
                    if (r + g + b < 450 || Math.max(r, g, b) - Math.min(r, g, b) > 40) ink++;
                }
                changes.push([performance.timeOrigin + performance.now(), ink]);
            }
        }
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

function docker(args: readonly string[]): string {
    const done = spawnSync('docker', args, { encoding: 'utf8' });
    if (done.status !== 0) throw new Error(`docker ${args.join(' ')}: ${done.stderr}`);
    return done.stdout.trim();
}

// Starts each suite's container unless it runs, and waits until it answers. Returns the ones it started.
async function startSuites(): Promise<Suite[]> {
    const started = SUITE_NAMES.filter((suite) => {
        const { container, image, run } = SUITES[suite];
        const running = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', container], { encoding: 'utf8' });
        if (running.stdout.trim() === 'true') return false;
        if (running.status === 0) docker(['rm', '-f', container]);
        docker(['run', '-d', '--name', container, ...run, image]);
        return true;
    });
    for (const suite of SUITE_NAMES) {
        const until = Date.now() + LONGEST_MS;
        while (
            !(await fetch(SUITES[suite].ready, { signal: AbortSignal.timeout(5000) }).then(
                (response) => response.ok,
                () => false,
            ))
        ) {
            if (Date.now() > until) throw new Error(`${suite} did not start`);
            await Bun.sleep(1000);
        }
    }
    return started;
}

async function versions(): Promise<Readonly<Record<Suite, string>>> {
    const capabilities: unknown = await (await fetch(`${COLLABORA}/hosting/capabilities`)).json();
    if (typeof capabilities !== 'object' || capabilities === null || !('productVersion' in capabilities))
        throw new Error("Collabora's capabilities name no version");
    return {
        onlyoffice: docker([
            'exec',
            SUITES.onlyoffice.container,
            'dpkg-query',
            '-W',
            'onlyoffice-documentserver',
        ]).split('\t')[1],
        collabora: String(capabilities.productVersion),
    };
}

type Opened = { readonly page: Page; readonly editor: Frame; readonly navigated: number };

// A tab for one suite's editor, its scripts in place for every page it opens.
async function editorTab(browser: Browser, suite: Suite, watched: boolean): Promise<Page> {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2 });
    // Collabora's welcome and its tour show only to a first visit, so the profile is one that has seen them.
    if (suite === 'collabora')
        await page.addInitScript(() => {
            if (location.port !== '9980') return;
            localStorage.setItem('WSDWelcomeVersion', '26.04.6.2');
            localStorage.setItem('spreadsheet.onboardingTourSeen', 'true');
        });
    if (watched) await page.addInitScript(watch, SUITES[suite].grid);
    return page;
}

// Opens a workbook in the tab and waits until the editor has it. OnlyOffice's key names a document the server keeps
// converted; Collabora gets a new document each time.
async function openOn(page: Page, suite: Suite, file: string, key: string): Promise<Opened> {
    const { frame } = SUITES[suite];
    await page.goto(`${HOST}/${suite}/${file}?id=${encodeURIComponent(key)}`);
    const navigated = await page.evaluate(() => performance.timeOrigin);
    await page.waitForFunction(() => window.ready === true, null, { timeout: LONGEST_MS });
    const editor = page.frames().find((each) => each.url().includes(frame));
    if (editor === undefined) throw new Error(`${suite} has no editor frame`);
    return { page, editor, navigated };
}

async function changes(editor: Frame): Promise<[number, number][]> {
    return editor.evaluate(() => window.watched?.changes ?? []);
}

// Waits until the grid has not changed for SETTLE_MS and returns its changes since the first'th.
async function settled(editor: Frame, first: number): Promise<[number, number][]> {
    const until = Date.now() + LONGEST_MS;
    for (;;) {
        await Bun.sleep(250);
        const all = await changes(editor);
        const last = all.at(-1)?.[0] ?? 0;
        if (all.length > first && Date.now() - last > SETTLE_MS) return all.slice(first);
        if (Date.now() > until) throw new Error('the grid did not settle');
    }
}

// The first frame with the workbook's values: the first change with at least half the ink the settled grid has.
async function painted(opened: Opened): Promise<number> {
    const all = await settled(opened.editor, 0);
    const full = all[all.length - 1][1];
    const first = all.find(([, ink]) => ink >= full / 2) ?? all[all.length - 1];
    return Math.round(first[0] - opened.navigated);
}

// Waits until the suite has let go of the document since the given time. OnlyOffice holds one until every tab on it
// has gone, and an open before that would join it. Either suite saves an edited one after its last tab, seconds of
// work that would otherwise land on the next run.
async function left(host: Host, key: string, since: number): Promise<void> {
    const until = Date.now() + LONGEST_MS;
    while ((host.closedAt.get(key) ?? 0) < since) {
        if (Date.now() > until) throw new Error(`the suite kept ${key} open`);
        await Bun.sleep(250);
    }
}

function openKey(suite: Suite, file: string, files: ReadonlyMap<string, string>): string {
    const stat = fs.statSync(files.get(file) ?? '');
    return suite === 'onlyoffice' ? `${file}-${stat.size}-${Math.round(stat.mtimeMs)}` : `${Date.now()}`;
}

// A cold open is a fresh browser with an empty cache, a warm one the same tab opening the address again. One open
// before them warms the server, as Eigen's opens came after one.
async function opens(host: Host, suite: Suite, file: string, files: ReadonlyMap<string, string>) {
    const time = async (opened: Opened, key: string) => {
        const ms = await painted(opened);
        const since = Date.now();
        await opened.page.goto('about:blank');
        // Collabora says nothing when it lets go of a document no one edited.
        if (suite === 'onlyoffice') await left(host, key, since);
        return ms;
    };
    const cold: number[] = [];
    for (let run = 0; run <= OPENS; run++) {
        const browser = await chromium.launch({ channel: 'chrome' });
        const key = openKey(suite, file, files);
        const ms = await time(await openOn(await editorTab(browser, suite, true), suite, file, key), key);
        await browser.close();
        if (run > 0) cold.push(ms);
    }
    const warm: number[] = [];
    const browser = await chromium.launch({ channel: 'chrome' });
    const page = await editorTab(browser, suite, true);
    for (let run = 0; run <= OPENS; run++) {
        const key = openKey(suite, file, files);
        const ms = await time(await openOn(page, suite, file, key), key);
        if (run > 0) warm.push(ms);
    }
    await browser.close();
    return { cold, warm };
}

// Escape first: Collabora sometimes leaves its formula suggestions open after Enter, over the name box.
async function goTo(opened: Opened, suite: Suite, reference: string): Promise<void> {
    await opened.page.keyboard.press('Escape');
    await opened.editor.click(SUITES[suite].nameBox);
    await opened.page.keyboard.press('ControlOrMeta+A');
    await opened.page.keyboard.type(reference);
    await opened.page.keyboard.press('Enter');
    await Bun.sleep(800);
}

// A row that edits: what it does before the clock starts, and the action it times.
type Edit = {
    readonly measure: string;
    readonly file: Workbook;
    prepare(opened: Opened, suite: Suite): Promise<void>;
    act(opened: Opened, suite: Suite): Promise<void>;
};

const EDITS: readonly Edit[] = [
    {
        measure: 'Type',
        file: 'plain100k',
        prepare: async (opened, suite) => {
            await goTo(opened, suite, 'A2');
            await opened.page.keyboard.type('4242');
        },
        act: (opened) => opened.page.keyboard.press('Enter'),
    },
    {
        measure: 'Fill',
        file: 'plain100k',
        prepare: async (opened, suite) => {
            await goTo(opened, suite, 'M2');
            await opened.page.keyboard.type('=K2*2');
            await opened.page.keyboard.press('Enter');
            await goTo(opened, suite, 'M2:M10001');
        },
        act: (opened, suite) => opened.page.keyboard.press(SUITES[suite].fillDown),
    },
    {
        measure: 'Row insert',
        file: 'test',
        prepare: async (opened, suite) => {
            const { grid, insertRow, rowHeader, sheet } = SUITES[suite];
            await goTo(opened, suite, sheet('MASTER DATA'));
            const box = await (await opened.editor.$(grid))?.boundingBox();
            if (!box) throw new Error(`${suite} has no grid`);
            await opened.page.mouse.click(box.x + rowHeader.x, box.y + rowHeader.y, { button: 'right' });
            await opened.editor.getByText(insertRow, { exact: true }).filter({ visible: true }).first().hover();
        },
        // The clock starts at the mousedown, since a menu may act on it before the mouseup.
        act: async (opened) => {
            await opened.page.mouse.down();
            await opened.page.mouse.up();
        },
    },
    {
        measure: 'Paste and recalc',
        file: 'plain100k',
        // A suite that asks how to split the text is timed from its OK.
        prepare: async (opened, suite) => {
            const { url, pasteOk } = SUITES[suite];
            for (const origin of [HOST, url])
                await opened.page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
            await opened.page.evaluate((text) => navigator.clipboard.writeText(text), pasteRows());
            await goTo(opened, suite, 'A2');
            if (pasteOk === undefined) return;
            await opened.page.keyboard.press('Meta+V');
            await opened.editor.locator(pasteOk).hover();
        },
        act: async (opened, suite) => {
            if (SUITES[suite].pasteOk === undefined) return opened.page.keyboard.press('Meta+V');
            await opened.page.mouse.down();
            await opened.page.mouse.up();
        },
    },
];

// Times one edit on a fresh copy of the workbook: from the action, in the editor frame's clock, to the grid's last
// change. Each run opens a document of its own, so no run sees another's edit.
async function edit(host: Host, browser: Browser, suite: Suite, row: Edit, shot: string): Promise<number> {
    const file = `${row.file}.xlsx`;
    const key = `${file}-edit-${Date.now()}`;
    const opened = await openOn(await editorTab(browser, suite, true), suite, file, key);
    await settled(opened.editor, 0);
    await row.prepare(opened, suite);
    const before = (await changes(opened.editor)).length;
    const at = await opened.editor.evaluate(() => performance.timeOrigin + performance.now());
    await row.act(opened, suite);
    const after = await settled(opened.editor, before);
    await opened.page.screenshot({ path: shot });
    await opened.page.close();
    await left(host, key, at);
    return Math.round(after[after.length - 1][0] - at);
}

// 120 frames down and 120 across, a wheel step each, timing every frame on the editor's main thread. OnlyOffice
// scrolls on the older mousewheel event only.
async function scroll(browser: Browser, suite: Suite, file: 'plain100k' | 'smolskulls', shot: string) {
    const tab = await editorTab(browser, suite, false);
    const opened = await openOn(tab, suite, `${file}.xlsx`, `${file}-scroll-${Date.now()}`);
    await Bun.sleep(3000);
    if (file === 'smolskulls') await goTo(opened, suite, SUITES[suite].sheet('ALL SMOLSKULLS'));
    await Bun.sleep(1500);
    const { grid, wheel, steps } = SUITES[suite];
    const [down, across] = steps[file];
    const frames = await opened.editor.evaluate(
        ({ grid, wheel, down, across }) =>
            new Promise<number[]>((done) => {
                const box = document.querySelector(grid)?.getBoundingClientRect();
                const target = box && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
                if (!box || !target) throw new Error('no grid to scroll');
                const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
                const times: number[] = [];
                const frame = (time: number) => {
                    times.push(time);
                    const n = times.length - 1;
                    if (n === 240) return done(times);
                    const [x, y] = n < 120 ? [0, down] : [across, 0];
                    const options = { ...at, bubbles: true, cancelable: true };
                    target.dispatchEvent(
                        wheel === 'wheel'
                            ? new WheelEvent('wheel', { ...options, deltaX: x, deltaY: y })
                            : Object.assign(new Event('mousewheel', options), {
                                  ...at,
                                  wheelDelta: -(x || y),
                                  wheelDeltaX: -x,
                                  wheelDeltaY: -y,
                              }),
                    );
                    requestAnimationFrame(frame);
                };
                requestAnimationFrame(frame);
            }),
        { grid, wheel, down, across },
    );
    await opened.page.screenshot({ path: shot });
    await opened.page.close();
    const gaps = frames.slice(1).map((time, i) => time - frames[i]);
    return {
        fps: Math.round((gaps.length * 10_000) / (frames[frames.length - 1] - frames[0])) / 10,
        longest: Math.round(Math.max(...gaps)),
    };
}

// 10,000 rows of ten numbers from 1 to 100, from a fixed seed, as tab-separated text.
function pasteRows(): string {
    let seed = 7;
    const rows = Array.from({ length: 10_000 }, () =>
        Array.from({ length: 10 }, () => {
            seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
            return (seed % 100) + 1;
        }),
    );
    return rows.map((row) => row.join('\t')).join('\n');
}

type Figures = Map<string, number[]>;

// The figures by measure, file and unit, as the results file's rows name them.
function figureKey(measure: string, file: string, unit: string): string {
    return `${measure}|${file}|${unit}`;
}

// Every row for one suite: the opens headless, as Eigen's were, then the edits and scrolls in a window on the
// display, as all the others were. Each edit and scroll leaves its last screen in the shots folder, the proof that it
// did what it says.
async function measureSuite(
    host: Host,
    suite: Suite,
    files: ReadonlyMap<string, string>,
    shots: string,
): Promise<Figures> {
    const figures: Figures = new Map();
    const loads = [os.loadavg()[0].toFixed(1)];
    for (const file of ['test', 'smolskulls', 'plain100k'] as const) {
        const { cold, warm } = await opens(host, suite, `${file}.xlsx`, files);
        figures.set(figureKey('Open, cold', SHOWN[file], 'ms'), cold);
        figures.set(figureKey('Open, warm', SHOWN[file], 'ms'), warm);
    }
    const shot = (name: string) => path.join(shots, `${suite}-${name}.png`);
    const browser = await chromium.launch({ channel: 'chrome', headless: false });
    for (const row of EDITS) {
        const runs: number[] = [];
        for (let run = 0; run < RUNS; run++)
            runs.push(await edit(host, browser, suite, row, shot(`${row.measure}-${run}`)));
        figures.set(figureKey(row.measure, SHOWN[row.file], 'ms'), runs);
    }
    for (const file of ['plain100k', 'smolskulls'] as const) {
        const runs: { fps: number; longest: number }[] = [];
        for (let run = 0; run < RUNS; run++)
            runs.push(await scroll(browser, suite, file, shot(`scroll-${file}-${run}`)));
        figures.set(
            figureKey('Scroll', SHOWN[file], 'frames per second'),
            runs.map(({ fps }) => fps),
        );
        figures.set(
            figureKey('Scroll', SHOWN[file], 'longest frame, ms'),
            runs.map(({ longest }) => longest),
        );
    }
    await browser.close();
    loads.push(os.loadavg()[0].toFixed(1));
    process.stderr.write(
        `${suite}: ${JSON.stringify(Object.fromEntries(figures))}, 1-minute load ${loads.join(' to ')}\n`,
    );
    return figures;
}

if (import.meta.main) {
    const { values } = parseArgs({
        options: { test: { type: 'string' }, smolskulls: { type: 'string' }, shots: { type: 'string' } },
    });
    if (values.test === undefined || values.smolskulls === undefined || values.shots === undefined)
        throw new Error('usage: bun office.ts --test <test.xlsx> --smolskulls <smolskulls.xlsx> --shots <folder>');
    const shots = values.shots;
    const plain = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'formula-office-')), 'plain100k.xlsx');
    if (spawnSync('python3', [path.join(HERE, 'gen.py'), plain]).status !== 0) throw new Error('gen.py failed');
    const files = new Map([
        ['plain100k.xlsx', plain],
        ['test.xlsx', path.resolve(values.test)],
        ['smolskulls.xlsx', path.resolve(values.smolskulls)],
    ]);
    const started = await startSuites();
    const measured = new Map<Suite, Figures>();
    let selfHosted: SelfHosted;
    let host: Host | undefined;
    try {
        host = await startHost(files);
        for (const suite of SUITE_NAMES) measured.set(suite, await measureSuite(host, suite, files, shots));
        const browser = await chromium.launch({ channel: 'chrome' });
        selfHosted = {
            date: new Date().toISOString().slice(0, 10),
            browser: `Chrome ${browser.version()}`,
            versions: await versions(),
        };
        await browser.close();
    } finally {
        host?.stop();
        for (const suite of started) docker(['stop', SUITES[suite].container]);
    }

    const file = path.join(HERE, 'results.json');
    const results: Results = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (results.app === undefined) throw new Error('results.json has no app block to add to');
    const measures = results.app.measures.map((measure) => ({
        ...measure,
        rows: measure.rows.map((row) => {
            const figures: Record<string, AppFigure> = { ...row.figures };
            for (const suite of SUITE_NAMES) {
                const runs = measured.get(suite)?.get(figureKey(measure.name, row.file, row.unit));
                if (runs === undefined) throw new Error(`no ${suite} figures for ${measure.name} on ${row.file}`);
                figures[suite] = { runs };
            }
            return { ...row, figures };
        }),
    }));
    fs.writeFileSync(
        file,
        `${JSON.stringify({ ...results, app: { ...results.app, selfHosted, measures } }, null, 2)}\n`,
    );
    console.log(`wrote ${file}`);
}
