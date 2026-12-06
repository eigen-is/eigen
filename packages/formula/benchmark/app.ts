// Times the README's whole-app rows in five spreadsheet apps the same way: Eigen, Google Sheets, Excel for the web,
// OnlyOffice Docs and Collabora Online. Chrome is driven with Playwright, every page at 1600x1000 CSS pixels and a
// device pixel ratio of 2, and a script in the editor's frame watches the grid's canvases, so a row ends when the
// grid shows it. Scrolls send real wheel input. It attaches to a Chrome its owner started with a debugging port, on
// a profile signed in to Google and Microsoft; the self-hosted suites run from pinned Docker images, on a Mac, whose
// Docker reaches the host's loopback as host.docker.internal. Eigen runs as a local build against the API.

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { Browser, BrowserContext, Frame, Page } from 'playwright-core';
import { chromium } from 'playwright-core';
import type { Host } from './office-host';
import { COLLABORA, HOST, ONLYOFFICE, startHost } from './office-host';
import type { AppFigure, Product, Results } from './run';

const HERE = import.meta.dir;
const CHROME = 'http://localhost:9333';
const VIEWPORT = { width: 1600, height: 1000 };
// Five opens per file and three runs of every other row; --runs makes both smaller for a trial.
let OPENS = 5;
let RUNS = 3;
// A row has settled when the grid has not changed for this long.
const SETTLE_MS = 5000;
// A run starts only below this 1-minute load: a busier machine times itself, not the app.
const MOST_LOAD = 6;
const LONGEST_MS = 180_000;
// The display runs at 120 Hz; a wheel step goes out every frame's worth of time.
const WHEEL_MS = 1000 / 120;
const EIGEN_API = 'http://localhost:8000';
const EIGEN_APP = 'http://localhost:3013';

type Workbook = 'plain100k' | 'test' | 'smolskulls';
type Scrolled = 'plain100k' | 'smolskulls';
const SHOWN: Readonly<Record<Workbook, string>> = {
    plain100k: 'plain100k',
    test: 'test',
    smolskulls: 'smolskulls by Mark Knol',
};

type Opened = { readonly page: Page; readonly editor: Frame; readonly navigated: number };

// How the harness reaches one app. Rows and pixel positions hold at the fixed viewport.
type App = {
    // Runs in the profile's own context, signed in, rather than in a fresh one.
    readonly signedIn: boolean;
    // A part of the editor frame's address, when the grid lives in a frame.
    readonly frame: string | undefined;
    readonly grid: string;
    // Origins that get the clipboard.
    readonly origins: readonly string[];
    // Loads the workbook in the tab: the same copy to read, a fresh one to edit. Returns the document's key.
    load(page: Page, file: Workbook, fresh: boolean): Promise<string>;
    // What an opened workbook asks before it can be edited or scrolled, such as Excel's repair of test.
    ready?(opened: Opened, file: Workbook): Promise<void>;
    goTo(opened: Opened, reference: string): Promise<void>;
    sheet(opened: Opened, name: string): Promise<void>;
    readonly fillDown: string;
    // Row 5's header on test's MASTER DATA sheet, in page pixels, and the menu item that inserts above it.
    readonly rowHeader: { readonly x: number; readonly y: number };
    readonly insertRow: string | RegExp;
    // The button that confirms how to split pasted text, in an app that asks.
    readonly pasteOk?: string;
    // The wheel steps, down and across, of which 120 each cover the README's distances inside the data; 0 where the
    // data is no wider than the screen, as plain100k's twelve columns are.
    readonly steps: Readonly<Record<Scrolled, readonly [number, number]>>;
    // Waits until the app has let go of a document, so its saving lands on no later run.
    released?(key: string, since: number, edited: boolean): Promise<void>;
};

declare global {
    interface Window {
        watched?: { readonly changes: [number, number][] };
    }
}

// In every frame from its first script: composite every canvas the selector matches into an 800x500 copy of the
// frame's viewport each animation frame, hash it, and keep each change as its time, in ms since the epoch, and its
// ink, the pixels that are dark or coloured. The small copy costs about 2 ms a frame.
function watch(grid: string): void {
    const changes: [number, number][] = [];
    window.watched = { changes };
    const copy = document.createElement('canvas');
    copy.width = 800;
    copy.height = 500;
    const context = copy.getContext('2d', { willReadFrequently: true });
    let last = 0;
    const tick = () => {
        const canvases = [...document.querySelectorAll<HTMLCanvasElement>(grid)].filter((c) => c.width > 0);
        if (context && canvases.length > 0) {
            const [sx, sy] = [copy.width / innerWidth, copy.height / innerHeight];
            context.fillStyle = '#fff';
            context.fillRect(0, 0, copy.width, copy.height);
            for (const canvas of canvases) {
                const box = canvas.getBoundingClientRect();
                if (box.width > 0 && box.height > 0)
                    context.drawImage(canvas, box.left * sx, box.top * sy, box.width * sx, box.height * sy);
            }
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

// A new tab at the benchmark's size, with the watcher in every frame when asked.
async function tab(context: BrowserContext, app: App, watched: boolean): Promise<Page> {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, deviceScaleFactor: 2, mobile: false });
    if (watched) await page.addInitScript(watch, app.grid);
    return page;
}

async function editorOf(page: Page, app: App): Promise<Frame> {
    const until = Date.now() + LONGEST_MS;
    for (;;) {
        const editor =
            app.frame === undefined ? page.mainFrame() : page.frames().find((f) => f.url().includes(app.frame ?? ''));
        if (editor && (await editor.$(app.grid).catch(() => null))) return editor;
        if (Date.now() > until) throw new Error(`no grid at ${page.url()}`);
        await Bun.sleep(100);
    }
}

async function openOn(page: Page, app: App, file: Workbook, fresh: boolean): Promise<Opened & { key: string }> {
    const key = await app.load(page, file, fresh);
    const navigated = await page.evaluate(() => performance.timeOrigin);
    return { page, editor: await editorOf(page, app), navigated, key };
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

// An open as a person makes one in an app they use: the app's code in the cache, and the file opened after another.
// Each run opens one of the other workbooks first, untimed, then this one in the same tab, from a blank page. One run
// before them warms the server.
async function opens(browser: Browser, app: App, file: Workbook): Promise<number[]> {
    const other: Workbook = file === 'test' ? 'smolskulls' : 'test';
    const context = await contextFor(browser, app);
    const page = await tab(context, app, true);
    const leave = async (opened: Opened & { key: string }) => {
        const since = Date.now();
        await page.goto('about:blank');
        await app.released?.(opened.key, since, false);
    };
    const times: number[] = [];
    try {
        for (let run = 0; run <= OPENS; run++) {
            const before = await openOn(page, app, other, false);
            await painted(before);
            await leave(before);
            const opened = await openOn(page, app, file, false);
            const ms = await painted(opened);
            await leave(opened);
            if (run > 0) times.push(ms);
        }
    } finally {
        await page.close();
        if (!app.signedIn) await context.close();
    }
    return times;
}

async function contextFor(browser: Browser, app: App): Promise<BrowserContext> {
    const context = app.signedIn
        ? browser.contexts()[0]
        : await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, bypassCSP: true });
    for (const origin of app.origins) await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    if (!app.signedIn && eigenToken !== undefined)
        await context.addCookies([
            { name: 'better-auth.session_token', value: eigenToken, domain: 'localhost', path: '/' },
        ]);
    return context;
}

