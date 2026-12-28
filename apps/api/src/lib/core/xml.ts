// XML as a tree with its namespaces resolved, the lookups into it and the way back to text, for the Office and
// OpenDocument files and the DAV protocols. Bun's tree shape keeps document order but reports names as written. Callers
// bound their input: a tree costs about 100× the input in memory when the input is all small elements, and
// 20–40× for text in runs, as in a docx.

import { XML } from 'bun';
import { ApiError, isOutOfMemory } from './errors';

export type XmlElement = {
    name: string;
    ns: string;
    local: string;
    // As written: `xmlns` declarations included, prefixed names unresolved.
    attributes: Record<string, string>;
    // Each prefixed attribute's namespace, by its name as written; declarations aren't in it.
    attributeNs: Readonly<Record<string, string>>;
    children: XmlContent[];
};

type XmlContent = string | XmlElement | XML.Comment | XML.ProcessingInstruction;

// Every refusal of parseXml (malformed, DOCTYPE, too deep, too many attributes, a namespace rule) and of
// serializeXmlChildren is this 400.
export class XmlError extends ApiError {
    public constructor(message: string, options?: ErrorOptions) {
        super(400, message, options);
    }
}

export const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';

// Shared, so an element without a prefixed attribute costs no object of its own.
const NO_ATTRIBUTE_NS: Readonly<Record<string, string>> = Object.freeze({});

type ParseOptions = {
    // A namespace by the one it is read as.
    aliases?: ReadonlyMap<string, string>;
    // Of one element, its namespace declarations included.
    maxAttributes?: number;
};

// Blank input is null rather than an error: an empty PROPFIND means allprop, an empty PROPPATCH does nothing.
export function parseXml(input: string | Uint8Array, options: ParseOptions = {}): XmlElement | null {
    const prolog =
        typeof input === 'string' ? scanProlog(input, input.charCodeAt(0) === 0xfeff ? 1 : 0, true) : scanBytes(input);
    if (prolog === 'blank') return null;
    try {
        return resolve(XML.parse(input, { compact: false }), options);
    } catch (error) {
        if (error instanceof SyntaxError || (error instanceof RangeError && !isOutOfMemory(error))) {
            throw new XmlError('Malformed XML', { cause: error });
        }
        throw error;
    }
}

// Blank is null as in parseXml; any other root than the method's is a 400 (RFC 4918 § 8.2).
export function parseXmlRoot(input: Uint8Array, ns: string, local: string): XmlElement | null {
    const root = parseXml(input);
    if (root && (root.ns !== ns || root.local !== local)) throw new XmlError(`Expected <${local}> root element`);
    return root;
}

// A DOCTYPE is refused before Bun sees it: its ATTLIST defaults are uncapped and can inject `xmlns`. `undefined` asks for more.
function scanProlog(text: string, from: number, complete: boolean): 'blank' | 'root' | undefined {
    let i = from;
    let markup = false;
    while (true) {
        while (i < text.length && ' \t\r\n'.includes(text[i])) i++;
        if (text.length - i < 4 && !complete) return undefined;
        if (i === text.length) return markup ? 'root' : 'blank';
        const [open, close] = text.startsWith('<?', i)
            ? ['<?', '?>']
            : text.startsWith('<!--', i)
              ? ['<!--', '-->']
              : [];
        if (open && close) {
            // From past the opener: `<!-->` opens a comment, it doesn't close one.
            const end = text.indexOf(close, i + open.length);
            if (end < 0) return complete ? 'root' : undefined;
            i = end + close.length;
            markup = true;
            continue;
        }
        if (text.startsWith('<!', i)) throw new XmlError('DOCTYPE is not allowed');
        if (text[i] === '<') return 'root';
        throw new XmlError('Malformed XML');
    }
}

// XML 1.0 Appendix F narrowed to what Bun reads (a BOM, UTF-16 by its first `<`, else ASCII-compatible); Bun decodes the body.
function scanBytes(bytes: Uint8Array): 'blank' | 'root' {
    let encoding = 'latin1';
    let start = 0;
    if (bytes[0] === 0xff && bytes[1] === 0xfe) [encoding, start] = ['utf-16le', 2];
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) [encoding, start] = ['utf-16be', 2];
    else if (bytes[0] === 0x3c && bytes[1] === 0x00) encoding = 'utf-16le';
    else if (bytes[0] === 0x00 && bytes[1] === 0x3c) encoding = 'utf-16be';
    else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
    const decoder = new TextDecoder(encoding, { ignoreBOM: true });
    for (let size = 4096; ; size *= 2) {
        const complete = start + size >= bytes.length;
        const prolog = scanProlog(decoder.decode(bytes.subarray(start, start + size)), 0, complete);
        if (prolog) return prolog;
    }
}

