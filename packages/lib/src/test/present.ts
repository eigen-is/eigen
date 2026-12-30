// Hands a test a value its own setup guarantees, such as a row it just wrote or an element it just drew, typed as present,
// for the tests of every workspace that may import lib. A missing one fails the test with the name it was given, so a
// broken setup reads as what is missing and not as a TypeError further on. It imports nothing.

export function present<T>(value: T | null | undefined, what: string): T {
    if (value === null || value === undefined) throw new Error(`Expected ${what}`);
    return value;
}
