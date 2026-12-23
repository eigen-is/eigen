// A built app page starts what every app needs first beside its scripts: the session and the server's config. The
// browser hands a preload to the app's own request only when both name the same URL and both send the cookies. The
// website's pages draw without either, so they start neither.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { createAppConfig } from '../../../../vite.shared.config';

const root = mkdtempSync(path.join(tmpdir(), 'eigen-preload-'));

beforeAll(() => {
    writeFileSync(path.join(root, 'index.html'), '<html><head></head><body></body></html>');
});
afterAll(() => rmSync(root, { recursive: true }));

// An empty page built with Eigen's own plugins of an app's config, without the router and React ones an app needs.
async function builtPage(appName: string): Promise<string> {
    const { base, plugins = [] } = createAppConfig(appName);
    const own = plugins.filter((plugin) => plugin && 'name' in plugin && plugin.name.startsWith('eigen-'));
    const outDir = path.join(root, 'dist', appName);
    await build({ root, base, configFile: false, logLevel: 'error', plugins: own, build: { outDir } });
    return Bun.file(path.join(outDir, 'index.html')).text();
}

function preloads(html: string): Record<string, string>[] {
    const links = html.match(/<link rel="preload"[^>]*>/g) ?? [];
    return links.map((link) => Object.fromEntries([...link.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v])));
}

describe('the preloads of a built page', () => {
    test("an app's page starts the session and the config, with the cookies", async () => {
        const read = { rel: 'preload', as: 'fetch', crossorigin: 'use-credentials' };
        expect(preloads(await builtPage('drive'))).toEqual([
            { ...read, href: '/eigen/auth/get-session' },
            { ...read, href: '/eigen/p/config' },
        ]);
    });

    test('a page of the website starts nothing', async () => {
        expect(preloads(await builtPage('index'))).toEqual([]);
    });
});
