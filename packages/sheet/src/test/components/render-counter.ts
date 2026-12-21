// Counts which components render in each commit React makes, by name, for a test that pins what one gesture renders.
// It stands in for React DevTools, whose hook react-dom calls on every commit, and asks a fiber whether it rendered as
// DevTools does: its PerformedWork flag. Call installRenderCounter before installHappyDom, which loads react-dom.

// The parts of a React fiber the count reads.
type Fiber = {
    tag: number;
    flags: number;
    type: unknown;
    child: Fiber | null;
    sibling: Fiber | null;
    alternate: Fiber | null;
};

// A function component, a forwardRef and a memo over a plain function. A memo with its own compare renders the
// function under it, which is counted there.
const FUNCTION_TAGS = new Set([0, 11, 15]);
const PERFORMED_WORK = 1;

function nameOf(type: unknown): string {
    if (typeof type === 'function') return type.name;
    if (typeof type === 'object' && type !== null && 'render' in type && typeof type.render === 'function') {
        return type.render.name;
    }
    return '';
}

// A fiber with no alternate was mounted in this commit. One whose children are the ones of the commit before was
// skipped whole, so nothing under it rendered.
function visit(fiber: Fiber, counts: Map<string, number>) {
    const before = fiber.alternate;
    if (FUNCTION_TAGS.has(fiber.tag) && (!before || (fiber.flags & PERFORMED_WORK) !== 0)) {
        const name = nameOf(fiber.type);
        counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    if (before && fiber.child === before.child) return;
    for (let child = fiber.child; child; child = child.sibling) visit(child, counts);
}

export function installRenderCounter() {
    let commits: Map<string, number>[] | undefined;
    let injected = false;
    let committed = false;
    Reflect.set(globalThis, '__REACT_DEVTOOLS_GLOBAL_HOOK__', {
        supportsFiber: true,
        renderers: new Map(),
        inject: () => {
            injected = true;
            return 1;
        },
        checkDCE: () => {},
        onScheduleFiberRoot: () => {},
        onCommitFiberRoot: (_renderer: number, root: { current: Fiber }) => {
            committed = true;
            if (!commits) return;
            const counts = new Map<string, number>();
            visit(root.current, counts);
            commits.push(counts);
        },
        onCommitFiberUnmount: () => {},
        onPostCommitFiberRoot: () => {},
    });
    // The renders of each commit `action` makes, in order: a component that rendered in none is in none. A React that
    // loaded before the hook never calls it, and would count nothing in every commit.
    return async (action: () => Promise<void>): Promise<Map<string, number>[]> => {
        const counted: Map<string, number>[] = [];
        commits = counted;
        await action();
        commits = undefined;
        if (!injected || !committed) throw new Error('React never reached the render counter');
        return counted;
    };
}
