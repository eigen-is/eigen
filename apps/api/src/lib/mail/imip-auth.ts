// Just enough RFC 8601 Authentication-Results parsing to answer one question: did our own verifying MTA
// (OpenDKIM) record a DKIM pass whose signing domain is aligned with the sender's `From:` domain?
// Mail calls it before inbound iMIP acts on an invitation, such as one just delivered.

import { domainToASCII } from 'node:url';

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
        (r) => r.result === 'pass' && r.domain !== null && domainsAligned(r.domain, fromDomain),
    );
    return aligned
        ? { verified: true, reason: 'aligned dkim=pass' }
        : { verified: false, reason: `no aligned dkim=pass for ${fromDomain}` };
}

// DMARC-style relaxed alignment: equal, or one is a subdomain of the other. A full organizational-domain
// (public-suffix) comparison would need the PSL; subdomain-suffix matching covers the real cases without it.
export function domainsAligned(a: string, b: string): boolean {
    const x = normalizeDomain(a);
    const y = normalizeDomain(b);
    if (!x || !y) return false;
    return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

// The authserv-id is the first token of the header value, before any version number and the first ';'. It is read as
// strict ASCII, as OpenDKIM reads it when it strips a forged one: a no-break space or a Kelvin sign would let a
// header OpenDKIM keeps pass here as ours.
function authservIdOf(value: string): string | undefined {
    return /^[ \t]*([A-Za-z0-9.-]+)(?:[ \t]+[0-9]+)?[ \t]*;/.exec(value)?.[1].toLowerCase();
}

// Each `dkim=<result>` method segment in one Authentication-Results value, with its signing domain
// (from `header.d`, else the domain part of `header.i`). One header can carry several DKIM results.
// Comments go first: OpenDKIM writes `(2048-bit key; unprotected)`, and its ';' would split a result.
function dkimResults(value: string): { result: string; domain: string | null }[] {
    const out: { result: string; domain: string | null }[] = [];
    for (const segment of value.replace(/\([^)]*\)/g, '').split(';')) {
        const result = /^\s*dkim\s*=\s*([a-z]+)/i.exec(segment);
        if (!result) continue;
        const d = /\bheader\.d\s*=\s*([^\s;()]+)/i.exec(segment);
        const i = /\bheader\.i\s*=\s*([^\s;()]+)/i.exec(segment);
        let domain = (d?.[1] ?? i?.[1] ?? null)?.toLowerCase() ?? null;
        if (domain) domain = domain.slice(domain.lastIndexOf('@') + 1);
        out.push({ result: result[1].toLowerCase(), domain });
    }
    return out;
}

// Fold a domain to lowercase punycode. The mail parser decodes From domains to unicode
// (`domainToUnicode`) while OpenDKIM writes `header.d` in ASCII, so both sides normalize here first.
function normalizeDomain(domain: string): string {
    const trimmed = domain.toLowerCase().replace(/\.$/, '');
    return domainToASCII(trimmed) || trimmed;
}
