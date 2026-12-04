// Just enough RFC 8601 Authentication-Results parsing to answer one question: did OUR verifying MTA
// (OpenDKIM) record a DKIM pass whose signing domain is aligned with the sender's `From:` domain?
// Mail calls it before inbound iMIP acts on an invitation, such as one just delivered.

import { domainToASCII } from 'node:url';

// True when the topmost Authentication-Results header carries OUR authserv-id and records a dkim=pass
// whose domain aligns with `fromDomain`. Postfix strips every one a sender wrote and OpenDKIM prepends its
// own, so on delivered mail the topmost is ours, and mail from another provider carries theirs on top.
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

// The authserv-id is the first token of the header value, before the first ';' and any version number.
function authservIdOf(value: string): string {
    return value.split(';', 1)[0].trim().split(/\s+/)[0].toLowerCase();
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
