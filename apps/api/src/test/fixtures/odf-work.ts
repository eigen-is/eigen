// The work an OpenDocument read charges, for the tests that bound what a small file may ask of a reader.

import { spyOn } from 'bun:test';
import type { Count } from '@workspace/lib/test/count-calls';
import { odfWork, startOdfWork } from '../../lib/odf/odf';

// Handed to countCalls, it counts the units.
export function countOdfWork(count: Count): void {
    count(spyOn(odfWork, 'charge'), ([units]) => units);
}

// Runs one part of a reader within so many units, as openPackage does for a whole one.
export function withOdfWork<T>(units: number, run: () => T): T {
    startOdfWork(units, 'Too much work');
    try {
        return run();
    } finally {
        startOdfWork(Number.POSITIVE_INFINITY, '');
    }
}