// A row that edits: what it does before the clock starts, and the action it times.
type Edit = {
    readonly measure: string;
    readonly file: Workbook;
    prepare(opened: Opened, app: App): Promise<void>;
    act(opened: Opened, app: App): Promise<void>;
};

async function click(page: Page): Promise<void> {
    await page.mouse.down();
    await page.mouse.up();
}

const EDITS: readonly Edit[] = [
    {
        measure: 'Type and recalc',
        file: 'plain100k',
        prepare: async (opened, app) => {
            await app.goTo(opened, 'A2');
            await opened.page.keyboard.type('4242');
        },
        act: (opened) => opened.page.keyboard.press('Enter'),
    },
    {
        measure: 'Fill',
        file: 'plain100k',
        prepare: async (opened, app) => {
            await app.goTo(opened, 'M2');
            await opened.page.keyboard.type('=K2*2');
            await opened.page.keyboard.press('Enter');
            await Bun.sleep(1000);
            await app.goTo(opened, 'M2:M10001');
        },
        act: (opened, app) => opened.page.keyboard.press(app.fillDown),
    },
    {
        measure: 'Row insert',
        file: 'test',
        prepare: async (opened, app) => {
            await app.sheet(opened, 'MASTER DATA');
            await opened.page.mouse.click(app.rowHeader.x, app.rowHeader.y, { button: 'right' });
            await menuItem(opened, app.insertRow).hover();
        },
        // The clock starts at the mousedown, since a menu may act on it before the mouseup.
        act: (opened) => click(opened.page),
    },
    {
        measure: 'Paste and recalc',
        file: 'plain100k',
        // An app that asks how to split the text is timed from its OK.
        prepare: async (opened, app) => {
            await app.goTo(opened, 'A2');
            // A suite's editor frame may block the clipboard; Excel's page refuses it while its frame has the focus.
            const write = (frame: Frame) => frame.evaluate((text) => navigator.clipboard.writeText(text), pasteRows());
            await write(opened.page.mainFrame()).catch(() => write(opened.editor));
            if (app.pasteOk === undefined) return;
            await opened.page.keyboard.press('Meta+V');
            await opened.editor.locator(app.pasteOk).hover();
        },
        act: (opened, app) => (app.pasteOk === undefined ? opened.page.keyboard.press('Meta+V') : click(opened.page)),
    },
];

function menuItem(opened: Opened, text: string | RegExp) {
    return opened.editor
        .getByText(text, typeof text === 'string' ? { exact: true } : undefined)
        .filter({ visible: true })
        .first();
}

// Times one edit on a fresh copy of the workbook, from the action, in the editor frame's clock, to the grid's last
// change. Each run opens a document of its own, so no run sees another's edit.
async function edit(browser: Browser, app: App, row: Edit, shot: string): Promise<number> {
    const context = await contextFor(browser, app);
    const page = await tab(context, app, true);
    let done: { readonly key: string; readonly at: number; readonly ms: number } | undefined;
    let key: string | undefined;
    let acted = false;
    try {
        const opened = await openOn(page, app, row.file, true);
        key = opened.key;
        await settled(opened.editor, 0);
        await app.ready?.(opened, row.file);
        await row.prepare(opened, app);
        const before = (await changes(opened.editor)).length;
        const at = await opened.editor.evaluate(() => performance.timeOrigin + performance.now());
        await row.act(opened, app);
        acted = true;
        // A late repaint of the preparation can land between reading the log and the action: only later ones count.
        const after = (await settled(opened.editor, before)).filter(([time]) => time >= at);
        if (after.length === 0) throw new Error('the action changed nothing on screen');
        await page.screenshot({ path: shot });
        // The grid's changes after the action, so a late one, such as an app's own overlay, shows in the log.
        const trace = after.map(([time, ink]) => `+${Math.round(time - at)} ms (${ink} ink)`).join(', ');
        process.stderr.write(`${row.measure} changes: ${trace}\n`);
        done = { key: opened.key, at, ms: Math.round(after[after.length - 1][0] - at) };
    } catch (error) {
        await page.screenshot({ path: failed(shot) }).catch(() => undefined);
        throw error;
    } finally {
        const closed = Date.now();
        await page.close();
        if (!app.signedIn) await context.close();
        // A failed run waits too, so its document's save does not land on the run that retries it.
        if (done === undefined && key !== undefined) await app.released?.(key, closed, acted).catch(() => undefined);
    }
    await app.released?.(done.key, done.at, true);
    return done.ms;
}

function failed(shot: string): string {
    return shot.replace(/\.(\w+)$/, `-failed-${Date.now()}.$1`);
}

const KEYS = 5;
// The top left of the grid, where A2 is in every app, clear of side panels that change as an edit begins.
const CORNER = { width: 360, height: 140 };

