// A soak run against a fake Eigen, for a domain's tests that drive its ops or its revoke: users u0 and u1, each with
// a client of its own, the run's files in `dir` and every request answered by `answer`.

import type { Stack } from '../client';
import { ipOf, makeClient } from '../client';
import type { Run, User } from '../lib';
import { readKnobs, rng, tools } from '../lib';

export function fakeRun(dir: string, answer: (request: Request) => Response | Promise<Response>, rand?: () => number) {
    const eigen = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: answer });
    const stack: Stack = {
        run: 'test',
        project: 'test',
        base: `http://127.0.0.1:${eigen.port}`,
        origin: 'http://localhost',
        api: '',
        minio: '',
        postfix: '',
        dovecot: '',
        imapsPort: 0,
        adminEmail: '',
        adminPassword: '',
        s3: { endpoint: '', bucket: '', prefix: '', accessKeyId: '', secretAccessKey: '', region: '' },
    };
    const user = (i: number): User => ({
        ...makeClient({ dir, stack, name: `u${i}`, ip: ipOf(i), ratePerMin: 600 }),
        id: `u${i}`,
        email: `u${i}@eigen.test`,
        password: 'pw',
        i,
        tools: tools(rand ?? rng(i + 1)),
    });
    const users = [user(0), user(1)];
    const run: Run = { dir, stack, knobs: readKnobs(), admin: users[0], outsider: users[1], users, windows: [] };
    return { run, stop: () => eigen.stop(true) };
}
