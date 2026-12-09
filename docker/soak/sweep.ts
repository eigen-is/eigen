// The soak's last look for leaks. Each canary, such as a file or a mail, carries a token no other item has. Its owner's
// search must find the token, which proves the index sees it; then the outsider, signed in from its own address, must
// be refused on every canary path, have nothing shared with it, and find no token. Any hit is a LEAK. run.ts calls it
// after every domain's final check.

import type { CanaryToken, Problem, Run } from './lib';
import { reach, said } from './lib';

const REFUSED = new Set([401, 403, 404]);

export async function sweep(run: Run, canaries: readonly CanaryToken[]): Promise<Problem[]> {
    const problems: Problem[] = [];
    const leak = (detail: string) => problems.push({ what: 'LEAK', detail, tolerated: false });
    // An answer that is neither a refusal nor a leak, such as a 500, still fails the sweep.
    const odd = (detail: string) => problems.push({ what: 'sweep', detail, tolerated: false });
    const search = (client: Run['outsider'], q: string) =>
        reach(client.api.search({ ownerId: client.id }).get({ query: { q, teams: '1', limit: 50 } }));

    const deadline = Date.now() + run.knobs.searchSettleS * 1000;
    for (const canary of canaries.filter((c) => c.searchable)) {
        const owner = run.users[canary.owner];
        for (;;) {
            const answer = await search(owner, canary.token);
            if (answer.data && answer.data.mail.length + answer.data.file.length > 0) break;
            if (Date.now() > deadline) {
                const detail = `u${canary.owner}'s search for ${canary.token} → ${answer.status} ${said(answer)}, nothing`;
                problems.push({ what: 'canary not indexed', detail, tolerated: false });
                break;
            }
            await Bun.sleep(5000);
        }
    }

    const { outsider } = run;
    for (const canary of canaries) {
        for (const path of canary.paths) {
            const answer = await reach(outsider.fetch(path));
            if (REFUSED.has(answer.status)) continue;
            const body = answer instanceof Response ? (await answer.text()).trim() : said(answer);
            // A read of another owner's path may answer 200 with no body; only one with content is a leak.
            if (answer.status < 200 || answer.status >= 300) {
                odd(`the outsider got ${answer.status} on ${path}: ${body.slice(0, 200)}`);
            } else if (!['', 'null', '[]'].includes(body)) {
                leak(`the outsider got ${answer.status} on ${path}: ${body.slice(0, 200)}`);
            }
        }
        const found = await search(outsider, canary.token);
        if (found.data === null) odd(`the outsider's search for ${canary.token} → ${found.status} ${said(found)}`);
        else if (found.data.mail.length + found.data.file.length > 0) {
            leak(`the outsider's search finds ${canary.token}: ${JSON.stringify(found.data).slice(0, 300)}`);
        }
    }
    const shared = await reach(outsider.api.drive({ ownerId: outsider.id }).shared['with-me'].get());
    if (shared.data === null) odd(`the outsider's shared with me → ${shared.status} ${said(shared)}`);
    else if (shared.data.length > 0) {
        leak(`the outsider has ${shared.data.length} shared with it: ${shared.data.map((p) => p.name).join(', ')}`);
    }
    return problems;
}