// Times a key into a selected cell until the screen shows it, KEYS times on a fresh copy of plain100k, Escape after
// each, and returns their median. The screen is Chrome's screencast of the page: a frame comes on every change, with
// its time on the wall clock this process also reads, so a cell editor in the page, in a canvas or in tiles a server
// draws is timed the same way. The key shows in the first frame whose CORNER of the grid differs from the frame before
// the key by at least half as much as the frame 1.5 s after it does; that frame of every key is kept.
async function keystroke(browser: Browser, app: App, shot: string): Promise<number> {
    const context = await contextFor(browser, app);
    const page = await tab(context, app, true);
    const times: number[] = [];
    let done: { readonly key: string; readonly at: number } | undefined;
    let key: string | undefined;
    try {
        const opened = await openOn(page, app, 'plain100k', true);
        key = opened.key;
        await settled(opened.editor, 0);
        await app.ready?.(opened, 'plain100k');
        let grid = { x: 0, y: 0, width: 0, height: 0 };
        for (const canvas of await opened.editor.locator(app.grid).all()) {
            const box = await canvas.boundingBox();
            if (box && box.width * box.height > grid.width * grid.height) grid = box;
        }
        const cdp = await context.newCDPSession(page);
        const helper = await context.newPage();
        try {
            for (let key = 0; key < KEYS; key++) {
                // Excel at times keeps the focus in its name box after the Enter, and the key would go there.
                const inNameBox = () =>
                    opened.editor.evaluate(() => {
                        const active = document.activeElement;
                        return active instanceof HTMLInputElement && active.value.toUpperCase() === 'A2';
                    });
                for (let tries = 0; ; tries++) {
                    await app.goTo(opened, 'A2');
                    if (!(await inNameBox())) break;
                    if (tries === 2) throw new Error('the name box kept the focus');
                }
                // Off the name box, whose tooltip would fade in over the grid, to an empty part of the grid.
                await page.mouse.move(grid.x + grid.width - 40, grid.y + grid.height - 40);
                await Bun.sleep(1000);
                const frames: { time: number; data: string }[] = [];
                const frame = (event: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
                    frames.push({ time: (event.metadata.timestamp ?? 0) * 1000, data: event.data });
                    cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => undefined);
                };
                cdp.on('Page.screencastFrame', frame);
                await cdp.send('Page.startScreencast', {
                    format: 'jpeg',
                    quality: 90,
                    maxWidth: 1600,
                    maxHeight: 1000,
                });
                await Bun.sleep(700);
                const at = Date.now();
                await page.keyboard.down('4');
                await page.keyboard.up('4');
                await Bun.sleep(1500);
                await cdp.send('Page.stopScreencast');
                cdp.off('Page.screencastFrame', frame);
                await page.keyboard.press('Escape');
                const before = frames.filter(({ time }) => time < at).at(-1);
                const after = frames.filter(({ time }) => time >= at);
                if (before === undefined || after.length === 0) throw new Error('no screencast frame around the key');
                // Each frame's count of grid pixels that differ from the frame before the key, decoded in a blank page.
                const counts = await helper.evaluate(
                    async ({ images, box }) => {
                        const pixels = async (data: string) => {
                            const image = new Image();
                            image.src = `data:image/jpeg;base64,${data}`;
                            await image.decode();
                            const canvas = document.createElement('canvas');
                            [canvas.width, canvas.height] = [box.width, box.height];
                            const context = canvas.getContext('2d') as CanvasRenderingContext2D;
                            context.drawImage(image, -box.x, -box.y);
                            return context.getImageData(0, 0, box.width, box.height).data;
                        };
                        const [first, ...rest] = await Promise.all(images.map(pixels));
                        return rest.map((data) => {
                            let n = 0;
                            for (let i = 0; i < data.length; i += 4) {
                                const d =
                                    Math.abs(data[i] - first[i]) +
                                    Math.abs(data[i + 1] - first[i + 1]) +
                                    Math.abs(data[i + 2] - first[i + 2]);
                                if (d > 96) n++;
                            }
                            return n;
                        });
                    },
                    {
                        images: [before.data, ...after.map(({ data }) => data)],
                        box: {
                            x: Math.round(grid.x),
                            y: Math.round(grid.y),
                            width: Math.round(Math.min(grid.width, CORNER.width)),
                            height: Math.round(Math.min(grid.height, CORNER.height)),
                        },
                    },
                );
                const full = counts[counts.length - 1];
                const shown = counts.findIndex((n) => n >= full / 2);
                const trace = after.map(({ time }, i) => `+${Math.round(time - at)} ms (${counts[i]} px)`).join(', ');
                process.stderr.write(`Keystroke frames: ${trace}\n`);
                if (full === 0 || shown < 0) throw new Error('the key never showed');
                times.push(Math.round(after[shown].time - at));
                fs.writeFileSync(shot.replace(/\.jpg$/, `-${key}.jpg`), Buffer.from(after[shown].data, 'base64'));
                await Bun.sleep(1000);
            }
        } finally {
            await helper.close();
        }
        done = { key: opened.key, at: Date.now() };
    } catch (error) {
        await page.screenshot({ path: failed(shot) }).catch(() => undefined);
        throw error;
    } finally {
        const closed = Date.now();
        await page.close();
        if (!app.signedIn) await context.close();
        // A failed run may have left a key in a cell, so it waits as for an edited document.
        if (done === undefined && key !== undefined) await app.released?.(key, closed, true).catch(() => undefined);
    }
    // Escape leaves the document as it was, so a suite lets go of it as of one only opened.
    await app.released?.(done.key, done.at, false);
    return times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
}

// Runs one timed run again, up to twice, when it fails, such as a grid that never settles. The failed screen is kept.
async function retried<T>(what: string, run: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        while (os.loadavg()[0] >= MOST_LOAD) await Bun.sleep(5000);
        try {
            return await run();
        } catch (error) {
            if (attempt === 3) throw error;
            process.stderr.write(`${what} failed, trying again: ${error instanceof Error ? error.message : error}\n`);
        }
    }
}

