// Fails every write past a few bytes while a test runs, as a full disk does, so upload and storage tests can prove
// that a file cut short is an error and never a shorter file. It lowers the largest size this process may give a file:
// a write past it fails in the kernel, where ENOSPC comes from too, though its code is EFBIG. The limit holds for
// every file of the process, so a test that boots the server leaves room for the databases and their WAL.

import { dlopen } from 'bun:ffi';

const RLIMIT_FSIZE = 1;

const libc = dlopen(process.platform === 'darwin' ? 'libSystem.B.dylib' : 'libc.so.6', {
    getrlimit: { args: ['int', 'ptr'], returns: 'int' },
    setrlimit: { args: ['int', 'ptr'], returns: 'int' },
});

export async function whileDiskFull<T>(freeBytes: number, run: () => Promise<T>): Promise<T> {
    // A struct rlimit: the soft limit, which is the one in force, then the hard one.
    const before = new BigUint64Array(2);
    libc.symbols.getrlimit(RLIMIT_FSIZE, before);
    libc.symbols.setrlimit(RLIMIT_FSIZE, new BigUint64Array([BigInt(freeBytes), before[1]]));
    try {
        return await run();
    } finally {
        libc.symbols.setrlimit(RLIMIT_FSIZE, before);
    }
}
