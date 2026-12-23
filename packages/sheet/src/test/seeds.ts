// The seeds of the random laws, cut into chunks that run as a test each, so a failure names the seeds to replay and no
// test grows long: `-t 'seed 1$'` replays one seed, where without the `$` it also runs 10 to 19. LAW_TIMES multiplies
// the seeds of every law for a hunt by hand: the seeds of a normal run stay the first ones, and more tests follow them.

const TIMES = Number(process.env['LAW_TIMES'] ?? 1);

// The rows of a `test.each` over the seeds from 0: the first and the last seed of each chunk.
export function seedChunks(seeds: number, size: number): [first: number, last: number][] {
    return Array.from({ length: Math.ceil((seeds * TIMES) / size) }, (_, at) => [at * size, (at + 1) * size - 1]);
}