// A namespace and its number within one parse, which stands for it in a key: a URI can be megabytes long, and hashing or
// comparing it for each element would cost the body many times over.
type Namespace = { uri: string; id: number };
const NO_NAMESPACE: Namespace = { uri: '', id: 0 };

// An explicit stack, as recursion barely outlasts Bun's nesting limit; bindings are undone by setting, since a delete costs JSC's Map its size.
function resolve(root: XML.Node, { aliases, maxAttributes = Number.POSITIVE_INFINITY }: ParseOptions): XmlElement {
    const known = new Map<string, Namespace>();
    const namespace = (uri: string): Namespace => {
        const made = known.get(uri) ?? { uri, id: known.size + 1 };
        known.set(uri, made);
        return made;
    };
    const bindings = new Map<string, Namespace | undefined>([['xml', namespace(XML_NAMESPACE)]]);
    const open: {
        content: XML.Node['children'];
        next: number;
        element: XmlElement;
        shadowed: [string, Namespace?][];
    }[] = [];
    const enter = (node: XML.Node): XmlElement => {
        const { name, attributes } = node;
        const shadowed: [string, Namespace?][] = [];
        let prefixed = false;
        let count = 0;
        for (const attribute in attributes) {
            if (++count > maxAttributes) throw new XmlError('Too many attributes');
            const prefix = declaredPrefix(attribute);
            if (prefix === undefined) {
                prefixed ||= attribute.includes(':');
                continue;
            }
            const uri = attributes[attribute];
            // Namespaces in XML § 3: `xmlns` is never declared, `xml` only to its own namespace, neither to another prefix.
            if (
                (attribute !== 'xmlns' && (prefix === '' || prefix.includes(':') || uri === '')) ||
                prefix === 'xmlns' ||
                (prefix === 'xml') !== (uri === XML_NAMESPACE) ||
                uri === XMLNS_NAMESPACE
            ) {
                throw new XmlError(`Invalid namespace declaration: ${attribute}`);
            }
            shadowed.push([prefix, bindings.get(prefix)]);
            bindings.set(prefix, namespace(aliases?.get(uri) ?? uri));
        }
        // Once the element's own declarations are bound: an attribute may use a prefix declared after it.
        let attributeNs: Record<string, string> | undefined;
        let expanded: Set<string> | undefined;
        if (prefixed)
            for (const attribute in attributes) {
                if (declaredPrefix(attribute) !== undefined || !attribute.includes(':')) continue;
                const colon = attribute.indexOf(':');
                const { uri, id } = namespaceOf(attribute, colon, bindings, false);
                // A local name holds no space, so the key is unambiguous (§ 6.3: no two attributes share an expanded name).
                const key = `${attribute.slice(colon + 1)} ${id}`;
                if (expanded?.has(key)) throw new XmlError(`Duplicate attribute: ${attribute}`);
                (expanded ??= new Set()).add(key);
                (attributeNs ??= {})[attribute] = uri;
            }
        const content = node.children;
        const colon = name.indexOf(':');
        // Sized up front: a pushed array keeps its growth slack.
        const children = new Array<XmlContent>(content.length);
        const element: XmlElement = {
            name,
            ns: namespaceOf(name, colon, bindings, true).uri,
            local: colon < 0 ? name : name.slice(colon + 1),
            attributes,
            attributeNs: attributeNs ?? NO_ATTRIBUTE_NS,
            children,
        };
        open.push({ content, next: 0, element, shadowed });
        return element;
    };
    const element = enter(root);
    while (open.length > 0) {
        const frame = open[open.length - 1];
        if (frame.next < frame.content.length) {
            const index = frame.next++;
            const child = frame.content[index];
            frame.element.children[index] = typeof child === 'object' && 'name' in child ? enter(child) : child;
            continue;
        }
        open.pop();
        for (const [prefix, uri] of frame.shadowed) bindings.set(prefix, uri);
    }
    return element;
}

// '' is the default namespace; undefined means the attribute is no declaration.
function declaredPrefix(attribute: string): string | undefined {
    if (attribute === 'xmlns') return '';
    return attribute.startsWith('xmlns:') ? attribute.slice('xmlns:'.length) : undefined;
}

// The namespace of a name whose prefix ends at `colon`; the default namespace applies to elements only (Namespaces in
// XML § 6.2).
function namespaceOf(
    name: string,
    colon: number,
    scope: ReadonlyMap<string, Namespace | undefined>,
    isElement: boolean,
): Namespace {
    if (colon < 0) return (isElement && scope.get('')) || NO_NAMESPACE;
    const prefix = name.slice(0, colon);
    if (prefix === '' || colon === name.length - 1 || name.includes(':', colon + 1))
        throw new XmlError(`Invalid name: ${name}`);
    const namespace = scope.get(prefix);
    if (!namespace) throw new XmlError(`Unbound namespace prefix: ${prefix}`);
    return namespace;
}

