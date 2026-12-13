// Checks the test layout for `bun run check`: every workspace keeps its tests in its src/test/ folder, and a
// workspace with tests has a test script. Without one, `bun --filter '*' test` skips it silently, so its tests
// would never run and the check would still pass.

import { Glob } from 'bun';
import { listWorkspaces } from './workspaces';

const stray: string[] = [];
const unrunnable: string[] = [];

for (const workspace of await listWorkspaces()) {
    let hasTests = false;

    for await (const entry of new Glob('**/*.test.{ts,tsx}').scan(workspace)) {
        const path = entry.replaceAll('\\', '/');
        if (path.startsWith('node_modules/')) continue;
        hasTests = true;
        if (!path.startsWith('src/test/')) stray.push(`${workspace}/${path}`);
    }

    if (!hasTests) continue;
    const pkg = await Bun.file(`${workspace}/package.json`).json();
    if (!pkg.scripts?.test) unrunnable.push(workspace);
}

if (stray.length > 0) {
    console.error('ERROR: test files must live in <workspace>/src/test/\n');
    for (const path of stray) console.error(`  ${path}`);
    console.error('\nSee docs/TESTING.md for the layout rule.');
}

if (unrunnable.length > 0) {
    console.error('\nERROR: workspace has tests but no "test" script — they would never run\n');
    for (const workspace of unrunnable) console.error(`  ${workspace}`);
    console.error('\nAdd "test": "bun test" to its package.json.');
}

if (stray.length > 0 || unrunnable.length > 0) process.exit(1);
