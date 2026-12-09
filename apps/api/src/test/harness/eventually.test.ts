import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { eventually, rejectionOf } from '../setup';

afterEach(() => setSystemTime());

describe('eventually', () => {
    test('slow reads end it at its budget in time, not after a count of attempts', async () => {
        let reads = 0;
        const slowRead = async () => {
            reads++;
            await new Promise((resolve) => setTimeout(resolve, 200));
            return undefined;
        };

        const error = await rejectionOf(eventually(slowRead, 'nothing', 500));

        expect(error.message).toBe('Timed out after 500ms waiting for nothing');
        // Counting attempts allowed 500 / 20 = 25 reads of 200 ms each.
        expect(reads).toBeLessThanOrEqual(4);
    });

    test('a test that holds Date still does not stop the wait from ending', async () => {
        setSystemTime(new Date(2026, 0, 1));
        const error = await rejectionOf(eventually(async () => undefined, 'nothing', 100));
        expect(error.message).toContain('Timed out after 100ms');
    });

    test("the caller's diagnostics go into the error", async () => {
        const error = await rejectionOf(
            eventually(
                async () => undefined,
                'the child',
                50,
                () => 'the child log',
            ),
        );
        expect(error.message).toBe('Timed out after 50ms waiting for the child:\nthe child log');
    });

    test('a value found on the first read is returned at once', async () => {
        expect(await eventually(async () => 'found')).toBe('found');
    });
});
