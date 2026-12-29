// The Vite config of every web app: each app's own config calls createAppConfig with its name, which sets the app's base
// path, dev port and build folder and adds the plugins all apps share, such as the security headers in each app's HTML,
// the server's own look, what a built page loads beside its scripts, and the React Compiler. Scripts that start a dev
// stack of their own read the ports from APP_PORTS.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vite';
import { APP_URLS } from './packages/lib/src/constants/app-urls.ts';
import { buildSecurityMetaTags, THEME_FLASH_SCRIPT } from './vite.security-headers.ts';

export const APP_PORTS: Record<string, number> = {
    index: 3000,
    mail: 3001,
    drive: 3002,
    contacts: 3003,
    space: 3004,
    calendar: 3005,
    docs: 3006,
    stickies: 3007,
    chat: 3008,
    admin: 3009,
    slides: 3012,
    sheets: 3013,
    vector: 3014,
};

const sharedWebAssetDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), 'apps/index/public');
const sharedWebAssets = [
    ['app-icon.svg', 'image/svg+xml'],
    ['favicon.svg', 'image/svg+xml'],
    ['safari-pinned-tab.svg', 'image/svg+xml'],
    ['site.webmanifest', 'application/manifest+json'],
] as const;

export function createAppConfig(appName: string) {
    return defineConfig({
        base: appName === 'index' ? '/' : `/${appName}`,
        envDir: './../../',
        plugins: [
            appUrlsPlugin(),
            webAppMetadataPlugin(),
            securityAndThemePlugin(),
            lookPlugin(appName),
            appName !== 'index' && preloadPlugin(),
            tanstackRouter({
                target: 'react',
                autoCodeSplitting: true,
            }),
            react({
                babel: {
                    plugins: [['babel-plugin-react-compiler']],
                },
            }),
            tailwindcss(),
        ],
        resolve: {
            alias: {
                '@': path.resolve(process.cwd(), 'src'),
            },
            tsconfigPaths: true,
        },
        server: {
            port: APP_PORTS[appName] ?? 3000,
        },
        build: {
            target: 'es2023',
            outDir: `./../../dist/${appName}`,
            emptyOutDir: true,
            chunkSizeWarningLimit: 1300,
            rolldownOptions: {
                treeshake: {
                    moduleSideEffects: false,
                    propertyReadSideEffects: false,
                    unknownGlobalSideEffects: false,
                },
                output: {
                    codeSplitting: {
                        // Third-party code only. A group takes its modules' dependencies along, so a group for a
                        // workspace package pulls in ui and lib modules the entry imports, and every page preloads it.
                        groups: [
                            { name: 'react', test: /node_modules[\\/]react(?:-dom)?[\\/]/, priority: 7 },
                            { name: 'radix', test: /node_modules[\\/]@radix-ui[\\/]/, priority: 6 },
                            { name: 'tanstack', test: /node_modules[\\/]@tanstack[\\/]/, priority: 5 },
                            { name: 'numfmt', test: /node_modules[\\/]numfmt[\\/]/, priority: 4 },
                            { name: 'tiptap', test: /node_modules[\\/](?:@tiptap[\\/]|prosemirror-)/, priority: 3 },
                            { name: 'codemirror', test: /node_modules[\\/](?:@codemirror|@lezer)[\\/]/, priority: 2 },
                        ],
                    },
                },
            },
        },
    });
}

// A build without them in its environment, like the Docker one, gets the relative app URLs. Vite reads the
// environment after the config hooks.
function appUrlsPlugin(): Plugin {
    return {
        name: 'eigen-app-urls',
        config(_, { command }) {
            if (command !== 'build') return;
            for (const [key, value] of Object.entries(APP_URLS)) process.env[key] ??= value;
        },
    };
}

function webAppMetadataPlugin(): Plugin {
    return {
        name: 'eigen-web-app-metadata',
        configureServer(server) {
            server.middlewares.use((request, response, next) => {
                const pathname = request.url?.split('?')[0];
                const asset = sharedWebAssets.find(([fileName]) => pathname === `/${fileName}`);
                if (!asset) return next();

                const [fileName, contentType] = asset;
                response.setHeader('Content-Type', contentType);
                response.end(readFileSync(path.join(sharedWebAssetDirectory, fileName)));
            });
        },
        transformIndexHtml(html) {
            const withoutExistingIcons = html.replace(/\s*<link[^>]+href="[^"]*\/favicon\.(?:svg|ico)"[^>]*>/g, '');
            return withoutExistingIcons.replace(
                '</head>',
                `    <link rel="icon" href="/favicon.svg" type="image/svg+xml">
    <link rel="apple-touch-icon" href="/app-icon.svg">
    <link rel="mask-icon" href="/safari-pinned-tab.svg" color="#111827">
    <link rel="manifest" href="/site.webmanifest">
    <meta name="apple-mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-status-bar-style" content="default">
    <meta name="apple-mobile-web-app-title" content="Eigen">
    <meta name="mobile-web-app-capable" content="yes">
    <meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
    <meta name="theme-color" content="#09090b" media="(prefers-color-scheme: dark)">
</head>`,
            );
        },
    };
}

// The server's own look, such as its colors and name. A stylesheet holds the first paint until it is there, and at the
// top of the body it comes after Eigen's own in dev and in a build. Admin leaves out the owner's own CSS, which could
// hide the page that undoes it.
function lookPlugin(appName: string): Plugin {
    let apiHost = '';
    return {
        name: 'eigen-look',
        configResolved(config) {
            apiHost = config.env.VITE_API_HOST ?? '';
        },
        transformIndexHtml() {
            const href = `${apiHost}/p/look.css${appName === 'admin' ? '?custom=off' : ''}`;
            return [{ tag: 'link', attrs: { rel: 'stylesheet', href, id: 'eigen-look' }, injectTo: 'body-prepend' }];
        },
    };
}

// Only a build: in dev the scripts take seconds, and the browser warns about a preload nothing has used yet.
function preloadPlugin(): Plugin {
    let apiHost = '';
    let base = '';
    return {
        name: 'eigen-preload',
        apply: 'build',
        configResolved(config) {
            apiHost = config.env.VITE_API_HOST ?? '';
            base = config.base;
        },
        transformIndexHtml(_, { bundle = {} }) {
            const fonts = Object.values(bundle).filter(
                (file) => file.type === 'asset' && file.names.includes('Inter-Variable.latin.woff2'),
            );
            return [
                ...['auth/get-session', 'p/config'].map((read) => ({
                    as: 'fetch',
                    href: `${apiHost}/${read}`,
                    crossorigin: 'use-credentials',
                })),
                // Fonts load in anonymous CORS mode, and a preload in any other is fetched a second time.
                ...fonts.map(({ fileName }) => ({ as: 'font', href: `${base}${fileName}`, crossorigin: 'anonymous' })),
            ].map((attrs) => ({ tag: 'link', attrs: { rel: 'preload', ...attrs }, injectTo: 'head' }));
        },
    };
}

// The CSP <meta> goes before the inline theme script, so its script-src hash governs that script.
function securityAndThemePlugin(): Plugin {
    let apiHost = '';
    return {
        name: 'eigen-security-and-theme',
        configResolved(config) {
            apiHost = config.env.VITE_API_HOST ?? '';
        },
        transformIndexHtml: {
            order: 'pre',
            handler(html, ctx) {
                const meta = buildSecurityMetaTags({ dev: Boolean(ctx.server), apiHost });
                return html.replace('<head>', `<head>${meta}<script>${THEME_FLASH_SCRIPT}</script>`);
            },
        },
    };
}
