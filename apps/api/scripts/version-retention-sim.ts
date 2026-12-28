// Prints which version snapshots the real retention (selectSnapshotsToPrune with DEFAULT_RETENTION) keeps for a
// pattern of editing, to tune its bucket counts. It models one automatic snapshot every ten minutes while editing, the
// most the tick makes, since continuous editing crosses writesPerSnapshot well within them. A developer runs it by hand:
// `bun apps/api/scripts/version-retention-sim.ts`.

import type { SnapshotEntry } from '../src/lib/versioning/retention';
import { DAY_MS, DEFAULT_RETENTION, HOUR_MS, selectSnapshotsToPrune } from '../src/lib/versioning/retention';
import { AUTOMATIC_GAP_MS } from '../src/lib/versioning/snapshot';
import { formatSnapshotTimestamp, parseSnapshotTimestamp } from '../src/lib/versioning/timestamp';

const START = Date.parse('2026-06-01T09:00:00.000Z');

function editingTimeline(days: number, sessionHours: number): number[] {
    const ts: number[] = [];
    for (let day = 0; day < days; day++) {
        const dayStart = START + day * DAY_MS;
        for (let t = 0; t <= sessionHours * HOUR_MS; t += AUTOMATIC_GAP_MS) ts.push(dayStart + t);
    }
    return ts;
}

// Mirrors a snapshot of the server: the new one is stored, then the others are pruned by the real retention function.
function simulate(timeline: number[]): SnapshotEntry[] {
    let stored: SnapshotEntry[] = [];
    for (const [i, t] of timeline.entries()) {
        const snap: SnapshotEntry = { id: `s${i}`, name: formatSnapshotTimestamp(new Date(t)) };
        stored.push(snap);
        const prune = new Set(
            selectSnapshotsToPrune(
                stored.filter((s) => s.id !== snap.id),
                DEFAULT_RETENTION,
                new Date(t),
            ).map((s) => s.id),
        );
        stored = stored.filter((s) => !prune.has(s.id));
    }
    return stored;
}

function fmt(name: string): string {
    const d = parseSnapshotTimestamp(name);
    if (!d) throw new Error(`Not a snapshot timestamp: ${name}`);
    const p = (n: number) => String(n).padStart(2, '0');
    return `Jun ${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

for (const days of [3, 10]) {
    const timeline = editingTimeline(days, 4);
    const stored = simulate(timeline);
    console.log(
        `\n${days} days, 4h/day continuous (snapshot every 10 min): ${timeline.length} created → ${stored.length} stored`,
    );
    for (const s of [...stored].sort((a, b) => a.name.localeCompare(b.name))) console.log(`   ${fmt(s.name)}`);
}
