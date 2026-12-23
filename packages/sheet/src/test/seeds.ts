// The seeds of the random laws, cut into chunks that run as a test each, so a failure names the seeds to replay and no
// test grows long: `-t 'seed 1$'` replays one seed, where without the `$` it also runs 10 to 19. LAW_TIMES multiplies
// the seeds of every law for a hunt by hand: the seeds of a normal run stay the first ones, and more tests follow them.
// A law counts the cases its seeds drew, and its last test holds the sums to floors.

const TIMES = Number(process.env['LAW_TIMES'] ?? 1);

// The rows of a `test.each` over the seeds from 0: the first and the last seed of each chunk.
export function seedChunks(seeds: number, size: number): [first: number, last: number][] {
    return Array.from({ length: Math.ceil((seeds * TIMES) / size) }, (_, at) => [at * size, (at + 1) * size - 1]);
}

export class DrawnCases {
    private readonly counts = new Map<string, number>();

    public count(what: string): void {
        this.counts.set(what, (this.counts.get(what) ?? 0) + 1);
    }

    // The cases drawn less often than their floor, each as a line that says so.
    public short(floors: Readonly<Record<string, number>>): string[] {
        return Object.entries(floors)
            .filter(([what, floor]) => (this.counts.get(what) ?? 0) < floor)
            .map(([what, floor]) => `${what}: ${this.counts.get(what) ?? 0} < ${floor}`);
    }
}
