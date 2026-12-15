// The name a download saves under comes from the response's Content-Disposition (RFC 6266), which
// useFileDownload reads off the anchor it clicks. A failed download toasts what the server said, and a
// proxy's HTML error page reads as its status rather than as markup. submitDownload sends a form into a
// hidden frame, so the browser saves the answer itself, and hands on a refusal that loads there instead.
import { afterAll, afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { installHappyDom } from '../happy-dom';
import { renderHook } from '../render-hook';

const window = installHappyDom();

const realSonnerModule = { ...(await import('sonner')) };
const toasts: string[] = [];
mock.module('sonner', () => ({ toast: { error: (message: string) => toasts.push(message) } }));
afterAll(() => {
    mock.module('sonner', () => realSonnerModule);
});

const { submitDownload, useFileDownload } = await import('../../core/download');

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
    toasts.length = 0;
});

// The form as it was when the browser submitted it, since submitDownload takes it off the page right after.
type Submitted = { method: string; action: string; fields: [string, string][]; frame: HTMLIFrameElement };

function submitted(
    fields: Record<string, string>,
    onRefused: (error: Error) => void = () => {},
    method?: 'get' | 'post',
): Submitted {
    const seen: Submitted[] = [];
    const submit = spyOn(window.HTMLFormElement.prototype, 'submit').mockImplementation(() => {
        const form = document.querySelector('form');
        const frame = [...document.querySelectorAll('iframe')].find(({ name }) => name === form?.target);
        if (!form || !frame) throw new Error('the form has no frame to answer in');
        const inputs = [...form.querySelectorAll('input')];
        seen.push({
            method: form.method,
            action: form.action,
            fields: inputs.map(({ name, value }) => [name, value]),
            frame,
        });
    });
    submitDownload('http://localhost:3000/eigen/zip', fields, onRefused, method);
    submit.mockRestore();
    expect(seen).toHaveLength(1);
    return seen[0];
}

// What the browser does once an answer that is no download has loaded in the frame. A page of another origin reads
// as no document, and neither does a frame that has left the page.
function answerWith(frame: HTMLIFrameElement, page: { URL: string; contentType: string; text: string } | null) {
    const body = {
        get textContent() {
            return frame.isConnected ? page?.text : '';
        },
    };
    Object.defineProperty(frame, 'contentDocument', { value: page && { ...page, body } });
    const load = document.createEvent('Event');
    load.initEvent('load');
    frame.dispatchEvent(load);
}

async function failedDownloadToast(response: Response): Promise<string | undefined> {
    globalThis.fetch = Object.assign(async () => response, { preconnect: realFetch.preconnect });
    const { latest, unmount } = await renderHook(() => useFileDownload(), new QueryClient());
    const { act } = await import('react');
    await act(async () => {
        expect(await latest.download('/download', 'export.pdf')).toBeNull();
    });
    await unmount();
    return toasts[0];
}

async function savedName(header: string | null, fallback: string): Promise<string> {
    const headers = new Headers(header ? [['Content-Disposition', header]] : []);
    globalThis.fetch = Object.assign(async () => new Response('x', { headers }), { preconnect: realFetch.preconnect });
    const names: string[] = [];
    const click = spyOn(window.HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: {
        download: string;
    }) {
        names.push(this.download);
    });
    const { latest, unmount } = await renderHook(() => useFileDownload(), new QueryClient());
    const { act } = await import('react');
    await act(async () => {
        await latest.download('/download', fallback);
    });
    await unmount();
    click.mockRestore();
    return names[0] ?? '';
}

