// The API's route table and how much of it a soak run's requests reached, for the summary's REQUESTS section, which
// never lets it change the verdict. Importing the app would open its databases, so the table is read from the text of
// the API's route files. A WebSocket route, such as a collab tab's, and a route only another container may call, such
// as Postfix's delivery, never reach a request log, so they are listed apart.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROUTE_FILES = join(import.meta.dir, '..', '..', '..', 'apps', 'api', 'src', 'routes');
// A route is a chained call that starts a line or follows `new Elysia(…)`, its path a literal, so a call such as
// `headers.get('range')` is none.
const ROUTE_CALL = /(?:^\s*|new Elysia\([^)]*\)\s*)\.(get|post|put|patch|delete|ws)\(\s*(['"`])([^'"`]*)\2/gm;

type Route = { method: string; path: string; logged: boolean };

type Coverage = { used: number; total: number; unused: Route[]; unlogged: Route[] };

export function apiRoutes(): Route[] {
    return readdirSync(ROUTE_FILES)
        .filter((file) => file.endsWith('.ts'))
        .flatMap((file) => {
            const text = readFileSync(join(ROUTE_FILES, file), 'utf8');
            const calls = [...text.matchAll(ROUTE_CALL)];
            return calls.map((call, k) => {
                const handler = text.slice(call.index, calls[k + 1]?.index);
                const method = call[1].toUpperCase();
                return { method, path: call[3], logged: method !== 'WS' && !handler.includes('requireLocalhost(') };
            });
        });
}

// Each request counts for the route Elysia would pick: of those whose segments fit, the one with a literal segment
// where another has a parameter, earliest first. `prefix` is the path the proxy serves the API under.
export function coverage(
    routes: readonly Route[],
    requests: readonly { method: string; path: string }[],
    prefix: string,
): Coverage {
    const logged = routes
        .filter((route) => route.logged)
        .map((route) => {
            const parts = route.path.split('/');
            return { route, parts, rank: parts.map((part) => (part.startsWith(':') ? 1 : 0)).join('') };
        });
    const used = new Set<Route>();
    for (const { method, path } of requests) {
        const parts = path.slice(prefix.length).split('/');
        const fits = logged.filter(
            (r) =>
                r.route.method === method &&
                r.parts.length === parts.length &&
                r.parts.every((part, i) => part.startsWith(':') || part === parts[i]),
        );
        const best = fits.sort((a, b) => a.rank.localeCompare(b.rank))[0];
        if (best) used.add(best.route);
    }
    return {
        used: used.size,
        total: logged.length,
        unused: logged.map((r) => r.route).filter((route) => !used.has(route)),
        unlogged: routes.filter((route) => !route.logged),
    };
}
