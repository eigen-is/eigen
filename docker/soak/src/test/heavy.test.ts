import { expect, test } from 'bun:test';
import { treePlan } from '../heavy';

// How deep a planned folder sits below the plan's root folder.
const depthOf = (plan: ReturnType<typeof treePlan>, k: number): number =>
    plan[k].parent < 0 ? 0 : 1 + depthOf(plan, plan[k].parent);

test('the default plan is a tree eight levels deep holding thirty thousand files', () => {
    const plan = treePlan(30_000, 8);
    expect(plan[0]).toEqual({ name: 'heavy', parent: -1, files: expect.any(Number) });
    expect(Math.max(...plan.map((_, k) => depthOf(plan, k)))).toBe(8);
    expect(plan.reduce((sum, folder) => sum + folder.files, 0)).toBe(30_000);
    const counts = plan.map((folder) => folder.files);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
});

test('a parent always comes before its children, siblings have names of their own and files spread evenly', () => {
    expect(treePlan(10, 2)).toEqual([
        { name: 'heavy', parent: -1, files: 2 },
        { name: 'h1-1', parent: 0, files: 2 },
        { name: 'h1-2', parent: 0, files: 2 },
        { name: 'h2-1', parent: 1, files: 1 },
        { name: 'h2-2', parent: 1, files: 1 },
        { name: 'h2-3', parent: 2, files: 1 },
        { name: 'h2-4', parent: 2, files: 1 },
    ]);
});

test('a level stops branching at 64 folders, so a deep tree grows by one folder per branch and level', () => {
    const plan = treePlan(0, 20);
    const atDepth = (d: number) => plan.filter((_, k) => depthOf(plan, k) === d).length;
    expect([atDepth(5), atDepth(6), atDepth(7), atDepth(20)]).toEqual([32, 64, 64, 64]);
    expect(plan.length).toBe(1 + 2 + 4 + 8 + 16 + 32 + 64 * 15);
});