describe('useFileDownload', () => {
    test('reads a quoted plain filename, spaces and all', async () => {
        expect(await savedName('attachment; filename="a b.vcf"', 'fallback.vcf')).toBe('a b.vcf');
    });

    test('reads an unquoted plain filename', async () => {
        expect(await savedName('attachment; filename=contacts.vcf', 'fallback.vcf')).toBe('contacts.vcf');
    });

    test('decodes the RFC 5987 filename*', async () => {
        expect(await savedName("attachment; filename*=UTF-8''a%20b.vcf", 'fallback.vcf')).toBe('a b.vcf');
    });

    test('filename* wins over the ASCII-mangled plain filename the server sends beside it', async () => {
        const header = `attachment; filename="Rapport_2024.pdf"; filename*=UTF-8''${encodeURIComponent('Rapporté 2024.pdf')}`;

        expect(await savedName(header, 'export.pdf')).toBe('Rapporté 2024.pdf');
    });

    test('a missing header falls back', async () => {
        expect(await savedName(null, 'contacts.vcf')).toBe('contacts.vcf');
    });

    test('a header without a filename parameter falls back', async () => {
        expect(await savedName('attachment', 'contacts.vcf')).toBe('contacts.vcf');
    });
});

describe('useFileDownload failures', () => {
    test("toasts the server's reason", async () => {
        expect(await failedDownloadToast(new Response('No access to this file', { status: 403 }))).toBe(
            'No access to this file',
        );
    });

    test("a proxy's HTML error page reads as its status", async () => {
        const page = '<html><body><h1>502 Bad Gateway</h1></body></html>';

        expect(await failedDownloadToast(new Response(page, { status: 502 }))).toBe('Request failed (502)');
    });
});

describe('submitDownload', () => {
    const URL_OF_ZIP = 'http://localhost:3000/eigen/zip';
    const frames = () => document.querySelectorAll('iframe').length;

    afterEach(() => {
        document.body.replaceChildren();
    });

    test('posts the fields into a hidden frame and leaves no form behind', () => {
        const { method, action, fields, frame } = submitted({ ids: 'a,b', name: 'Photos' });
        expect([method, action]).toEqual(['post', URL_OF_ZIP]);
        expect(fields).toEqual([
            ['ids', 'a,b'],
            ['name', 'Photos'],
        ]);
        expect(frame.hidden).toBe(true);
        expect(document.querySelector('form')).toBeNull();
    });

    test('a second download gets a frame of its own, so it never cancels the first', () => {
        const first = submitted({ ids: 'a' }).frame;
        const second = submitted({ ids: 'b' }).frame;
        expect(second.name).not.toBe(first.name);
        expect([first.isConnected, second.isConnected]).toEqual([true, true]);
    });

    test.each([
        ['plain text', 'text/plain', 'No access', 'No access'],
        ['JSON', 'application/json', '{"message":"Nope"}', 'Nope'],
        ['JSON with only a summary', 'application/json', '{"summary":"Too many ids"}', 'Too many ids'],
        ['JSON without words', 'application/json', '{"type":"validation"}', 'The download could not start'],
        ['an empty body', 'text/plain', '', 'The download could not start'],
        ["a proxy's HTML page", 'text/html', '502 Bad Gateway', 'The download could not start'],
    ])('a refusal in %s is handed on and its frame goes', (_name, contentType, text, message) => {
        const errors: string[] = [];
        const { frame } = submitted({ ids: 'a' }, (error) => errors.push(error.message));
        answerWith(frame, { URL: URL_OF_ZIP, contentType, text });
        expect(errors).toEqual([message]);
        expect(frames()).toBe(0);
    });

    test('a refusal from another origin, which no page may read, still says the download failed', () => {
        const errors: string[] = [];
        const { frame } = submitted({ ids: 'a' }, (error) => errors.push(error.message));
        answerWith(frame, null);
        expect(errors).toEqual(['The download could not start']);
    });

    test('a download by GET sends no fields, and its refusal is handed on too', () => {
        const errors: string[] = [];
        const { method, action, fields, frame } = submitted({}, (error) => errors.push(error.message), 'get');
        expect([method, action, fields]).toEqual(['get', URL_OF_ZIP, []]);
        answerWith(frame, { URL: URL_OF_ZIP, contentType: 'text/plain', text: 'Not a member of this team' });
        expect(errors).toEqual(['Not a member of this team']);
    });

    test("the load of the frame's own empty page is no refusal", () => {
        const errors: string[] = [];
        const { frame } = submitted({ ids: 'a' }, (error) => errors.push(error.message));
        answerWith(frame, { URL: 'about:blank', contentType: 'text/html', text: '' });
        expect(errors).toEqual([]);
        expect(frame.isConnected).toBe(true);
    });
});