// The grid's middle in page pixels: the middle of its largest canvas.
async function middle(opened: Opened, app: App): Promise<{ x: number; y: number }> {
    let best = { x: 0, y: 0, area: 0 };
    for (const canvas of await opened.editor.locator(app.grid).all()) {
        const box = await canvas.boundingBox();
        if (box && box.width * box.height > best.area)
            best = { x: box.x + box.width / 2, y: box.y + box.height / 2, area: box.width * box.height };
    }
    return best;
}

// 120 wheel steps down and 120 across, one every 1/120 s as real input at the grid's middle. Either it times every
// frame on the editor's main thread, or, in a pass of its own since the reading costs frames, it reads the ink of
// every frame while going down and counts the frames with at least half the ink of the grid before the scroll.
async function scroll(browser: Browser, app: App, file: Scrolled, shot: string, values: boolean) {
    const context = await contextFor(browser, app);
    const page = await tab(context, app, false);
    let [began, downEnded, ended] = [0, 0, 0];
    let frames: [number, number, number][] = [];
    let key: string | undefined;
    let measured = false;
    try {
        const opened = await openOn(page, app, file, false);
        key = opened.key;
        // Every app gets the same time to finish loading before the scroll.
        await Bun.sleep(8000);
        await app.ready?.(opened, file);
        if (file === 'smolskulls') await app.sheet(opened, 'ALL SMOLSKULLS');
        // Excel reopens a workbook where its last viewer left it, so every scroll starts from A1.
        await app.goTo(opened, 'A1');
        await Bun.sleep(1500);
        const at = await middle(opened, app);
        await page.mouse.move(at.x, at.y);
        await opened.editor.evaluate(
            ({ grid, values }) => {
                const w = window as unknown as { frames_: [number, number, number][]; ticking: boolean };
                w.frames_ = [];
                w.ticking = true;
                const copy = document.createElement('canvas');
                copy.width = 400;
                copy.height = 250;
                const context = copy.getContext('2d', { willReadFrequently: true });
                const ink = (): [number, number] => {
                    if (!values || !context) return [0, 0];
                    const [sx, sy] = [copy.width / innerWidth, copy.height / innerHeight];
                    context.fillStyle = '#fff';
                    context.fillRect(0, 0, copy.width, copy.height);
                    for (const canvas of document.querySelectorAll<HTMLCanvasElement>(grid)) {
                        const box = canvas.getBoundingClientRect();
                        if (canvas.width > 0 && box.width > 0 && box.height > 0)
                            context.drawImage(canvas, box.left * sx, box.top * sy, box.width * sx, box.height * sy);
                    }
                    const pixels = context.getImageData(0, 0, copy.width, copy.height).data;
                    let [n, hash] = [0, 0];
                    for (let i = 0; i < pixels.length; i += 4) {
                        const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
                        if (r + g + b < 450 || Math.max(r, g, b) - Math.min(r, g, b) > 40) n++;
                        hash = (hash * 31 + r + g * 7 + b * 13) | 0;
                    }
                    return [n, hash];
                };
                const frame = () => {
                    w.frames_.push([performance.timeOrigin + performance.now(), ...ink()]);
                    if (w.ticking) requestAnimationFrame(frame);
                };
                requestAnimationFrame(frame);
            },
            { grid: app.grid, values },
        );
        await Bun.sleep(300);
        const cdp = await context.newCDPSession(page);
        const [down, across] = app.steps[file];
        const sent: Promise<unknown>[] = [];
        const start = performance.now();
        began = Date.now();
        for (let n = 0; n < (across === 0 ? 120 : 240); n++) {
            if (n === 120) downEnded = Date.now();
            const [deltaX, deltaY] = n < 120 ? [0, down] : [across, 0];
            sent.push(cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX, deltaY }));
            await Bun.sleep(Math.max(0, start + (n + 1) * WHEEL_MS - performance.now()));
        }
        await Promise.all(sent);
        ended = Date.now();
        if (downEnded === 0) downEnded = ended;
        await Bun.sleep(300);
        frames = await opened.editor.evaluate(() => {
            const w = window as unknown as { frames_: [number, number, number][]; ticking: boolean };
            w.ticking = false;
            return w.frames_;
        });
        await Bun.sleep(1500);
        await page.screenshot({ path: shot });
        measured = true;
    } finally {
        const closed = Date.now();
        await page.close();
        if (!app.signedIn) await context.close();
        // OnlyOffice reopens a read under the same key, and an open before it lets go would join this run's document.
        // A failed run waits too, but its error is the one that counts.
        const release = key === undefined ? undefined : app.released?.(key, closed, false);
        await (measured ? release : release?.catch(() => undefined));
    }
    const before = frames.filter(([time]) => time < began).map(([, ink]) => ink);
    const reference = before.sort((a, b) => a - b)[Math.floor(before.length / 2)];
    const going = frames.filter(([time]) => time >= began && time < downEnded + 50);
    const times = frames.map(([time]) => time).filter((time) => time >= began && time <= ended + 50);
    const gaps = times.slice(1).map((time, i) => time - times[i]);
    if (gaps.length === 0 || going.length === 0 || reference === undefined)
        throw new Error('the editor drew no frames around the scroll');
    return {
        frame: Math.round(((times[times.length - 1] - times[0]) * 10) / gaps.length) / 10,
        longest: Math.round(Math.max(...gaps)),
        shown: Math.round((going.filter(([, ink]) => ink >= reference / 2).length * 1000) / going.length) / 10,
        // The frames going down whose grid differs from the frame before: a grid that waits out the input moves little.
        moved: going.filter(([, , hash], i) => i > 0 && hash !== going[i - 1][2]).length,
        frames: going.length,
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

// --- The apps --------------------------------------------------------------------------------------------------

let eigenToken: string | undefined;

// Eigen: every copy is uploaded to the benchmark user's drive and converted through the API. Its name box shows the
// selection but takes no input, so cells are reached by clicking the canvas and ranges by extending with keys.
async function eigenApp(files: ReadonlyMap<Workbook, string>, token: string): Promise<App> {
    eigenToken = token;
    const headers = { cookie: `better-auth.session_token=${token}`, origin: EIGEN_APP };
    const json = async (url: string, init?: RequestInit) => {
        const response = await fetch(`${EIGEN_API}${url}`, { ...init, headers });
        if (!response.ok) throw new Error(`${url}: ${response.status} ${await response.text()}`);
        return response.json();
    };
    const owner: string = (await json('/auth/get-session')).user.id;
    const root: string = (await json(`/drive/${owner}/default/root`)).id;
    const upload = async (file: Workbook) => {
        const form = new FormData();
        form.append(
            'file',
            new File([await Bun.file(files.get(file) ?? '').arrayBuffer()], `${file}-${Date.now()}.xlsx`),
        );
        const [uploaded] = await json(`/drive/${owner}/default/file/${root}`, { method: 'POST', body: form });
        return (await json(`/drive/${owner}/default/file/${uploaded.id}/convert/eigensheets`, { method: 'POST' })).id;
    };
    const kept = new Map<Workbook, string>();
    for (const file of ['plain100k', 'test', 'smolskulls'] as const) kept.set(file, await upload(file));
    const cells: Record<string, { x: number; y: number }> = {
        A1: { x: 77, y: 152 },
        A2: { x: 77, y: 172 },
        M2: { x: 845, y: 172 },
    };
    const nameBox = (opened: Opened) =>
        opened.page.evaluate(() => document.querySelector('div.w-full.text-center.px-2')?.textContent?.trim() ?? '');
    return {
        signedIn: false,
        frame: undefined,
        grid: 'canvas',
        origins: [EIGEN_APP],
        load: async (page, file, fresh) => {
            const id = fresh ? await upload(file) : (kept.get(file) ?? '');
            await page.goto(`${EIGEN_APP}/sheets/sheet/${owner}/default/${id}`);
            return id;
        },
        goTo: async (opened, reference) => {
            const [from, to] = reference.split(':');
            const cell = cells[from];
            if (!cell) throw new Error(`no position for ${from}`);
            await opened.page.mouse.click(cell.x, cell.y);
            if (to === undefined) return;
            const target = Number(to.replace(/^\D+/, ''));
            for (let presses = 0; ; presses++) {
                const row = Number(/(\d+)$/.exec(await nameBox(opened))?.[1] ?? 0);
                if (row === target) return;
                if (presses > 2000) throw new Error(`could not select ${reference}`);
                await opened.page.keyboard.press(
                    row < target - 40 ? 'Shift+PageDown' : row < target ? 'Shift+ArrowDown' : 'Shift+ArrowUp',
                );
            }
        },
        sheet: async (opened, name) => {
            await opened.page.locator('div.h-8.select-none div[tabindex="0"]:not(.hidden)', { hasText: name }).click();
            await Bun.sleep(4000);
        },
        fillDown: 'Meta+D',
        rowHeader: { x: 22, y: 254 },
        insertRow: 'Insert 1 row above',
        steps: { plain100k: [1667, 0], smolskulls: [57, 51] },
    };
}

// Excel for the web: the grid is tiles of canvas in a frame from another origin. Every copy is an upload from
// Excel's start page into the signed-in OneDrive, which opens it in the same tab.
async function excelApp(
    browser: Browser,
    files: ReadonlyMap<Workbook, string>,
    reuse: readonly string[] | undefined,
): Promise<App> {
    const upload = async (page: Page, file: Workbook) => {
        await page.goto('https://www.office.com/launch/excel', { waitUntil: 'domcontentloaded' });
        const button = page.getByRole('button', { name: 'Upload a file' });
        await button.waitFor({ timeout: 60_000 });
        const chooser = page.waitForEvent('filechooser');
        await button.click();
        await (await chooser).setFiles(files.get(file) ?? '');
        await page.waitForURL(/doc2\.aspx|Doc\.aspx/i, { timeout: LONGEST_MS });
        return page.url();
    };
    const kept = new Map<Workbook, string>();
    const page = await browser.contexts()[0].newPage();
    for (const [i, file] of (['plain100k', 'test', 'smolskulls'] as const).entries())
        kept.set(file, reuse?.[i] ?? (await upload(page, file)));
    await page.close();
    process.stderr.write(`excel copies: --excel '${[...kept.values()].join(' ')}'\n`);
    const nameBox = '#FormulaBar-NameBox-input';
    // Excel finds test's links outdated and offers a repair: Skip, then Save and continue.
    const press = async (opened: Opened, text: string) => {
        const button = opened.editor.locator('button', { hasText: text }).filter({ visible: true }).first();
        await button.waitFor({ timeout: 60_000 });
        await button.click();
        await Bun.sleep(1500);
    };
    const goTo = async (opened: Opened, reference: string) => {
        await opened.page.keyboard.press('Escape');
        await opened.editor.click(nameBox);
        await opened.editor.waitForFunction((id) => document.activeElement?.id === id, nameBox.slice(1));
        await opened.page.keyboard.press('ControlOrMeta+A');
        await opened.page.keyboard.type(reference);
        await opened.page.keyboard.press('Enter');
        await Bun.sleep(800);
    };
    return {
        signedIn: true,
        frame: 'xlviewerinternal.aspx',
        grid: 'canvas.ewr-sheettable',
        origins: ['https://euc-excel.officeapps.live.com', 'https://infinl-my.sharepoint.com'],
        load: async (page, file, fresh) => {
            if (fresh) return upload(page, file);
            await page.goto(kept.get(file) ?? '', { waitUntil: 'commit' });
            return page.url();
        },
        ready: async (opened, file) => {
            if (file !== 'test') return;
            await press(opened, 'Skip');
            await press(opened, 'Save and continue');
            await Bun.sleep(4000);
        },
        goTo,
        sheet: (opened, name) => goTo(opened, `'${name}'!A1`),
        fillDown: 'Meta+D',
        rowHeader: { x: 45, y: 412 },
        insertRow: /^Insert 1 Row Above/,
        steps: { plain100k: [1667, 0], smolskulls: [59, 51] },
    };
}

// Google Sheets: the copies are Sheets of the workbooks in the signed-in Drive; an edit runs on a copy made through
// the copy page, which opens it. Its import of an xlsx drops the empty cells past column Z, fill and all, and those are
// smolskulls' pixel art: its smolskulls is the Sheet the others' smolskulls.xlsx was exported from, its cells pasted.
function googleApp(ids: Readonly<Record<Workbook, string>>): App {
    const nameBox = '#t-name-box';
    const goTo = async (opened: Opened, reference: string) => {
        await opened.page.keyboard.press('Escape');
        await opened.page.click(nameBox);
        await opened.page.keyboard.press('ControlOrMeta+A');
        await opened.page.keyboard.type(reference);
        await opened.page.keyboard.press('Enter');
        await Bun.sleep(800);
    };
    return {
        signedIn: true,
        frame: undefined,
        grid: 'canvas',
        origins: ['https://docs.google.com'],
        load: async (page, file, fresh) => {
            const address = `https://docs.google.com/spreadsheets/d/${ids[file]}`;
            if (!fresh) {
                await page.goto(`${address}/edit`, { waitUntil: 'commit' });
                return ids[file];
            }
            await page.goto(`${address}/copy`);
            await page.getByRole('button', { name: 'Make a copy' }).click();
            await page.waitForURL((url) => url.pathname.includes('/d/') && !url.pathname.includes(ids[file]), {
                timeout: LONGEST_MS,
            });
            return page.url();
        },
        goTo,
        sheet: (opened, name) => goTo(opened, `'${name}'!A1`),
        // Gemini's panel opens beside some workbooks and narrows the grid, and a notice about the file's label
        // shows above it on some opens and not others: both go, so the grid has one size.
        ready: async (opened) => {
            const gemini = opened.page.getByRole('complementary', { name: 'Gemini' });
            if (await gemini.isVisible()) await gemini.getByRole('button', { name: /close/i }).first().click();
            const notice = opened.page.getByRole('button', { name: 'Close banner' }).filter({ visible: true });
            if ((await notice.count()) > 0) await notice.first().click();
        },
        fillDown: 'Meta+D',
        rowHeader: { x: 51, y: 306 },
        insertRow: /^Insert 1 row above/,
        steps: { plain100k: [1687, 0], smolskulls: [57, 58] },
    };
}

type Suite = 'onlyoffice' | 'collabora';
const SUITES: Readonly<
    Record<
        Suite,
        {
            readonly container: string;
            readonly image: string;
            readonly ready: string;
            readonly run: readonly string[];
            readonly app: Omit<App, 'load' | 'goTo' | 'sheet' | 'released'>;
            readonly nameBox: string;
            sheet(name: string): string;
        }
    >
> = {
    onlyoffice: {
        container: 'formula-benchmark-onlyoffice',
        image: 'onlyoffice/documentserver@sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3',
        ready: `${ONLYOFFICE}/healthcheck`,
        run: ['-p', '127.0.0.1:8090:80', '-e', 'JWT_ENABLED=false', '-e', 'ALLOW_PRIVATE_IP_ADDRESS=true'],
        nameBox: '#ce-cell-name',
        sheet: (name) => `'${name}'!A1`,
        app: {
            signedIn: false,
            frame: 'spreadsheeteditor',
            grid: '#ws-canvas',
            origins: [HOST, ONLYOFFICE],
            fillDown: 'Control+D',
            rowHeader: { x: 88, y: 341 },
            insertRow: 'Insert row above',
            steps: { plain100k: [1667, 0], smolskulls: [57, 51] },
        },
    },
    collabora: {
        container: 'formula-benchmark-collabora',
        image: 'collabora/code@sha256:a2f5d4e88addd46033d8440f7a13b82f7e6fe444bf8c6b5a3eadc789f0b5342b',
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
        nameBox: '#pos_window-input-address',
        sheet: (name) => `$'${name}'.A1`,
        app: {
            signedIn: false,
            frame: 'cool.html',
            grid: '#document-canvas',
            origins: [HOST, COLLABORA],
            fillDown: 'Meta+D',
            rowHeader: { x: 53, y: 323 },
            insertRow: 'Insert Rows Above',
            pasteOk: '#ok-button',
            steps: { plain100k: [1417, 0], smolskulls: [57, 53] },
        },
    },
};

// A self-hosted suite opens the workbooks through the host beside this file. OnlyOffice's key names a document the
// server keeps converted, so a read reuses it; Collabora gets a new document each time. The host page sets
// window.ready once the editor has the document.
function suiteApp(suite: Suite, host: Host, files: ReadonlyMap<Workbook, string>): App {
    const { app, nameBox, sheet } = SUITES[suite];
    const goTo = async (opened: Opened, reference: string) => {
        // Escape first: Collabora sometimes leaves its formula suggestions open after Enter, over the name box.
        await opened.page.keyboard.press('Escape');
        await opened.editor.click(nameBox);
        await opened.page.keyboard.press('ControlOrMeta+A');
        await opened.page.keyboard.type(reference);
        await opened.page.keyboard.press('Enter');
        await Bun.sleep(800);
    };
    return {
        ...app,
        // Collabora shows its welcome and its tour only to a first visit, so every page is one that has seen them.
        load: async (page, file, fresh) => {
            if (suite === 'collabora')
                await page.addInitScript(() => {
                    if (location.port !== '9980') return;
                    localStorage.setItem('WSDWelcomeVersion', '26.04.6.2');
                    localStorage.setItem('spreadsheet.onboardingTourSeen', 'true');
                });
            const stat = fs.statSync(files.get(file) ?? '');
            const key =
                suite === 'onlyoffice' && !fresh
                    ? `${file}-${stat.size}-${Math.round(stat.mtimeMs)}`
                    : `${file}-${Date.now()}`;
            await page.goto(`${HOST}/${suite}/${file}.xlsx?id=${encodeURIComponent(key)}`);
            await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true, null, {
                timeout: LONGEST_MS,
            });
            return key;
        },
        goTo,
        sheet: (opened, name) => goTo(opened, sheet(name)),
        // OnlyOffice holds a document until every tab on it has gone, and an open before that would join it. Either
        // suite saves an edited one after its last tab, seconds of work that would otherwise land on the next run;
        // Collabora says nothing when it lets go of one no one edited.
        released: async (key, since, edited) => {
            if (suite === 'collabora' && !edited) return;
            const until = Date.now() + LONGEST_MS;
            while ((host.closedAt.get(key) ?? 0) < since) {
                if (Date.now() > until) throw new Error(`${suite} kept ${key} open`);
                await Bun.sleep(250);
            }
        },
    };
}

