// The workspaces the root package.json declares, as the folders that hold a package.json. The checks of
// `bun run check` read them here, such as the test runner and the standards count, so a new workspace is
// one line in package.json.

import { Glob } from 'bun';

export async function listWorkspaces(): Promise<string[]> {
    const { workspaces }: { workspaces: string[] } = await Bun.file('package.json').json();
    const dirs: string[] = [];
    for (const pattern of workspaces) {
        for await (const manifest of new Glob(`${pattern}/package.json`).scan('.')) {
            dirs.push(manifest.replaceAll('\\', '/').replace('/package.json', ''));
        }
    }
    return dirs.sort();
}
