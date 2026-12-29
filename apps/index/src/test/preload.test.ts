// A built app page starts what every app needs first beside its scripts: the session, the server's config and the font
// of its text. The browser hands a preload to the app's own request only when both name the same URL and send the
// cookies alike. The website's pages are drawn before any script runs, so they start nothing. Every page loads the
// server's own look, after Eigen's styles.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { createAppConfig } from '../../../../vite.shared.config';

const root = mkdtempSync(path.join(tmpdir(), 'eigen-preload-'));

beforeAll(() => {
    const page =
        '<html><head></head><body><div id="app"></div><script type="module" src="./main.ts"></script></body></html>';
    writeFileSync(path.join(root, 'index.html'), page);
    const fontRules = path.resolve(import.meta.dirname, '../../../../packages/ui/src/styles/fonts.css');
    writeFileSync(path.join(root, 'main.ts'), `import ${JSON.stringify(fontRules)};`);
});
afterAll(() => rmSync(root, { recursive: true }));

// A page that only has the font rules, built with Eigen's own plugins of an app's config, without the router and React
// ones an app needs.
async function builtPage(appName: string): Promise<string> {
    const { base, plugins = [] } = createAppConfig(appName);
    const own = plugins.filter((plugin) => plugin && 'name' in plugin && plugin.name.startsWith('eigen-'));
    const outDir = path.join(root, 'dist', appName);
    await build({ root, base, configFile: false, logLevel: 'error', plugins: own, build: { outDir } });
    return Bun.file(path.join(outDir, 'index.html')).text();
}

async function builtCss(appName: string): Promise<string> {
    const assets = path.join(root, 'dist', appName, 'assets');
    const [file = 'no stylesheet'] = readdirSync(assets).filter((name) => name.endsWith('.css'));
    return Bun.file(path.join(assets, file)).text();
}

function preloads(html: string): Record<string, string>[] {
    const links = html.match(/<link rel="preload"[^>]*>/g) ?? [];
    return links.map((link) => Object.fromEntries([...link.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v])));
}

describe('the preloads of a built page', () => {
    test("an app's page starts the session and the config with the cookies, and the file its font rule names", async () => {
        const [session, config, font, ...others] = preloads(await builtPage('drive'));
        const read = { rel: 'preload', as: 'fetch', crossorigin: 'use-credentials' };
        expect(session).toEqual({ ...read, href: '/eigen/auth/get-session' });
        expect(config).toEqual({ ...read, href: '/eigen/p/config' });
        expect(font).toMatchObject({ rel: 'preload', as: 'font', crossorigin: 'anonymous' });
        const fontUrls = (await builtCss('drive')).match(/\/drive\/assets\/Inter-Variable\.latin-(?!ext-)[^)"']+/g);
        expect(fontUrls).toEqual([font?.href ?? 'no font preload']);
        expect(others).toEqual([]);
    });

    test('a page of the website starts nothing', async () => {
        expect(preloads(await builtPage('index'))).toEqual([]);
    });
});

describe("the server's own look in a built page", () => {
    const stylesheets = (html: string) =>
        [...html.matchAll(/<link rel="stylesheet"[^>]*href="([^"]*)"/g)].map(([, href]) => href);

    test('comes before the content, which waits for it, and after the styles of Eigen itself', async () => {
        for (const appName of ['drive', 'index']) {
            const page = await builtPage(appName);
            expect(stylesheets(page)).toEqual([expect.stringContaining('/assets/'), '/eigen/p/look.css']);
            expect(page.indexOf('look.css')).toBeLessThan(page.indexOf('<div id="app">'));
        }
    });

    test("leaves the owner's own CSS out of Admin", async () => {
        expect(stylesheets(await builtPage('admin'))).toContain('/eigen/p/look.css?custom=off');
    });
});
