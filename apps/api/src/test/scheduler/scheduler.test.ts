import { expect, jest, spyOn, test } from 'bun:test';
import { scheduleInterval, stopAllSchedules } from '../../lib/scheduler/scheduler';

test('a job that failed runs again at its next tick', async () => {
    const { promise: failureLogged, resolve: logged } = Promise.withResolvers<void>();
    const error = spyOn(console, 'error').mockImplementation(() => logged());
    jest.useFakeTimers();
    let runs = 0;
    try {
        scheduleInterval('failing', 1000, async () => {
            runs++;
            throw new Error('job failed');
        });
        expect(runs).toBe(1);
        // The run logs its failure as it ends.
        await failureLogged;
        jest.advanceTimersByTime(1000);
        expect(runs).toBe(2);
    } finally {
        stopAllSchedules();
        jest.useRealTimers();
        error.mockRestore();
    }
});
