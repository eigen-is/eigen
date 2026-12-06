// The web host OnlyOffice and Collabora Online open the benchmark's workbooks through, for the whole-app timings:
// OnlyOffice's editor page with its save callback, and Collabora's editor page with the WOPI calls it makes. It
// serves the files as they are on disk and drops every save, so each open reads the same file. It listens on this
// machine's loopback only, since the workbooks can be private; the containers reach it as host.docker.internal.

import * as fs from 'node:fs';
import path from 'node:path';

export const HOST = 'http://localhost:8765';
export const ONLYOFFICE = 'http://localhost:8090';
export const COLLABORA = 'http://localhost:9980';
const SELF = 'http://host.docker.internal:8765';
// A page from elsewhere could reach this server through a name it points at 127.0.0.1, so only these names are served.
const NAMES = new Set(['localhost:8765', 'host.docker.internal:8765']);

export type Host = {
    // The time a suite last let go of a document, by its key: OnlyOffice's report that it closed one, or Collabora's
    // save of an edited one, which it sends some seconds after the last tab on it has gone.
    readonly closedAt: ReadonlyMap<string, number>;
    stop(): void;
};

// A page tells the harness its editor has the document by setting window.ready.
function onlyofficePage(name: string, key: string): string {
    const config = {
        document: { fileType: 'xlsx', key, title: name, url: `${SELF}/files/${name}` },
        documentType: 'cell',
        editorConfig: { mode: 'edit', callbackUrl: `${SELF}/closed`, user: { id: 'bench', name: 'Bench' } },
        width: '100%',
        height: '100%',
    };
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${name}</title>
<style>html,body{margin:0;height:100%}</style></head><body><div id="editor"></div>
<script src="${ONLYOFFICE}/web-apps/apps/api/documents/api.js"></script>
<script>
const config = ${JSON.stringify(config)};
config.events = { onDocumentReady: () => { window.ready = true; } };
new DocsAPI.DocEditor('editor', config);
</script></body></html>`;
}

// Collabora's editor posts its loading steps to the page, which answers its first message as WOPI hosts do.
function collaboraPage(name: string, id: string, editUrl: string): string {
    const action = `${editUrl}WOPISrc=${encodeURIComponent(`${SELF}/wopi/${name}~${id}`)}`;
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${name}</title>
<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style></head><body>
<form id="open" target="editor" method="post" action="${action}"><input type="hidden" name="access_token" value="bench"></form>
<iframe name="editor" id="editor"></iframe>
<script>
addEventListener('message', (event) => {
  const status = JSON.parse(event.data).Values?.Status;
  if (status === 'Frame_Ready') document.getElementById('editor').contentWindow.postMessage(JSON.stringify({ MessageId: 'Host_PostmessageReady' }), '*');
  if (status === 'Document_Loaded') window.ready = true;
});
document.getElementById('open').submit();
</script></body></html>`;
}

// Serves the workbooks of the files map, named as the URLs name them. Collabora's address to open a workbook for
// editing comes from its discovery, so it must be up first.
export async function startHost(files: ReadonlyMap<string, string>): Promise<Host> {
    const discovery = await (await fetch(`${COLLABORA}/hosting/discovery`)).text();
    const editUrl = /<action [^>]*ext="xlsx"[^>]*name="edit"[^>]*urlsrc="([^"]+)"/.exec(discovery)?.[1];
    if (editUrl === undefined) throw new Error("Collabora's discovery has no action to edit an xlsx");
    const closedAt = new Map<string, number>();
    const html = (body: string) => new Response(body, { headers: { 'content-type': 'text/html' } });
    const server = Bun.serve({
        port: 8765,
        hostname: '127.0.0.1',
        async fetch(request) {
            const url = new URL(request.url);
            const [kind, name = '', part] = url.pathname.split('/').filter(Boolean);
            const id = url.searchParams.get('id') ?? '';
            // The pages put the name and the id into a script, so neither may hold anything but a file name's letters.
            if (!NAMES.has(request.headers.get('host') ?? '') || !/^[\w.~-]*$/.test(`${name}${id}`))
                return new Response('not found', { status: 404 });
            if (kind === 'onlyoffice') return html(onlyofficePage(name, id));
            if (kind === 'collabora') return html(collaboraPage(name, id, editUrl));
            if (kind === 'closed') {
                // Status 2 is a document closed after edits, 4 one closed without.
                const body: unknown = await request.json();
                if (typeof body === 'object' && body !== null && 'key' in body && 'status' in body)
                    if (body.status === 2 || body.status === 4) closedAt.set(String(body.key), Date.now());
                return Response.json({ error: 0 });
            }
            const [base, wopiId = ''] = name.split('~');
            const file = files.get(base);
            if (file === undefined) return new Response('not found', { status: 404 });
            if (kind === 'files' || (kind === 'wopi' && part === 'contents' && request.method === 'GET'))
                return new Response(Bun.file(file));
            if (kind === 'wopi' && part === 'contents') {
                closedAt.set(wopiId, Date.now());
                return Response.json({});
            }
            if (kind === 'wopi' && request.method === 'GET') {
                const stat = fs.statSync(file);
                return Response.json({
                    BaseFileName: path.basename(file),
                    Size: stat.size,
                    Version: String(stat.mtimeMs),
                    OwnerId: 'bench',
                    UserId: 'bench',
                    UserFriendlyName: 'Bench',
                    UserCanWrite: true,
                    PostMessageOrigin: HOST,
                });
            }
            // A lock, an unlock or a lock's refresh.
            if (kind === 'wopi') return new Response(null);
            return new Response('not found', { status: 404 });
        },
    });
    return { closedAt, stop: () => server.stop(true) };
}
