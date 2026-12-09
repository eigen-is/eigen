// The soak's last look for leaks. Each canary, such as a file, a mail or a calendar event, carries a token no other
// item has. Its owner must find the token, by search where an index sees it, else on its first path. The outsider, and
// the owner's ring neighbours who share other items with it, must be refused on every canary path and find no token,
// and the outsider has nothing shared with it. Any hit is a LEAK.

import type { CanaryToken, Client, Problem, Run } from './lib';
import { neighbours, said, searchFor } from './lib';

const REFUSED = new Set([401, 403, 404]);

export async function sweep(run: Run, canaries: readonly CanaryToken[]): Promise<Problem[]> {
    const problems: Problem[] = [];
    const leak = (detail: string) => problems.push({ what: 'LEAK', detail });
    const odd = (detail: string) => problems.push({ what: 'sweep', detail });

    for (const canary of canaries.filter((c) => !c.searchable)) {
        const answer = await run.users[canary.owner].fetch(canary.paths[0]);
        const body = answer.status === 0 ? 'no answer' : await answer.text();
        if (!body.includes(canary.token)) {
            const detail = `u${canary.owner} on ${canary.paths[0]} → ${answer.status} ${body.slice(0, 200)}`;
            problems.push({ what: 'canary not readable', detail });
        }
    }
    const deadline = Date.now() + run.knobs.searchSettleS * 1000;
    for (const canary of canaries.filter((c) => c.searchable)) {
        const owner = run.users[canary.owner];
        for (;;) {
            const answer = await searchFor(owner, canary.token);
            if (answer.data && answer.data.mail.length + answer.data.file.length > 0) break;
            if (Date.now() > deadline) {
                const detail = `u${canary.owner}'s search for ${canary.token} → ${answer.status} ${await said(answer)}, nothing`;
                problems.push({ what: 'canary not indexed', detail });
                break;
            }
            await Bun.sleep(5000);
        }
    }

    async function probe(client: Client, who: string, canary: CanaryToken): Promise<void> {
        for (const path of canary.paths) {
            const answer = await client.fetch(path);
            if (REFUSED.has(answer.status)) continue;
            const body = answer.status === 0 ? 'no answer' : (await answer.text()).trim();
            // A read of another owner's path may answer 200 with no body; only one with content is a leak.
            if (answer.status < 200 || answer.status >= 300) {
                odd(`${who} got ${answer.status} on ${path}: ${body.slice(0, 200)}`);
            } else if (!['', 'null', '[]'].includes(body)) {
                leak(`${who} got ${answer.status} on ${path}: ${body.slice(0, 200)}`);
            }
        }
        const found = await searchFor(client, canary.token);
        if (found.data === null) odd(`${who}'s search for ${canary.token} → ${found.status} ${await said(found)}`);
        else if (found.data.mail.length + found.data.file.length > 0) {
            leak(`${who}'s search finds ${canary.token}: ${JSON.stringify(found.data).slice(0, 300)}`);
        }
    }

    const { outsider } = run;
    for (const canary of canaries) {
        await probe(outsider, 'the outsider', canary);
        if (canary.team) continue;
        for (const j of neighbours(canary.owner, run.users.length)) {
            await probe(run.users[j], `u${j} (neighbour of u${canary.owner})`, canary);
        }
    }
    const shared = await outsider.api.drive({ ownerId: outsider.id }).shared['with-me'].get();
    if (shared.data === null) odd(`the outsider's shared with me → ${shared.status} ${await said(shared)}`);
    else if (shared.data.length > 0) {
        leak(`the outsider has ${shared.data.length} shared with it: ${shared.data.map((p) => p.name).join(', ')}`);
    }
    return problems;
}
