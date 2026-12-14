// Just enough RFC 8601 Authentication-Results parsing to answer one question: did our own verifying MTA
// (OpenDKIM) record a DKIM pass whose signing domain is aligned with the sender's `From:` domain?
// Mail calls it before inbound iMIP acts on an invitation, such as one just delivered.

import { addressDomain } from '@workspace/lib/validation';

// Postfix strips every Authentication-Results a sender wrote and OpenDKIM adds one only to signed mail, so on
// delivered mail the topmost is ours or there is none.
export function verifyImipSender(
    authenticationResults: string[] | undefined,
    ourAuthservId: string,
    fromDomain: string | null,
): { verified: boolean; reason: string } {
    if (!fromDomain) return { verified: false, reason: 'no From address' };
    if (!authenticationResults?.length) return { verified: false, reason: 'no Authentication-Results header' };

    const [header] = authenticationResults;
    if (authservIdOf(header) !== ourAuthservId.toLowerCase()) {
        return { verified: false, reason: `topmost Authentication-Results is not from ${ourAuthservId}` };
    }

    const aligned = dkimResults(header).some(
        (r) => r.result === 'pass' && r.signer !== undefined && domainsAligned(r.signer, fromDomain),
    );
    return aligned
        ? { verified: true, reason: 'aligned dkim=pass' }
        : { verified: false, reason: `no aligned dkim=pass for ${fromDomain}` };
}

// DMARC-style relaxed alignment: equal, or one is a subdomain of the other. A full organizational-domain
// (public-suffix) comparison would need the PSL; subdomain-suffix matching covers the real cases without it.
export function domainsAligned(a: string, b: string): boolean {
    const x = addressDomain(a);
    const y = addressDomain(b);
    if (!x || !y) return false;
    return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

// The authserv-id is the first token of the header value, before any version number and the first ';'. It is strict
// ASCII, as OpenDKIM reads it when it strips a forged one.
function authservIdOf(value: string): string | undefined {
    return /^[ \t]*([A-Za-z0-9.-]+)(?:[ \t]+[0-9]+)?[ \t]*;/.exec(value)?.[1].toLowerCase();
}

// Each `dkim=<result>` method segment in one Authentication-Results value, with who signed: the domain in `header.d`,
// else the address in `header.i`. One header can carry several DKIM results. Comments go first: OpenDKIM writes
// `(2048-bit key; unprotected)`, and its ';' would split a result. One starts after a space, since a bracket inside the
// sender's own domain would otherwise cut it.
function dkimResults(value: string): { result: string; signer: string | undefined }[] {
    const out: { result: string; signer: string | undefined }[] = [];
    for (const segment of value.replace(/\s\([^)]*\)/g, '').split(';')) {
        const result = /^\s*dkim\s*=\s*([a-z]+)/i.exec(segment);
        if (!result) continue;
        const d = /\bheader\.d\s*=\s*([^\s;]+)/i.exec(segment);
        const i = /\bheader\.i\s*=\s*([^\s;]+)/i.exec(segment);
        out.push({ result: result[1].toLowerCase(), signer: d?.[1] ?? i?.[1] });
    }
    return out;
}