function docker(args: readonly string[]): string {
    const done = spawnSync('docker', args, { encoding: 'utf8' });
    if (done.status !== 0) throw new Error(`docker ${args.join(' ')}: ${done.stderr}`);
    return done.stdout.trim();
}

// Starts each suite's container unless it runs, and waits until it answers. Returns the ones it started.
async function startSuites(): Promise<Suite[]> {
    const names = Object.keys(SUITES) as Suite[];
    const started = names.filter((suite) => {
        const { container, image, run } = SUITES[suite];
        const running = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', container], { encoding: 'utf8' });
        if (running.stdout.trim() === 'true') return false;
        if (running.status === 0) docker(['rm', '-f', container]);
        docker(['run', '-d', '--name', container, ...run, image]);
        return true;
    });
    for (const suite of names) {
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

type Figures = Map<string, number[]>;

function figureKey(measure: string, file: string, unit: string): string {
    return `${measure}|${file}|${unit}`;
}

// Every row for one app. Each edit and scroll leaves its last screen in the shots folder, the proof that it did what
// it says.
async function measure(
    browser: Browser,
    name: Product,
    app: App,
    shots: string,
    only: string | undefined,
    files: readonly Workbook[],
) {
    const figures: Figures = new Map();
    const loads = [os.loadavg()[0].toFixed(1)];
    const shot = (what: string, type = 'png') => path.join(shots, `${name}-${what}.${type}`);
    const wanted = (part: string) => only === undefined || only.split(',').includes(part);
    if (wanted('opens'))
        for (const file of (['test', 'smolskulls', 'plain100k'] as const).filter((file) => files.includes(file))) {
            const runs = await retried(`${name} opens ${file}`, () => opens(browser, app, file));
            figures.set(figureKey('Open', SHOWN[file], 'ms'), runs);
            process.stderr.write(`${name} opens ${file}: ${runs}\n`);
        }
    if (wanted('edits'))
        for (const row of EDITS.filter((row) => files.includes(row.file))) {
            const runs: number[] = [];
            for (let run = 0; run < RUNS; run++)
                runs.push(
                    await retried(`${name} ${row.measure}`, () =>
                        edit(browser, app, row, shot(`${row.measure}-${run}`)),
                    ),
                );
            figures.set(figureKey(row.measure, SHOWN[row.file], 'ms'), runs);
            process.stderr.write(`${name} ${row.measure}: ${runs}\n`);
        }
    if (wanted('keys') && files.includes('plain100k')) {
        const runs: number[] = [];
        for (let run = 0; run < RUNS; run++)
            runs.push(
                await retried(`${name} Keystroke`, () => keystroke(browser, app, shot(`Keystroke-${run}`, 'jpg'))),
            );
        figures.set(figureKey('Keystroke', SHOWN.plain100k, 'ms'), runs);
        process.stderr.write(`${name} Keystroke: ${runs}\n`);
    }
    if (wanted('scrolls'))
        for (const file of (['plain100k', 'smolskulls'] as const).filter((file) => files.includes(file))) {
            const runs: { frame: number; longest: number }[] = [];
            const shown: number[] = [];
            for (let run = 0; run < RUNS; run++)
                runs.push(
                    await retried(`${name} scroll ${file}`, () =>
                        scroll(browser, app, file, shot(`scroll-${file}-${run}`), false),
                    ),
                );
            for (let run = 0; run < RUNS; run++) {
                const counted = await retried(`${name} values ${file}`, () =>
                    scroll(browser, app, file, shot(`values-${file}-${run}`), true),
                );
                shown.push(counted.shown);
                process.stderr.write(`${name} values ${file}: moved in ${counted.moved} of ${counted.frames} frames\n`);
            }
            figures.set(
                figureKey('Scroll', SHOWN[file], 'average frame, ms'),
                runs.map(({ frame }) => frame),
            );
            figures.set(
                figureKey('Scroll', SHOWN[file], 'longest frame, ms'),
                runs.map(({ longest }) => longest),
            );
            figures.set(figureKey('Scroll', SHOWN[file], 'frames showing values, %'), shown);
            process.stderr.write(`${name} scroll ${file}: ${JSON.stringify(runs)}, values ${shown}\n`);
        }
    loads.push(os.loadavg()[0].toFixed(1));
    process.stderr.write(`${name}: 1-minute load ${loads.join(' to ')}\n`);
    return figures;
}

// One app's measured figures, as a run leaves them in the shots folder and --save reads them back.
type Measured = {
    readonly date: string;
    readonly browser: string;
    // Eigen's commit, or a self-hosted suite's version.
    readonly version?: string;
    readonly figures: Readonly<Record<string, number[]>>;
};

const PRODUCTS: readonly Product[] = ['eigen', 'google', 'excel', 'onlyoffice', 'collabora'];

async function versionOf(name: Product, commit?: string): Promise<string | undefined> {
    if (name === 'eigen')
        return commit ?? spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    if (name === 'onlyoffice')
        return docker(['exec', SUITES.onlyoffice.container, 'dpkg-query', '-W', 'onlyoffice-documentserver']).split(
            '\t',
        )[1];
    if (name !== 'collabora') return undefined;
    const capabilities: unknown = await (await fetch(`${COLLABORA}/hosting/capabilities`)).json();
    if (typeof capabilities !== 'object' || capabilities === null || !('productVersion' in capabilities))
        throw new Error("Collabora's capabilities name no version");
    return String(capabilities.productVersion);
}

// Writes the figures of every app measured into the folder into the results file, a row's figures per app. A unit
// no row has yet gets a row of its own after its file's last row.
function save(folder: string): void {
    const file = path.join(HERE, 'results.json');
    const results: Results = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (results.app === undefined) throw new Error('results.json has no app block to add to');
    const found = new Map<Product, Measured>();
    for (const name of fs.readdirSync(folder)) {
        const product = /^figures-(\w+)\.json$/.exec(name)?.[1] as Product | undefined;
        if (product !== undefined && PRODUCTS.includes(product))
            found.set(product, JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')));
    }
    const measures = results.app.measures.map((measure) => {
        const rows = [...measure.rows];
        for (const each of found.values())
            for (const key of Object.keys(each.figures)) {
                const [name, file, unit] = key.split('|');
                if (name !== measure.name || rows.some((row) => row.file === file && row.unit === unit)) continue;
                const after = rows.findLastIndex((row) => row.file === file);
                const missing: AppFigure = { missing: 'not measured' };
                rows.splice(after + 1, 0, {
                    file,
                    unit,
                    figures: Object.fromEntries(PRODUCTS.map((product) => [product, missing])) as Record<
                        Product,
                        AppFigure
                    >,
                });
            }
        return {
            ...measure,
            rows: rows.map((row) => {
                const figures: Record<string, AppFigure> = { ...row.figures };
                for (const [product, each] of found) {
                    const runs = each.figures[figureKey(measure.name, row.file, row.unit)];
                    if (runs !== undefined) figures[product] = { runs };
                }
                return { ...row, figures };
            }),
        };
    });
    const latest = [...found.values()].sort((a, b) => a.date.localeCompare(b.date)).at(-1);
    const version = (product: Product, kept: string) => found.get(product)?.version ?? kept;
    const app = results.app;
    fs.writeFileSync(
        file,
        `${JSON.stringify(
            {
                ...results,
                app: {
                    ...app,
                    date: latest?.date ?? app.date,
                    browser: latest?.browser ?? app.browser,
                    head: version('eigen', app.head),
                    versions: {
                        onlyoffice: version('onlyoffice', app.versions.onlyoffice),
                        collabora: version('collabora', app.versions.collabora),
                    },
                    measures,
                },
            },
            null,
            2,
        )}\n`,
    );
    console.log(`wrote ${[...found.keys()].join(', ')} into ${file}`);
}

if (import.meta.main) {
    const { values } = parseArgs({
        options: {
            apps: { type: 'string' },
            parts: { type: 'string' },
            test: { type: 'string' },
            smolskulls: { type: 'string' },
            shots: { type: 'string' },
            google: { type: 'string' },
            // Excel copies kept from an earlier run, as the run prints them, instead of new uploads.
            excel: { type: 'string' },
            runs: { type: 'string' },
            // The workbooks to open, edit and scroll, when not all three.
            files: { type: 'string' },
            // Wheel steps to try instead of the app's, as file=down,across, to fit them to the distances.
            steps: { type: 'string', multiple: true },
            // A shots folder whose figures go into the results file; nothing is measured.
            save: { type: 'string' },
            // The commit of the Eigen build served on EIGEN_APP, when it is not this checkout's.
            commit: { type: 'string' },
        },
    });
    if (values.save !== undefined) {
        save(values.save);
        process.exit(0);
    }
    if (values.test === undefined || values.smolskulls === undefined || values.shots === undefined)
        throw new Error(
            'usage: EIGEN_SESSION=<token> bun app.ts --test <test.xlsx> --smolskulls <smolskulls.xlsx> --shots <folder> ' +
                '--google <plain100k id>,<test id>,<smolskulls id> [--apps eigen,google,...] [--parts opens,edits,keys,scrolls] [--commit <served build>]\n' +
                '       bun app.ts --save <shots folder>',
        );
    const shots = values.shots;
    if (values.runs !== undefined) {
        OPENS = Number(values.runs);
        RUNS = Number(values.runs);
    }
    fs.mkdirSync(shots, { recursive: true });
    const plain = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'formula-app-')), 'plain100k.xlsx');
    if (spawnSync('python3', [path.join(HERE, 'gen.py'), plain]).status !== 0) throw new Error('gen.py failed');
    const files = new Map<Workbook, string>([
        ['plain100k', plain],
        ['test', path.resolve(values.test)],
        ['smolskulls', path.resolve(values.smolskulls)],
    ]);
    const names = (values.apps ?? PRODUCTS.join(',')).split(',') as Product[];
    const browser = await chromium.connectOverCDP(CHROME);
    const usesSuites = names.some((name) => name === 'onlyoffice' || name === 'collabora');
    const started = usesSuites ? await startSuites() : [];
    let host: Host | undefined;
    try {
        if (usesSuites) host = await startHost(new Map([...files].map(([file, where]) => [`${file}.xlsx`, where])));
        for (const name of names) {
            const app =
                name === 'eigen'
                    ? await eigenApp(files, process.env.EIGEN_SESSION ?? '')
                    : name === 'excel'
                      ? await excelApp(browser, files, values.excel?.split(' '))
                      : name === 'google'
                        ? googleApp(
                              Object.fromEntries(
                                  (['plain100k', 'test', 'smolskulls'] as const).map((file, i) => [
                                      file,
                                      (values.google ?? '').split(',')[i],
                                  ]),
                              ) as Record<Workbook, string>,
                          )
                        : suiteApp(name, host as Host, files);
            const steps = { ...app.steps };
            for (const each of values.steps ?? []) {
                const [file, pair] = each.split('=');
                steps[file as Scrolled] = pair.split(',').map(Number) as [number, number];
            }
            const figures = await measure(
                browser,
                name,
                { ...app, steps },
                shots,
                values.parts,
                (values.files ?? 'test,smolskulls,plain100k').split(',') as Workbook[],
            );
            // Each app's figures as soon as it is done, so a later failure keeps them.
            const measured: Measured = {
                date: new Date().toISOString().slice(0, 10),
                browser: `Chrome ${browser.version()}`,
                version: await versionOf(name, values.commit),
                figures: Object.fromEntries(figures),
            };
            fs.writeFileSync(path.join(shots, `figures-${name}.json`), `${JSON.stringify(measured, null, 2)}\n`);
        }
    } finally {
        host?.stop();
        for (const suite of started) docker(['stop', SUITES[suite].container]);
    }
    console.log(`wrote the figures into ${shots}; bun app.ts --save ${shots} puts them in results.json`);
    // The open connection to the owner's Chrome keeps the process alive, and closing it could close their Chrome.
    process.exit(0);
}
