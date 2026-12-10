import { describe, expect, test } from 'bun:test';
import { LagReporter } from '../../utils/loop-lag';

// The reporter takes the lag and the time as numbers, so these run on no clock.
describe('LagReporter', () => {
    test('a lag up to 50 ms says nothing', () => {
        const reporter = new LagReporter();
        expect(reporter.observe(50, 1000, 'GET /a')).toBeUndefined();
        expect(reporter.observe(3, 2000, 'GET /a')).toBeUndefined();
    });

    test('a lag over 50 ms names the last label', () => {
        expect(new LagReporter().observe(150.4, 1000, 'collab doc-1')).toBe('[loop] lag=150ms last=collab doc-1');
    });

    test('at most one line a second, and the worst lag held back comes out after it', () => {
        const reporter = new LagReporter();
        expect(reporter.observe(60, 1000, 'GET /a')).toBe('[loop] lag=60ms last=GET /a');
        expect(reporter.observe(300, 1200, 'GET /b')).toBeUndefined();
        expect(reporter.observe(80, 1500, 'GET /c')).toBeUndefined();
        expect(reporter.observe(1, 2000, 'GET /d')).toBe('[loop] lag=300ms last=GET /b');
        expect(reporter.observe(1, 3500, 'GET /d')).toBeUndefined();
    });
});
