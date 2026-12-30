// The XML the WebDAV handlers answer with: a multistatus with a propstat per group of properties, and the live
// properties of a file or folder, such as its size, its ETag and the locks on it. PROPFIND and PROPPATCH build their
// answers from it, and LOCK takes its lockdiscovery from here.

import type { DrivePath } from '@workspace/lib/types/drive';
import { escapeXml } from '@workspace/lib/xml';
import { computeEtag } from '../core/http';
import { XML_DECLARATION, xmlResponse } from '../dav/xml';
import type { Lock } from '../drive/lock-manager';

// The cap on a PROPFIND, PROPPATCH or LOCK body, and on the dead properties one path stores.
export const MAX_XML_BODY_BYTES = 65_536;

// Not the one CalDAV and CardDAV use: its namespaces and line breaks differ, and real clients know these bytes.
export function multistatusResponse(responses: string[]): Response {
    return xmlResponse(
        207,
        `${XML_DECLARATION}\n<D:multistatus xmlns:D="DAV:">\n${responses.join('\n')}\n</D:multistatus>`,
    );
}

export function response(href: string, propstats: string[]): string {
    return `<D:response>\n<D:href>${escapeXml(href)}</D:href>\n${propstats.join('\n')}\n</D:response>`;
}

export function propstatStatus(status: number, statusText: string, props: string[]): string {
    return `<D:propstat>\n<D:prop>\n${props.join('\n')}\n</D:prop>\n<D:status>HTTP/1.1 ${status} ${statusText}</D:status>\n</D:propstat>`;
}

export function lockdiscoveryProp(locks: readonly Lock[]): string {
    if (locks.length === 0) return '<D:lockdiscovery/>';
    const inner = locks
        .map((l) => {
            const owner = l.owner ? `<D:owner>${l.owner}</D:owner>` : '';
            const timeoutSeconds = Math.max(1, Math.floor((l.expiresAt - Date.now()) / 1000));
            const depth = `<D:depth>${l.depth === 0 ? '0' : 'infinity'}</D:depth>`;
            const scope = l.scope === 'shared' ? '<D:shared/>' : '<D:exclusive/>';
            return `<D:activelock><D:locktype><D:write/></D:locktype><D:lockscope>${scope}</D:lockscope>${depth}${owner}<D:timeout>Second-${timeoutSeconds}</D:timeout><D:locktoken><D:href>${escapeXml(l.token)}</D:href></D:locktoken></D:activelock>`;
        })
        .join('');
    return `<D:lockdiscovery>${inner}</D:lockdiscovery>`;
}

function supportedlockProp(): string {
    return '<D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry><D:lockentry><D:lockscope><D:shared/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>';
}

export function resourceProps(args: {
    path: DrivePath;
    isCollection: boolean;
    quotaUsed?: number;
    quotaAvailable?: number;
    locks?: readonly Lock[];
}): string[] {
    const { path, isCollection, quotaUsed, quotaAvailable, locks = [] } = args;
    const props: string[] = [
        `<D:displayname>${escapeXml(path.name)}</D:displayname>`,
        `<D:resourcetype>${isCollection ? '<D:collection/>' : ''}</D:resourcetype>`,
        `<D:creationdate>${path.createdAt.toISOString()}</D:creationdate>`,
        `<D:getlastmodified>${path.updatedAt.toUTCString()}</D:getlastmodified>`,
    ];
    if (!isCollection) {
        props.push(`<D:getcontentlength>${path.size}</D:getcontentlength>`);
        props.push(`<D:getcontenttype>${escapeXml(path.mimeType)}</D:getcontenttype>`);
        props.push(`<D:getetag>${computeEtag(path)}</D:getetag>`);
    }
    if (quotaUsed !== undefined) props.push(`<D:quota-used-bytes>${quotaUsed}</D:quota-used-bytes>`);
    if (quotaAvailable !== undefined)
        props.push(`<D:quota-available-bytes>${quotaAvailable}</D:quota-available-bytes>`);
    props.push(supportedlockProp());
    props.push(lockdiscoveryProp(locks));
    return props;
}