const isXmlElement = (content: XmlContent): content is XmlElement => typeof content === 'object' && 'name' in content;

export function xmlElements(element: XmlElement): XmlElement[] {
    return element.children.filter(isXmlElement);
}

export function xmlChildren(element: XmlElement, ns: string, local: string): XmlElement[] {
    return element.children.filter(
        (child): child is XmlElement => isXmlElement(child) && child.ns === ns && child.local === local,
    );
}

// Nothing for an absent element, so lookups chain. xmlElements and xmlChildren ask for one: an empty list would read as
// an answer, such as a PROPFIND without a prop.
export function xmlChild(element: XmlElement | undefined, ns: string, local: string): XmlElement | undefined {
    return element?.children.find(
        (child): child is XmlElement => isXmlElement(child) && child.ns === ns && child.local === local,
    );
}

export function hasXmlName(element: XmlElement, ns: string, local: string): boolean {
    return element.ns === ns && element.local === local;
}

// As written: trimming is the caller's call.
export function xmlText(element: XmlElement): string {
    return element.children.filter((child) => typeof child === 'string').join('');
}

// XML's whitespace off both ends, by index: a regex anchored at the end retries every start of a long run.
export function trimXmlSpace(text: string): string {
    let start = 0;
    let end = text.length;
    while (start < end && ' \t\r\n'.includes(text[start])) start++;
    while (end > start && ' \t\r\n'.includes(text[end - 1])) end--;
    return text.slice(start, end);
}

// '' for an absent element. For what a client may indent: hrefs, tokens, names.
export function xmlTrimmedText(element: XmlElement | undefined): string {
    return element ? xmlText(element).trim() : '';
}

export function xmlAttr(element: XmlElement | undefined, ns: string, local: string): string | undefined {
    if (!element || local.includes(':')) return undefined;
    if (ns === '') {
        return local === 'xmlns' || !Object.hasOwn(element.attributes, local) ? undefined : element.attributes[local];
    }
    const suffix = `:${local}`;
    for (const name in element.attributeNs) {
        if (element.attributeNs[name] === ns && name.endsWith(suffix)) return element.attributes[name];
    }
    return undefined;
}

// Every top-level child redeclares the URIs it uses, so a long one shared by many children multiplies: capped at a DAV body.
const MAX_DECLARED_URI_CHARS = 1_048_576;

// Client XML kept as XML (a LOCK owner, a dead prop's value): each child declares the bindings it takes from outside, so it reads the same in any envelope.
export function serializeXmlChildren(element: XmlElement): string {
    let declaredUris = 0;
    const children = element.children.map((top) => {
        if (!isXmlElement(top)) return top;
        // Prefixes declared on the path inside the subtree, and the bindings it takes from outside, walked as in resolve.
        const inner = new Map<string, boolean>();
        const outer: Record<string, string> = {};
        const open: { children: XmlContent[]; next: number; own: string[] }[] = [];
        const enter = (node: XmlElement) => {
            const own: string[] = [];
            for (const attribute of Object.keys(node.attributes)) {
                const prefix = declaredPrefix(attribute);
                if (prefix === undefined || inner.get(prefix)) continue;
                own.push(prefix);
                inner.set(prefix, true);
            }
            const uses: [string, string][] = [[prefixOf(node.name), node.ns]];
            for (const [name, ns] of Object.entries(node.attributeNs)) uses.push([prefixOf(name), ns]);
            for (const [prefix, ns] of uses) {
                const declaration = prefix === '' ? 'xmlns' : `xmlns:${prefix}`;
                if (prefix === 'xml' || inner.get(prefix) || Object.hasOwn(outer, declaration)) continue;
                outer[declaration] = ns;
                declaredUris += ns.length;
                if (declaredUris > MAX_DECLARED_URI_CHARS) throw new XmlError('Too many namespace declarations');
            }
            open.push({ children: node.children, next: 0, own });
        };
        enter(top);
        while (open.length > 0) {
            const frame = open[open.length - 1];
            if (frame.next < frame.children.length) {
                const child = frame.children[frame.next++];
                if (isXmlElement(child)) enter(child);
                continue;
            }
            open.pop();
            for (const prefix of frame.own) inner.set(prefix, false);
        }
        // Bun writes only name, attributes and children, so the subtree goes in as it is.
        return { ...top, attributes: { ...outer, ...top.attributes } };
    });
    // One wrapper so Bun escapes the text children too; its tags come off again.
    const wrapped = XML.stringify({ name: 'x', children });
    return wrapped === '<x/>' ? '' : wrapped.slice('<x>'.length, -'</x>'.length);
}

function prefixOf(name: string): string {
    const colon = name.indexOf(':');
    return colon < 0 ? '' : name.slice(0, colon);
}
